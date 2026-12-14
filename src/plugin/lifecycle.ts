/**
 * Session-scoped lifecycle assembly. Default passive recall is post-compaction only;
 * start, switch, context and turn-end do not retrieve or remind unless explicitly enabled.
 */

import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { CustomMessagePayload, ExtensionAPI, ExtensionContext, SessionCompactEvent } from "@oh-my-pi/pi-coding-agent";
import { resolveLocale, withLocale, type Locale } from "../core/i18n.ts";
import { getBuiltinPromptPack, loadPromptPack } from "../core/prompt-pack.ts";
import type { QueueRunReport } from "../core/queue.ts";
import type { HindsightConfig } from "../core/types.ts";
import {
  DebounceTracker,
  buildAdaptiveRecallQuery,
  type LastTurn,
  type RecallTurnSample,
} from "./recall.ts";
import { isAgentLoopStreaming, isRecallSubagent, isSessionIdle, ownerSession } from "./recall-host.ts";
import type { RecallService } from "./recall-service.ts";
import {
  HindsightPluginRuntime,
  bindRuntime,
  loadConfig,
  probeRuntime,
  runtimeFor,
  setRuntime,
  setRuntimeLogger,
  stopRuntime,
  unbindRuntime,
  type ConfigDiscovery,
} from "./runtime.ts";
import { applyPromptPack } from "./tool.ts";
import { attachStatus, type SheetHost } from "./ui/index.ts";

interface TurnRecallCacheEntry {
  readonly message: CustomMessagePayload;
  readonly timestamp: number;
}

interface PendingCompactionInline {
  readonly runtime: HindsightPluginRuntime;
  committed: boolean;
  message?: CustomMessagePayload;
}

interface SessionRecallState {
  debounce?: DebounceTracker;
  turns: number;
  lastRecallAt: number;
  injectedThisSession: number;
  readonly injectedIds: Set<string>;
  cache?: { readonly key: string; readonly entry: TurnRecallCacheEntry };
  pendingCompactionInline?: PendingCompactionInline;
  detachStatus?: () => void;
}

const states = new Map<string, SessionRecallState>();

interface ActiveSession {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly runtime: HindsightPluginRuntime | undefined;
}

function sessionId(ctx: ExtensionContext): string {
  return ctx.sessionManager.getSessionId() ?? ctx.sessionManager.getSessionFile() ?? ctx.agent.id;
}

function stateFor(ctx: ExtensionContext, create: boolean): SessionRecallState | undefined {
  const id = sessionId(ctx);
  const existing = states.get(id);
  if (existing !== undefined || !create) return existing;
  const state: SessionRecallState = {
    turns: 0,
    lastRecallAt: 0,
    injectedThisSession: 0,
    injectedIds: new Set(),
  };
  states.set(id, state);
  return state;
}

function clearStateById(id: string | undefined): void {
  if (id === undefined) return;
  const state = states.get(id);
  if (state === undefined) return;
  state.detachStatus?.();
  states.delete(id);
}

function clearState(ctx: ExtensionContext): void {
  clearStateById(sessionId(ctx));
}

function resetState(state: SessionRecallState): void {
  state.turns = 0;
  state.lastRecallAt = 0;
  state.injectedThisSession = 0;
  state.injectedIds.clear();
  state.cache = undefined;
  state.debounce?.reset();
}

function cached(state: SessionRecallState, key: string): CustomMessagePayload | undefined {
  if (state.cache?.key !== key) return undefined;
  if (Date.now() - state.cache.entry.timestamp > 60_000) {
    state.cache = undefined;
    return undefined;
  }
  return state.cache.entry.message;
}

function remember(state: SessionRecallState, key: string, message: CustomMessagePayload): void {
  state.cache = { key, entry: { message, timestamp: Date.now() } };
}

function recordInjected(state: SessionRecallState, message: CustomMessagePayload): void {
  if (typeof message === "string") return;
  const details = message.details as { facts?: readonly { id?: unknown }[] } | undefined;
  for (const fact of details?.facts ?? []) {
    if (typeof fact.id === "string" && fact.id.length > 0) state.injectedIds.add(fact.id);
  }
}

function mainIdentity(ctx: ExtensionContext): boolean {
  return ctx.agent.kind === "main" && ctx.agent.depth === 0 && !isRecallSubagent(ctx);
}

