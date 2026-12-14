import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool, AgentToolResult } from "@oh-my-pi/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { parseConfig } from "../src/core/config.ts";
import type { HindsightConfig } from "../src/core/types.ts";
import { bindRuntime, HindsightPluginRuntime, stopRuntime } from "../src/plugin/runtime.ts";
import { createRecallService, type InlineRecallFn, type RecallDispatch, type RecallService } from "../src/plugin/recall-service.ts";

type Handler = (event: never, ctx: ExtensionContext) => unknown;

interface Controls {
  jobs: boolean;
  planMode: boolean;
  task: boolean;
  idle: boolean;
  agentStreaming: boolean;
  jobStatuses: Map<string, "running" | "completed" | "failed" | "cancelled">;
}

interface Parent {
  id: string;
  agentId: string;
  sm: SessionManager;
  file: string;
  runtime: HindsightPluginRuntime;
  api: AgentSession;
  ctx: ExtensionContext;
  controls: Controls;
}

let roots: string[];
let pi: ExtensionAPI;
let handlers: Map<string, Handler[]>;
let sent: { message: { content: string; attribution: string; customType: string; display: boolean; excludeFromContext?: boolean; details: Record<string, unknown> }; options?: { deliverAs?: string; triggerTurn?: boolean } }[];
let calls: { id: string; input: Record<string, unknown> }[];
let taskImpl: (id: string, input: Record<string, unknown>) => Promise<AgentToolResult<unknown>>;
let inlineImpl: InlineRecallFn;
let parents: Parent[];

function config(patch: Record<string, unknown> = {}): HindsightConfig {
  const parsed = parseConfig({
    baseUrl: "http://127.0.0.1:1",
    recallMode: "subagent",
    banks: [
      { id: "team", bankId: "remote-team", recall: { enabled: true }, retain: { mode: "manual", scopes: "per_tag" } },
      { id: "other", bankId: "remote-other", recall: { enabled: true }, retain: { mode: "manual", scopes: "per_tag" } },
    ],
    ...patch,
  }, { role: "main" });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.config;
}

function makeTool(name: string, run: (id: string, input: Record<string, unknown>) => Promise<AgentToolResult<unknown>>): AgentTool {
  return {
    name,
    label: name,
    description: name,
    parameters: {} as AgentTool["parameters"],
    execute: (id: string, input: unknown) => {
      calls.push({ id, input: input as Record<string, unknown> });
      return run(id, input as Record<string, unknown>);
    },
  } as AgentTool;
}

async function emit(name: string, event: unknown, ctx: ExtensionContext): Promise<unknown> {
  let result: unknown;
  for (const handler of handlers.get(name) ?? []) result = (await handler(event as never, ctx)) ?? result;
  return result;
}

async function parent(id = "owner-a", patch: Record<string, unknown> = {}): Promise<Parent> {
  const root = roots[roots.length - 1]!;
  const cwd = join(root, id);
  const sessions = join(root, `${id}-sessions`);
  await Promise.all([mkdir(cwd), mkdir(sessions)]);
  const sm = SessionManager.create(cwd, sessions, undefined, { sessionId: id });
  sm.appendMessage({ role: "user", content: "investigate index migration", timestamp: Date.now() });
  const file = sm.getSessionFile()!;
  const cfg = config(patch);
  const agentId = `Main-${id}`;
  const runtime = new HindsightPluginRuntime({ config: cfg, cwd, paths: { global: "", project: "" }, loaded: [], mainSessionId: id, sessionFile: file, agentId });
  const controls: Controls = {
    jobs: true,
    planMode: false,
    task: true,
    idle: true,
    agentStreaming: false,
    jobStatuses: new Map(),
  };
  const api = {
    sessionManager: sm,
    settings: Settings.isolated(),
    get isStreaming() {
      return !controls.idle;
    },
    agent: {
      state: {
        get isStreaming() {
          return controls.agentStreaming;
        },
      },
    },
    get asyncJobManager() {
      return controls.jobs
        ? {
            getJob: (jobId: string) => {
              const status = controls.jobStatuses.get(jobId);
              return status === undefined ? undefined : { id: jobId, status };
            },
          }
        : undefined;
    },
    getPlanModeState: () => controls.planMode ? { enabled: true } : undefined,
    getToolForEvalBridge: (name: string) => controls.task && name === "task" ? makeTool("task", taskImpl) : undefined,
    getToolByName: () => undefined,
  } as unknown as AgentSession;
  const ctx = {
    cwd,
    sessionManager: sm,
    agent: { kind: "main", id: agentId, name: "main", depth: 0 },
    isIdle: () => controls.idle,
  } as unknown as ExtensionContext;
  AgentRegistry.global().register({ id: agentId, displayName: agentId, kind: "main", session: api, sessionFile: file });
  bindRuntime(ctx, runtime);
  const created = { id, agentId, sm, file, runtime, api, ctx, controls };
  parents.push(created);
  return created;
}

function inline(engine: "programmatic" | "judge" = "programmatic"): Extract<RecallDispatch, { kind: "inline" }> {
  return { kind: "inline", engine, reached: ["team"], failed: [] };
}

