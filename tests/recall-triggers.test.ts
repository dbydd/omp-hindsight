import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { UserMessage } from "@oh-my-pi/pi-ai";
import type { CustomMessagePayload, ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { parseConfig } from "../src/core/config.ts";
import { RetryQueue } from "../src/core/queue.ts";
import type { HindsightConfig } from "../src/core/types.ts";
import { registerLifecycle } from "../src/plugin/lifecycle.ts";
import { isRecallSubagent } from "../src/plugin/recall-host.ts";
import { bindRuntime, HindsightPluginRuntime, runtimeFor, setConfigLoader, stopRuntime } from "../src/plugin/runtime.ts";
import type { RecallDispatch, RecallRequest, RecallService } from "../src/plugin/recall-service.ts";

type Handler = (event: never, ctx: ExtensionContext) => unknown;

interface Sent {
  message: CustomMessagePayload;
  options: { deliverAs?: string; triggerTurn?: boolean };
}

interface Request {
  ctx: ExtensionContext;
  req: RecallRequest;
}

interface Harness {
  pi: ExtensionAPI;
  handlers: Map<string, Handler[]>;
  requests: Request[];
  sent: Sent[];
  warns: string[];
  inline: InlineResult;
  service: RecallService;
}

interface InlineResult {
  kind: "inline";
  engine: "programmatic" | "judge";
  reached: string[];
  failed: string[];
  message: CustomMessagePayload;
}

interface Parent {
  id: string;
  root: string;
  cwd: string;
  sm: SessionManager;
  runtime: HindsightPluginRuntime;
  ctx: ExtensionContext;
}

let roots: string[] = [];
// The developer's real ~/.omp config must never leak into these lifecycle tests.
let configs = new Map<string, HindsightConfig>();

function config(patch: Record<string, unknown> = {}): HindsightConfig {
  const parsed = parseConfig({
    baseUrl: "http://127.0.0.1:1",
    recallInSubagents: true,
    recallDebounceTurns: 0,
    recallMinIntervalMs: 0,
    passiveTriggers: ["post-compaction"],
    banks: [
      { id: "team", bankId: "remote-team", recall: { enabled: true }, retain: { mode: "manual", scopes: "per_tag" } },
    ],
    ...patch,
  }, { role: "main" });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.config;
}

function inlineResult(engine: "programmatic" | "judge" = "programmatic"): InlineResult {
  return {
    kind: "inline",
    engine,
    reached: ["team"],
    failed: [],
    message: {
      role: "custom",
      customType: "hindsight.recall",
      content: "<hindsight_memories>evidence</hindsight_memories>",
      display: true,
      attribution: "agent",
      details: { fence: "hindsight_memories", query: "evidence", banks: ["team"], facts: [], trigger: "post-compaction", engine },
    } as CustomMessagePayload,
  };
}

function harness(): Harness {
  const handlers = new Map<string, Handler[]>();
  const requests: Request[] = [];
  const sent: Sent[] = [];
  const warns: string[] = [];
  const inline = inlineResult();
  const service: RecallService = {
    async request(ctx, _runtime, req): Promise<RecallDispatch> {
      requests.push({ ctx, req });
      return inline;
    },
    retire() {},
  };
  const pi = {
    on(name: string, handler: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    sendMessage(message: CustomMessagePayload, options: Sent["options"] = {}) {
      sent.push({ message, options });
    },
    logger: {
      warn(message: string) {
        warns.push(message);
      },
      error() {},
      info() {},
      debug() {},
    },
  } as unknown as ExtensionAPI;
  return { pi, handlers, requests, sent, warns, inline, service };
}

async function emit(h: Harness, name: string, event: unknown = {}, ctx: ExtensionContext): Promise<unknown> {
  let result: unknown;
  for (const handler of h.handlers.get(name) ?? []) result = (await handler(event as never, ctx)) ?? result;
  return result;
}

async function parent(id: string, patch: Record<string, unknown> = {}): Promise<Parent> {
  const root = await mkdtemp(join(tmpdir(), "hs-trigger-"));
  roots.push(root);
  const cwd = join(root, "project");
  const sessions = join(root, "sessions");
  await Promise.all([mkdir(cwd), mkdir(sessions)]);
  const sm = SessionManager.create(cwd, sessions, undefined, { sessionId: id });
  sm.appendMessage({ role: "user", content: "investigate index migration", timestamp: Date.now() } as UserMessage);
  const cfg = config(patch);
  configs.set(cwd, cfg);
  const runtime = new HindsightPluginRuntime({ config: cfg, cwd, paths: { global: join(root, "global.json"), project: join(cwd, ".omp", "omp-hindsight.json") }, loaded: [], mainSessionId: id, sessionFile: sm.getSessionFile(), agentId: id, agentKind: "main" });
  const ctx = {
    cwd,
    sessionManager: sm,
    agent: { kind: "main", id, name: "main", depth: 0 },
    hasUI: false,
    model: undefined,
  } as unknown as ExtensionContext;
  bindRuntime(ctx, runtime);
  return { id, root, cwd, sm, runtime, ctx };
}

async function child(h: Harness, p: Parent, id: string, role = "general") {
  const storage = Reflect.get(p.sm, "getStorage").call(p.sm);
  const sm = SessionManager.create(p.cwd, join(p.root, "children"), storage, { sessionId: id });
  const ctx = {
    ...p.ctx,
    sessionManager: sm,
    agent: { kind: "sub", id, name: role, depth: 1, parentId: p.id },
  } as unknown as ExtensionContext;
  return { id, sm, ctx };
}

beforeEach(async () => {
  configs = new Map();
  setConfigLoader(async (cwd, _role, paths) => {
    const config = configs.get(cwd);
    return config === undefined
      ? { status: "missing", paths }
      : { status: "ok", paths, config, loaded: [] };
  });
});

afterEach(async () => {
  await stopRuntime();
  AgentRegistry.resetGlobalForTests();
  setConfigLoader(undefined);
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots = [];
});

describe("default passive lifecycle", () => {
  test("start, switch, context and turn-end perform no recall", async () => {
    const h = harness();
    const p = await parent("owner-default");
    registerLifecycle(h.pi, h.service);
    await emit(h, "session_start", {}, p.ctx);
    await emit(h, "session_switch", {}, p.ctx);
    await emit(h, "context", { messages: [{ role: "user", content: "investigate index migration" }] }, p.ctx);
    await emit(h, "turn_end", { message: { role: "assistant", content: [] }, toolResults: [] }, p.ctx);
    expect(h.requests).toHaveLength(0);
    expect(h.sent).toHaveLength(0);
  });

  test("ordinary task and labor subagents stay unaffected", async () => {
    const h = harness();
    const p = await parent("owner-children");
    registerLifecycle(h.pi, h.service);
    await emit(h, "session_start", {}, p.ctx);
    for (const role of ["task", "labor"]) {
      const c = await child(h, p, `child-${role}`, role);
      expect(isRecallSubagent(c.ctx)).toBe(false);
      await emit(h, "session_start", {}, c.ctx);
      expect(runtimeFor(c.ctx)?.readOnly).toBe(true);
      expect(runtimeFor(c.ctx)?.mainSessionId).toBeNull();
    }
    expect(h.requests).toHaveLength(0);
  });
});

describe("pre-compaction trigger", () => {
  test("fires the fork before compaction and never cancels it", async () => {
    const h = harness();
    const p = await parent("owner-precompact");
    registerLifecycle(h.pi, h.service);
    const result = await emit(h, "session_before_compact", {
      preparation: { firstKeptEntryId: "kept-1" },
      branchEntries: [],
      customInstructions: "keep the migration constraints",
      signal: new AbortController().signal,
    }, p.ctx);
    expect(result).toBeUndefined();
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.req).toMatchObject({
      trigger: "post-compaction",
      query: "keep the migration constraints",
      anchorId: "kept-1",
    });
  });

  test("subagent dispatch finishes before the hook resolves and holds inline fallback until session_compact", async () => {
    const h = harness();
    const p = await parent("owner-precompact-subagent");
    const { promise, resolve } = Promise.withResolvers<RecallDispatch>();
    h.service.request = () => promise;
    registerLifecycle(h.pi, h.service);
    let resolved = false;
    const hook = emit(h, "session_before_compact", {
      preparation: { firstKeptEntryId: "kept-1" },
      branchEntries: [],
      signal: new AbortController().signal,
    }, p.ctx).then((value) => {
      resolved = true;
      return value;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(h.sent).toHaveLength(0);
    resolve(h.inline);
    await expect(hook).resolves.toBeUndefined();
    expect(h.sent).toHaveLength(0);
    await emit(h, "session_compact", {}, p.ctx);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.options).toEqual({ triggerTurn: false });
  });

  test("a recall failure is logged and never blocks compaction", async () => {
    const h = harness();
    const p = await parent("owner-precompact-error");
    h.service.request = async () => {
      throw new Error("recall exploded");
    };
    registerLifecycle(h.pi, h.service);
    const result = await emit(h, "session_before_compact", {
      preparation: { firstKeptEntryId: "kept-1" },
      branchEntries: [],
      signal: new AbortController().signal,
    }, p.ctx);
    await Promise.resolve();
    expect(result).toBeUndefined();
    expect(h.warns).toContain("hindsight.lifecycle.compaction_recall_failed");
  });

  test("inline results wait for session_compact, support late resolution and mid-turn aside, and drop stale runtimes", async () => {
    // Case 1: inline resolves before session_compact (idle).
    const h = harness();
    const p = await parent("owner-precompact-inline", { recallMode: "programmatic" });
    registerLifecycle(h.pi, h.service);
    await emit(h, "session_before_compact", {
      preparation: { firstKeptEntryId: "kept-1" },
      branchEntries: [],
      signal: new AbortController().signal,
    }, p.ctx);
    await Promise.resolve();
    expect(h.sent).toHaveLength(0);
    await emit(h, "session_compact", {}, p.ctx);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.message).toMatchObject({ role: "custom", customType: "hindsight.recall", attribution: "agent" });
    expect(h.sent[0]?.options).toEqual({ triggerTurn: false });

    // Case 2: session_compact commits before slow inline resolves during mid-turn streaming.
    const late = harness();
    const m = await parent("owner-precompact-late", { recallMode: "programmatic" });
    const lateSession = {
      sessionManager: m.sm,
      isStreaming: true,
      agent: { state: { isStreaming: true } },
    } as unknown as AgentSession;
    AgentRegistry.global().register({ id: m.id, displayName: m.id, kind: "main", session: lateSession, sessionFile: m.sm.getSessionFile() });
    const lateCtx = { ...m.ctx, isIdle: () => false } as unknown as ExtensionContext;
    const latePending = Promise.withResolvers<RecallDispatch>();
    late.service.request = () => latePending.promise;
    registerLifecycle(late.pi, late.service);
    await emit(late, "session_before_compact", {
      preparation: { firstKeptEntryId: "kept-2" },
      branchEntries: [],
      signal: new AbortController().signal,
    }, lateCtx);
    await emit(late, "session_compact", {}, lateCtx);
    expect(late.sent).toHaveLength(0);
    latePending.resolve(late.inline);
    await Promise.resolve();
    await Promise.resolve();
    expect(late.sent).toHaveLength(1);
    expect(late.sent[0]?.options).toEqual({ deliverAs: "aside" });

    // Case 3: stale runtime after session stop is ignored even if session_compact runs.
    const stale = harness();
    const q = await parent("owner-precompact-stale", { recallMode: "programmatic" });
    const { promise, resolve } = Promise.withResolvers<RecallDispatch>();
    stale.service.request = () => promise;
    registerLifecycle(stale.pi, stale.service);
    await emit(stale, "session_before_compact", {
      preparation: { firstKeptEntryId: "kept-1" },
      branchEntries: [],
      signal: new AbortController().signal,
    }, q.ctx);
    stopRuntime(q.runtime);
    resolve(stale.inline);
    await emit(stale, "session_compact", {}, q.ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(stale.sent).toHaveLength(0);
  });

  test("recall-off or an unselected trigger performs no request", async () => {
    const off = harness();
    const p = await parent("owner-precompact-off", { recallMode: "off" });
    registerLifecycle(off.pi, off.service);
    await emit(off, "session_before_compact", { preparation: { firstKeptEntryId: "kept-1" }, branchEntries: [], signal: new AbortController().signal }, p.ctx);
    expect(off.requests).toHaveLength(0);

    const disabled = harness();
    const q = await parent("owner-precompact-disabled", { passiveTriggers: [] });
    registerLifecycle(disabled.pi, disabled.service);
    await emit(disabled, "session_before_compact", { preparation: { firstKeptEntryId: "kept-1" }, branchEntries: [], signal: new AbortController().signal }, q.ctx);
    expect(disabled.requests).toHaveLength(0);
  });
});

describe("committed compaction", () => {
  test("drains the queue without firing recall again", async () => {
    const h = harness();
    const p = await parent("owner-compact");
    registerLifecycle(h.pi, h.service);
    const originalProcess = p.runtime.queue.process;
    let drains = 0;
    p.runtime.queue.process = async () => {
      drains++;
      return { sent: [], queued: [], failed: [], corrupt: [] };
    };
    try {
      await Promise.all([
        emit(h, "session_compact", {}, p.ctx),
        emit(h, "session_compact", {}, p.ctx),
      ]);
      await emit(h, "session_compact", {}, p.ctx);
      expect(drains).toBe(3);
      expect(h.requests).toHaveLength(0);
    } finally {
      p.runtime.queue.process = originalProcess;
    }
  });
});

describe("opted-in legacy triggers", () => {
  test("context respects every-n-turns cadence and returns only custom messages", async () => {
    const h = harness();
    const p = await parent("owner-context", { recallMode: "programmatic", passiveTriggers: ["context"], passiveCadence: "every-n-turns", recallEveryNTurns: 2 });
    registerLifecycle(h.pi, h.service);
    const messages: AgentMessage[] = [{ role: "user", content: "investigate index migration", timestamp: Date.now() } as AgentMessage];
    expect(await emit(h, "context", { messages }, p.ctx)).toBeUndefined();
    const result = await emit(h, "context", { messages }, p.ctx) as { messages: AgentMessage[] };
    expect(h.requests).toHaveLength(1);
    expect(result.messages.at(-1)).toMatchObject({ role: "custom", customType: "hindsight.recall", attribution: "agent" });
  });

  test("turn-end respects cadence and sends agent-attributed nextTurn messages", async () => {
    const h = harness();
    const p = await parent("owner-turn", { recallMode: "programmatic", passiveTriggers: ["turn-end"], passiveCadence: "every-n-turns", recallEveryNTurns: 2 });
    registerLifecycle(h.pi, h.service);
    const event = { message: { role: "assistant", content: [{ type: "text", text: "checked" }] }, toolResults: [] };
    await emit(h, "turn_end", event, p.ctx);
    expect(h.requests).toHaveLength(0);
    await emit(h, "turn_end", event, p.ctx);
    expect(h.requests).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.options).toEqual({ deliverAs: "nextTurn", triggerTurn: false });
  });
});

describe("session teardown", () => {
  test("switch retires the previous owner, binds the new session, and recalls nothing", async () => {
    const h = harness();
    const a = await parent("owner-a");
    const b = await parent("owner-b");
    const c = await parent("owner-c");
    const retired: string[] = [];
    h.service.retire = (id) => retired.push(id);
    registerLifecycle(h.pi, h.service);
    await emit(h, "session_start", {}, a.ctx);
    expect(runtimeFor(a.ctx)).toBeDefined();
    await emit(h, "session_switch", { reason: "new", previousSessionFile: a.sm.getSessionFile() }, b.ctx);
    expect(retired).toEqual(["owner-a"]);
    expect(runtimeFor(a.ctx)).toBeUndefined();
    expect(runtimeFor(b.ctx)).toBeDefined();
    expect(runtimeFor(c.ctx)).toBe(c.runtime);
    expect(h.requests).toHaveLength(0);
    await emit(h, "session_shutdown", {}, b.ctx);
    expect(retired).toEqual(["owner-a", "owner-b"]);
    expect(runtimeFor(b.ctx)).toBeUndefined();
  });

  test("a compaction inside a child neither recalls nor drains", async () => {
    const h = harness();
    const p = await parent("owner-child-compact");
    registerLifecycle(h.pi, h.service);
    const originalProcess = RetryQueue.prototype.process;
    let drains = 0;
    RetryQueue.prototype.process = async () => {
      drains++;
      return { sent: [], queued: [], failed: [], corrupt: [] };
    };
    try {
      const c = await child(h, p, "ordinary-compact", "labor");
      await emit(h, "session_start", {}, c.ctx);
      await emit(h, "session_before_compact", { preparation: { firstKeptEntryId: "kept-1" }, branchEntries: [], signal: new AbortController().signal }, c.ctx);
      await emit(h, "session_compact", {}, c.ctx);
      expect(h.requests).toHaveLength(0);
      expect(drains).toBe(0);
    } finally {
      RetryQueue.prototype.process = originalProcess;
    }
  });
});