function runtimeFromDiscovery(discovery: ConfigDiscovery & { status: "ok" }, ctx: ExtensionContext): HindsightPluginRuntime {
  return new HindsightPluginRuntime({
    config: discovery.config,
    cwd: ctx.cwd,
    paths: discovery.paths,
    loaded: discovery.loaded,
    mainSessionId: ctx.agent.kind === "main" ? ctx.sessionManager.getSessionId() : null,
    sessionFile: ctx.sessionManager.getSessionFile(),
    agentId: ctx.agent.id,
    agentKind: ctx.agent.kind,
    readOnly: ctx.agent.kind === "sub",
    promptPack: loadPromptPack({ cwd: ctx.cwd, promptPack: discovery.config.promptPack }),
  });
}

/** Read config and rebuild only this caller's runtime. Children always receive a read-only view. */
export async function startRuntime(ctx: ExtensionContext, pi?: ExtensionAPI): Promise<HindsightPluginRuntime | undefined> {
  if (ctx.agent.kind !== "main") return runtimeFor(ctx);
  const discovery = await loadConfig(ctx.cwd, ctx.agent.name);
  if (discovery.status !== "ok" || !discovery.config.enabled) {
    const previous = runtimeFor(ctx);
    unbindRuntime(ctx, previous);
    // `stopRuntime(undefined)` would clear every session's binding; only retire a real instance.
    if (previous !== undefined) stopRuntime(previous);
    applyPromptPack(getBuiltinPromptPack(), pi);
    return undefined;
  }
  const runtime = runtimeFromDiscovery(discovery, ctx);
  bindRuntime(ctx, runtime);
  setRuntime(runtime);
  applyPromptPack(runtime.promptPack, pi);
  return runtime;
}

/** Queue maintenance is explicitly caller-scoped and never selects another parent's singleton. */
export async function drainRetryQueue(ctx: ExtensionContext): Promise<QueueRunReport | null> {
  const runtime = runtimeFor(ctx);
  if (runtime === undefined || runtime.readOnly) return null;
  return runtime.queue.process(runtime.client);
}

/** Menu and lifecycle share assembly without making UI own runtime state. */
export const lifecycleHost: SheetHost = {
  startRuntime: (ctx) => startRuntime(ctx),
  drainRetryQueue: (ctx) => drainRetryQueue(ctx),
};

/** pi-bound assembly for one registration; never falls back to the module-level "latest" binding. */
export function createLifecycleHost(pi: ExtensionAPI): SheetHost {
  return {
    startRuntime: (ctx) => startRuntime(ctx, pi),
    drainRetryQueue: (ctx) => drainRetryQueue(ctx),
  };
}

type LifecycleLogger = ExtensionAPI["logger"];

function attach(ctx: ExtensionContext, host: SheetHost, state: SessionRecallState, logger: LifecycleLogger): void {
  if (!ctx.hasUI || !mainIdentity(ctx)) return;
  state.detachStatus?.();
  try {
    state.detachStatus = attachStatus(ctx, host);
  } catch (error) {
    logger.warn("hindsight.lifecycle.widget_failed", { error: describe(error) });
  }
}

function backgroundMaintenance(pi: ExtensionAPI, runtime: HindsightPluginRuntime): void {
  void probeRuntime(runtime).catch((error) => pi.logger.warn("hindsight.lifecycle.probe_failed", { error: describe(error) }));
  void runtime.alignBanks().catch((error) => pi.logger.warn("hindsight.lifecycle.align_failed", { error: describe(error) }));
  void runtime.queue.process(runtime.client).then(() => undefined).catch((error) => pi.logger.warn("hindsight.lifecycle.drain_failed", { error: describe(error) }));
}

async function startChild(ctx: ExtensionContext, pi: ExtensionAPI): Promise<void> {
  // Children may inherit an exact parent view, but never main-only identity or writes.
  const parent = runtimeFor(ctx);
  if (parent !== undefined) {
    const runtime = new HindsightPluginRuntime({
      config: parent.config,
      cwd: ctx.cwd,
      paths: parent.paths,
      loaded: parent.loaded,
      sessionFile: ctx.sessionManager.getSessionFile(),
      agentId: ctx.agent.id,
      agentKind: "sub",
      readOnly: true,
      promptPack: parent.promptPack,
    });
    bindRuntime(ctx, runtime);
    return;
  }
  try {
    const discovery = await loadConfig(ctx.cwd, ctx.agent.name);
    if (discovery.status !== "ok" || !discovery.config.enabled) return;
    bindRuntime(ctx, runtimeFromDiscovery(discovery, ctx));
  } catch (error) {
    pi.logger.warn("hindsight.lifecycle.child_start_failed", { error: describe(error) });
  }
}