function request(service: RecallService, p: Parent, query = "why two passes", trigger: "explicit" | "post-compaction" = "explicit", anchorId: string | null = null) {
  return service.request(p.ctx, p.runtime, { trigger, query, anchorId, banks: p.runtime.config.banks });
}

beforeEach(async () => {
  roots = [await mkdtemp(join(tmpdir(), "hs-service-"))];
  handlers = new Map();
  sent = [];
  calls = [];
  parents = [];
  pi = {
    on(name: string, handler: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    sendMessage(message: unknown, options: unknown) {
      sent.push({ message, options } as (typeof sent)[number]);
    },
    logger: { warn() {}, error() {}, info() {}, debug() {} },
  } as unknown as ExtensionAPI;
  taskImpl = async (id, input) => ({
    content: [{ type: "text", text: "started" }],
    details: { async: { type: "task", jobId: `job-${calls.length}` }, progress: [{ id: String(input.name) }] },
  });
  inlineImpl = async (_ctx, _runtime, _req, engine) => inline(engine);
});

afterEach(async () => {
  for (const p of parents) await emit("session_shutdown", {}, p.ctx);
  await stopRuntime();
  AgentRegistry.resetGlobalForTests();
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

describe("gating", () => {
  test("recall off never reaches the task tool or the inline engine", async () => {
    const p = await parent("owner-off", { recallMode: "off" });
    let inlineCalls = 0;
    const service = createRecallService(pi, async (...args) => { inlineCalls++; return inlineImpl(...args); });
    expect(await request(service, p)).toMatchObject({ kind: "skipped", code: "recall_disabled" });
    expect(calls).toHaveLength(0);
    expect(inlineCalls).toBe(0);
  });

  test("a spawned recall subagent is guarded against recursion", async () => {
    const p = await parent();
    const service = createRecallService(pi, inlineImpl);
    const recallCtx = { ...p.ctx, agent: { kind: "sub", id: "HindsightRecall_abc123", name: "task", depth: 1, parentId: p.agentId } } as unknown as ExtensionContext;
    expect(await service.request(recallCtx, p.runtime, { trigger: "explicit", query: "x", banks: p.runtime.config.banks, anchorId: null })).toMatchObject({ code: "recursion_guard" });
    expect(calls).toHaveLength(0);
  });

  test("disabled banks are rejected before launch", async () => {
    const p = await parent();
    const service = createRecallService(pi, inlineImpl);
    const bank = p.runtime.config.banks[0]!;
    expect(await service.request(p.ctx, p.runtime, { trigger: "explicit", query: "x", banks: [{ ...bank, bankId: "other-binding" }], anchorId: null })).toMatchObject({ code: "bank_disabled" });
    expect(calls).toHaveLength(0);
  });
});

describe("subagent dispatch", () => {
  test("explicit recall launches the built-in task agent from the current conversation", async () => {
    const p = await parent();
    const service = createRecallService(pi, inlineImpl);
    const dispatch = await request(service, p);
    expect(dispatch).toMatchObject({ kind: "agent", disposition: "started", jobId: "job-1" });
    if (dispatch.kind !== "agent") return;
    expect(dispatch.agentId).toMatch(/^HindsightRecall_/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toMatch(/^hindsight-recall-/);
    expect(calls[0]!.input).toMatchObject({ agent: "task", isolated: false });
    expect(String(calls[0]!.input.task)).toContain("why two passes");
    expect(String(calls[0]!.input.task)).toContain("agent://Main-owner-a");
    expect(sent).toHaveLength(0);
  });

  test("post-compaction handle waits for session_compact, adapts to streaming state, and dedupes the boundary", async () => {
    const p = await parent();
    const service = createRecallService(pi, inlineImpl);

    // Staged during session_before_compact: never sent before compaction commits.
    expect(await request(service, p, "", "post-compaction", "anchor-1")).toMatchObject({ kind: "agent" });
    expect(sent).toHaveLength(0);

    // Idle compaction: immediate default delivery after compaction entry, no turn started.
    await emit("session_compact", {}, p.ctx);
    expect(sent).toHaveLength(1);
    const handle = sent[0]!;
    expect(handle.message.customType).toBe("hindsight.recall.handle");
    expect(handle.message.attribution).toBe("agent");
    expect(handle.message.display).toBe(true);
    expect(handle.message.excludeFromContext).toBeUndefined();
    expect(handle.options).toEqual({ triggerTurn: false });
    expect(handle.message.content).toContain("agent://");
    expect(handle.message.content).toContain("proc://job-1");
    expect(handle.message.content).toContain("team");
    expect(handle.message.content).toContain('write({ path: "agent://');
    expect(handle.message.details).toMatchObject({ banks: ["team", "other"], anchorId: "anchor-1" });

    // Duplicate boundary is skipped and does not re-stage a handle.
    expect(await request(service, p, "", "post-compaction", "anchor-1")).toMatchObject({ code: "already_requested" });
    await emit("session_compact", {}, p.ctx);
    expect(calls).toHaveLength(1);
    expect(sent).toHaveLength(1);

    // Mid-turn streaming compaction: delivers as aside at the next step boundary instead of nextTurn.
    p.controls.idle = false;
    p.controls.agentStreaming = true;
    expect(await request(service, p, "", "post-compaction", "anchor-2")).toMatchObject({ kind: "agent" });
    expect(sent).toHaveLength(1);
    await emit("session_compact", {}, p.ctx);
    expect(calls).toHaveLength(2);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.message.excludeFromContext).toBeUndefined();
    expect(sent[1]!.options).toEqual({ deliverAs: "aside" });

    // Unwinding post-turn/pre-prompt compaction: excludes from context so it neither strands on nextTurn nor wakes a turn.
    p.controls.idle = false;
    p.controls.agentStreaming = false;
    expect(await request(service, p, "", "post-compaction", "anchor-3")).toMatchObject({ kind: "agent" });
    await emit("session_compact", {}, p.ctx);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.message.excludeFromContext).toBe(true);
    expect(sent[2]!.options).toEqual({ triggerTurn: false });

    // Settled subagent before session_compact: suppress stale Started card.
    p.controls.idle = true;
    p.controls.jobStatuses.set("job-4", "completed");
    expect(await request(service, p, "", "post-compaction", "anchor-4")).toMatchObject({ kind: "agent", jobId: "job-4" });
    await emit("session_compact", {}, p.ctx);
    expect(sent).toHaveLength(3);

    // Retired session clears both dedupe key and any staged handle from a cancelled compaction.
    p.controls.jobStatuses.clear();
    expect(await request(service, p, "", "post-compaction", "anchor-5")).toMatchObject({ kind: "agent" });
    service.retire(p.id);
    await emit("session_compact", {}, p.ctx);
    expect(sent).toHaveLength(3);
    expect(await request(service, p, "", "post-compaction", "anchor-5")).toMatchObject({ kind: "agent" });
    await emit("session_compact", {}, p.ctx);
    expect(sent).toHaveLength(4);
  });

  test("fallback to the inline engine only when configured, otherwise a diagnostic error", async () => {
    const fallback = await parent("owner-fallback", { recallFallback: "programmatic" });
    fallback.controls.jobs = false;
    const fallbackInline: InlineRecallFn = async (_ctx, _runtime, _req, engine) => inline(engine);
    const fallbackService = createRecallService(pi, fallbackInline);
    const inlineResult = await request(fallbackService, fallback);
    expect(inlineResult).toMatchObject({ kind: "inline", engine: "programmatic" });
    if (inlineResult.kind === "inline") expect(inlineResult.reason).toContain("job_manager_unavailable");
    expect(calls).toHaveLength(0);

    const diagnostic = await parent("owner-diagnostic", { recallFallback: "diagnostic" });
    diagnostic.controls.jobs = false;
    let diagnosticInline = 0;
    const diagnosticService = createRecallService(pi, async (...args) => { diagnosticInline++; return inlineImpl(...args); });
    expect(await request(diagnosticService, diagnostic)).toMatchObject({ kind: "error", code: "job_manager_unavailable" });
    expect(diagnosticInline).toBe(0);

    const plan = await parent("owner-plan", { recallFallback: "diagnostic" });
    plan.controls.planMode = true;
    const planService = createRecallService(pi, inlineImpl);
    expect(await request(planService, plan)).toMatchObject({ kind: "error", code: "plan_mode" });

    const missingTask = await parent("owner-task", { recallFallback: "diagnostic" });
    missingTask.controls.task = false;
    const missingService = createRecallService(pi, inlineImpl);
    expect(await request(missingService, missingTask)).toMatchObject({ kind: "error", code: "native_task_unavailable" });
  });
});

describe("inline engines", () => {
  test("programmatic, judge and subagent-mode children stay inline", async () => {
    const programmatic = await parent("owner-prog", { recallMode: "programmatic" });
    const service = createRecallService(pi, inlineImpl);
    expect(await request(service, programmatic)).toMatchObject({ kind: "inline", engine: "programmatic" });

    const judge = await parent("owner-judge", { recallMode: "judge" });
    expect(await request(service, judge)).toMatchObject({ kind: "inline", engine: "judge" });

    const child = await parent("owner-child");
    const childRuntime = new HindsightPluginRuntime({
      config: child.runtime.config,
      cwd: child.ctx.cwd,
      paths: { global: "", project: "" },
      loaded: [],
      mainSessionId: child.id,
      sessionFile: child.file,
      agentId: "ordinary",
      agentKind: "sub",
      readOnly: true,
    });
    AgentRegistry.global().register({ id: "ordinary", displayName: "ordinary", kind: "sub", parentId: child.agentId, session: child.api, sessionFile: child.file, status: "idle" });
    const childCtx = { ...child.ctx, agent: { kind: "sub", id: "ordinary", name: "labor", depth: 1, parentId: child.agentId } } as unknown as ExtensionContext;
    bindRuntime(childCtx, childRuntime);
    expect(await service.request(childCtx, childRuntime, { trigger: "explicit", query: "x", banks: childRuntime.config.banks, anchorId: null })).toMatchObject({ kind: "inline", engine: "programmatic" });
    expect(calls).toHaveLength(0);
  });
});