function isMainHook(ctx: ExtensionContext): boolean {
  return mainIdentity(ctx);
}

/** 钩子里的文案跟随该会话已装配运行时的语言；装配前按环境检测。 */
function localeFor(ctx: ExtensionContext): Locale {
  return runtimeFor(ctx)?.locale ?? resolveLocale("auto");
}

export function registerLifecycle(pi: ExtensionAPI, recall?: RecallService): void {
  setRuntimeLogger(pi.logger);
  const host = createLifecycleHost(pi);
  let active: ActiveSession | undefined;

  function retireSession(id: string, runtime: HindsightPluginRuntime | undefined, file: string | null | undefined): void {
    recall?.retire(id);
    clearStateById(id);
    if (runtime === undefined) return;
    // A child can resolve its parent's runtime; never tear down a session this registration does not own.
    if (runtime.mainSessionId !== id && runtime.owner.agentId !== id && runtime.mainSessionFile !== file) return;
    unbindRuntime({ sessionId: id, sessionFile: file ?? undefined, cwd: runtime.cwd }, runtime);
    stopRuntime(runtime);
  }

  function retireActive(): ActiveSession | undefined {
    const previous = active;
    active = undefined;
    if (previous !== undefined) retireSession(previous.sessionId, previous.runtime, previous.sessionFile);
    return previous;
  }

  /** The switch hook's ctx already belongs to the new session; only this registration's own runtime is torn down. */
  function retirePrevious(ctx: ExtensionContext, previousSessionFile: string | undefined): void {
    if (retireActive() !== undefined) return;
    if (previousSessionFile === undefined) return;
    const runtime = runtimeFor({ cwd: ctx.cwd, sessionFile: previousSessionFile });
    if (runtime?.mainSessionId == null) return;
    retireSession(runtime.mainSessionId, runtime, runtime.mainSessionFile ?? previousSessionFile);
  }

  async function startMain(ctx: ExtensionContext): Promise<void> {
    clearState(ctx);
    const state = stateFor(ctx, true)!;
    try {
      const runtime = await startRuntime(ctx, pi);
      active = { sessionId: sessionId(ctx), sessionFile: ctx.sessionManager.getSessionFile(), runtime };
      if (runtime === undefined) return;
      state.debounce = new DebounceTracker(runtime.config.recallDebounceTurns);
      attach(ctx, host, state, pi.logger);
      if (mainIdentity(ctx)) backgroundMaintenance(pi, runtime);
    } catch (error) {
      pi.logger.warn("hindsight.lifecycle.start_failed", { error: describe(error) });
    }
  }

  pi.on("session_start", async (_event, ctx) =>
    withLocale(localeFor(ctx), async () => {
      if (ctx.agent.kind === "sub") {
        await startChild(ctx, pi);
        active = { sessionId: sessionId(ctx), sessionFile: ctx.sessionManager.getSessionFile(), runtime: runtimeFor(ctx) };
        return;
      }
      retireActive();
      await startMain(ctx);
    }),
  );

  pi.on("session_switch", async (event, ctx) =>
    withLocale(localeFor(ctx), async () => {
      retirePrevious(ctx, event.previousSessionFile);
      if (ctx.agent.kind !== "main") return;
      // INV-16: switching initializes the runtime but never performs passive recall.
      await startMain(ctx);
    }),
  );

  pi.on("session_shutdown", (_event, ctx) =>
    withLocale(localeFor(ctx), () => {
      if (retireActive() !== undefined) return;
      const runtime = runtimeFor(ctx);
      const id = ctx.sessionManager.getSessionId();
      if (id !== undefined) retireSession(id, runtime, ctx.sessionManager.getSessionFile());
    }),
  );

  // The pre-compact fork copies the full conversation; recall must never block or cancel compaction.
  pi.on("session_before_compact", async (event, ctx) =>
    withLocale(localeFor(ctx), async () => {
      const runtime = runtimeFor(ctx);
      if (runtime === undefined || recall === undefined) return;
      const config = runtime.config;
      if (!isMainHook(ctx) || config.recallMode === "off" || !config.passiveTriggers.includes("post-compaction")) return;
      const state = stateFor(ctx, true)!;
      const pendingInline: PendingCompactionInline = { runtime, committed: false };
      state.pendingCompactionInline = pendingInline;
      const anchorId = event.preparation?.firstKeptEntryId ?? ctx.sessionManager.getLeafId() ?? "compact";
      const run = recall.request(ctx, runtime, {
        trigger: "post-compaction",
        query: event.customInstructions?.trim() ?? "",
        banks: config.banks.filter((bank) => bank.recall.enabled),
        anchorId,
      }).then((dispatch) => {
        if (runtimeFor(ctx) !== runtime) {
          if (state.pendingCompactionInline === pendingInline) state.pendingCompactionInline = undefined;
          recall.retire(sessionId(ctx));
          return;
        }
        if (state.pendingCompactionInline !== pendingInline) return;
        if (dispatch.kind === "inline" && dispatch.message !== undefined) {
          if (pendingInline.committed) {
            state.pendingCompactionInline = undefined;
            deliverPostCompactionInline(pi, ctx, dispatch.message);
          } else {
            pendingInline.message = dispatch.message;
          }
          return;
        }
        state.pendingCompactionInline = undefined;
      }).catch((error) => {
        if (state.pendingCompactionInline === pendingInline) state.pendingCompactionInline = undefined;
        pi.logger.warn("hindsight.lifecycle.compaction_recall_failed", { error: describe(error) });
      });
      // A native subagent dispatch only stages the fork and returns once the task is accepted, so
      // awaiting it snapshots the pre-compaction transcript before the compactor rewrites it.
      // Inline engines can wait on HTTP/judge calls; never let those stall compaction.
      if (config.recallMode === "subagent") await run;
      else void run;
    }),
  );

  pi.on("session_compact", async (_event: SessionCompactEvent, ctx) =>
    withLocale(localeFor(ctx), async () => {
      const state = stateFor(ctx, true)!;
      resetState(state);
      const runtime = runtimeFor(ctx);
      const pendingInline = state.pendingCompactionInline;
      if (pendingInline !== undefined) {
        if (runtime !== pendingInline.runtime) {
          state.pendingCompactionInline = undefined;
        } else if (pendingInline.message !== undefined) {
          state.pendingCompactionInline = undefined;
          deliverPostCompactionInline(pi, ctx, pendingInline.message);
        } else {
          pendingInline.committed = true;
        }
      }
      if (runtime === undefined) return;
      // Maintenance is independent of recall and remains main-only.
      if (ctx.agent.kind === "main") {
        try {
          await drainRetryQueue(ctx);
        } catch (error) {
          pi.logger.warn("hindsight.lifecycle.drain_failed", { error: describe(error) });
        }
      }
    }),
  );

  pi.on("context", async (event, ctx) =>
    withLocale(localeFor(ctx), async () => {
      const runtime = runtimeFor(ctx);
      if (runtime === undefined || recall === undefined) return;
      const config = runtime.config;
      if (!isMainHook(ctx) || config.recallMode === "off" || !config.passiveTriggers.includes("context")) return;
      const state = stateFor(ctx, true)!;
      state.turns += 1;
      const prompt = lastUserMessageContent(event.messages);
      if (prompt === undefined || isTrivialPrompt(prompt)) return;
      if (!passGate(state, config, false)) return;
      const key = `${runtime.generation}|${config.banks.map((bank) => bank.id).join(",")}|${prompt}`;
      const prior = cached(state, key);
      if (prior !== undefined) return { messages: patchContextMessages(event.messages, prior, config.recallInjectPosition) };
      const samples = sampleBranch(ctx, config);
      const built = buildAdaptiveRecallQuery(prompt, config, {
        lastTurn: config.recallContextStrategy === "adaptive" ? samples.lastTurn : undefined,
        taskContext: samples.taskContext,
      });
      if (built.query.trim().length === 0 || state.debounce?.unchanged(built.query) === true) return;
      const request = requestInline(pi, recall, ctx, runtime, state, built, "context");
      // Subagent dispatch must not block the outbound turn; inline results transform it as custom messages.
      if (config.recallMode === "subagent") {
        void request.catch((error) => pi.logger.warn("hindsight.lifecycle.context_recall_failed", { error: describe(error) }));
        return;
      }
      const message = await request;
      if (message === undefined) return;
      state.injectedThisSession += 1;
      recordInjected(state, message);
      remember(state, key, message);
      return { messages: patchContextMessages(event.messages, message, config.recallInjectPosition) };
    }),
  );

  pi.on("turn_end", async (event, ctx) =>
    withLocale(localeFor(ctx), async () => {
      const runtime = runtimeFor(ctx);
      if (runtime === undefined || recall === undefined) return;
      const config = runtime.config;
      if (!isMainHook(ctx) || config.recallMode === "off" || !config.passiveTriggers.includes("turn-end")) return;
      const state = stateFor(ctx, true)!;
      state.turns += 1;
      if (!passGate(state, config, true)) return;
      const prompt = lastUserMessageContent(ctx.sessionManager.getBranch().flatMap((entry) => entry.type === "message" ? [entry.message] : []));
      if (prompt === undefined || isTrivialPrompt(prompt)) return;
      const samples = sampleBranch(ctx, config);
      const built = buildAdaptiveRecallQuery(prompt, config, {
        lastTurn: {
          ...(config.recallContextStrategy === "adaptive" ? samples.lastTurn : {}),
          assistant: textOfMessage(event.message, config.recallTurnSampleChars) || undefined,
          toolResult: lastToolResult(event.toolResults, config.recallTurnSampleChars),
        },
        taskContext: samples.taskContext,
      });
      if (built.query.trim().length === 0 || state.debounce?.unchanged(built.query) === true) return;
      const message = await requestInline(pi, recall, ctx, runtime, state, built, "turn-end");
      if (message !== undefined) {
        state.injectedThisSession += 1;
        recordInjected(state, message);
      }
    }),
  );
}

function deliverInline(pi: ExtensionAPI, message: CustomMessagePayload): void {
  pi.sendMessage(message, { deliverAs: "nextTurn", triggerTurn: false });
}

function deliverPostCompactionInline(pi: ExtensionAPI, ctx: ExtensionContext, message: CustomMessagePayload): void {
  const session = ownerSession(ctx);
  if (isSessionIdle(ctx, session)) {
    pi.sendMessage(message, { triggerTurn: false });
    return;
  }
  if (isAgentLoopStreaming(session)) {
    pi.sendMessage(message, { deliverAs: "aside" });
    return;
  }
  pi.sendMessage(message, { deliverAs: "nextTurn", triggerTurn: false });
}

async function requestInline(
  pi: ExtensionAPI,
  recall: RecallService,
  ctx: ExtensionContext,
  runtime: HindsightPluginRuntime,
  state: SessionRecallState,
  built: { query: string; taskContext: string | null },
  trigger: "context" | "turn-end",
): Promise<CustomMessagePayload | undefined> {
  const controller = new AbortController();
  const timeout = runtime.config.injectTimeoutMs;
  const timer = timeout > 0 ? setTimeout(() => controller.abort(), timeout) : undefined;
  try {
    const dispatch = await recall.request(ctx, runtime, {
      trigger,
      query: built.query,
      banks: runtime.config.banks.filter((bank) => bank.recall.enabled),
      anchorId: ctx.sessionManager.getLeafId(),
      signal: controller.signal,
    });
    if (dispatch.kind === "inline" && dispatch.message !== undefined) {
      // The service receives bounded context in its request; legacy inline rendering keeps its own metadata.
      if (trigger === "turn-end") deliverInline(pi, dispatch.message);
      return dispatch.message;
    }
    return undefined;
  } catch (error) {
    pi.logger.warn(`hindsight.lifecycle.${trigger}_recall_failed`, { error: describe(error) });
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function passGate(state: SessionRecallState, config: HindsightConfig, completedTurn: boolean): boolean {
  if (config.passiveCadence === "every-n-turns" && config.recallEveryNTurns > 1) {
    if (completedTurn ? state.turns % config.recallEveryNTurns !== 0 : state.turns === 0 || state.turns % config.recallEveryNTurns !== 0) return false;
  }
  if (config.recallMinIntervalMs > 0 && Date.now() - state.lastRecallAt < config.recallMinIntervalMs) return false;
  state.lastRecallAt = Date.now();
  return true;
}

function isTrivialPrompt(prompt: string): boolean {
  const cleaned = prompt.trim();
  if (cleaned.length <= 2) return true;
  return /^(?:ok|okay|continue|go|yes|no|好的|收到|继续|确认|撤回|重试|了解|明白)[.!?。！？]*$/i.test(cleaned);
}

function lastUserMessageContent(messages: readonly AgentMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const content = "content" in message ? message.content : undefined;
    if (typeof content === "string" && content.trim().length > 0) return content;
    if (Array.isArray(content)) {
      const text = content.map((block) => typeof block === "object" && block !== null && "text" in block ? String(block.text) : "").join(" ");
      if (text.trim().length > 0) return text;
    }
  }
  return undefined;
}

function patchContextMessages(messages: readonly AgentMessage[], injected: CustomMessagePayload, position: string): AgentMessage[] {
  if (typeof injected === "string") {
    const message = { role: "custom", customType: "hindsight.recall", content: injected, timestamp: Date.now(), attribution: "agent", display: true } as unknown as AgentMessage;
    return position === "prepend" ? [message, ...messages] : [...messages, message];
  }
  const message = { ...injected, role: "custom", timestamp: Date.now() } as unknown as AgentMessage;
  return position === "prepend" ? [message, ...messages] : [...messages, message];
}

export interface BranchSamples {
  readonly taskContext: readonly RecallTurnSample[];
  readonly lastTurn: LastTurn;
}

/** Bounded role-filtered samples of the caller's current branch. */
export function sampleBranch(ctx: ExtensionContext, config: HindsightConfig): BranchSamples {
  const roles = contextRoles(config.recallContextRoles);
  const limit = Math.max(0, Math.trunc(config.recallTurnSampleChars));
  const messages: BranchMessage[] = [];
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "message") continue;
    messages.push({ role: entry.message.role, content: "content" in entry.message ? entry.message.content : undefined });
  }
  const taskContext: RecallTurnSample[] = [];
  if (config.recallContextTurns > 0 && limit > 0) {
    for (const turn of lastTurns(messages, Math.trunc(config.recallContextTurns))) {
      const newest = new Map<string, number>();
      for (const index of turn) {
        const message = messages[index];
        if (message !== undefined && roles.has(message.role)) newest.set(message.role, index);
      }
      for (const index of [...newest.values()].sort((left, right) => left - right)) {
        const message = messages[index];
        if (message === undefined) continue;
        const text = textOfMessage(message, limit);
        if (text.length > 0) taskContext.push({ role: message.role, text });
      }
    }
  }
  return { taskContext, lastTurn: lastTurnOf(messages, limit) };
}

interface BranchMessage {
  readonly role: string;
  readonly content?: unknown;
}

function contextRoles(configured: readonly string[]): ReadonlySet<string> {
  const roles = new Set<string>();
  for (const role of configured) {
    if (role === "user" || role === "assistant") roles.add(role);
    else if (role === "tool" || role === "toolResult") roles.add("toolResult");
  }
  return roles;
}

function lastTurns(messages: readonly BranchMessage[], count: number): number[][] {
  const starts: number[] = [];
  for (let index = messages.length - 1; index >= 0 && starts.length < count; index -= 1) {
    if (messages[index]?.role === "user") starts.push(index);
  }
  if (starts.length === 0) return messages.length === 0 ? [] : [[...messages.keys()]];
  starts.reverse();
  return starts.map((from, position) => {
    const to = starts[position + 1] ?? messages.length;
    return Array.from({ length: to - from }, (_unused, offset) => from + offset);
  });
}

function lastTurnOf(messages: readonly BranchMessage[], limit: number): LastTurn {
  let assistant: string | undefined;
  let toolResult: string | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (assistant !== undefined && toolResult !== undefined) break;
    const message = messages[index];
    if (message === undefined) continue;
    const text = textOfMessage(message, limit);
    if (text.length === 0) continue;
    if (message.role === "assistant") assistant ??= text;
    else if (message.role === "toolResult") toolResult ??= text;
  }
  return { ...(assistant === undefined ? {} : { assistant }), ...(toolResult === undefined ? {} : { toolResult }) };
}

function textOfMessage(message: unknown, limit: number): string {
  if (limit <= 0 || typeof message !== "object" || message === null || !("content" in message)) return "";
  const content = message.content;
  const text = typeof content === "string" ? content : textParts(content);
  return text.length > limit ? text.slice(-limit) : text;
}

function lastToolResult(toolResults: readonly unknown[], limit: number): string | undefined {
  for (let index = toolResults.length - 1; index >= 0; index -= 1) {
    const text = textOfMessage(toolResults[index], limit);
    if (text.length > 0) return text;
  }
  return undefined;
}

function textParts(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
  }
  return parts.join("\n");
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
