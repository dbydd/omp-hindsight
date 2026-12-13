import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool, AgentToolResult } from "@oh-my-pi/pi-agent-core";
import { Settings, type ExtensionAPI, type ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { parseConfig } from "../src/core/config.ts";
import type { HindsightConfig } from "../src/core/types.ts";
import {
  DispatchFault,
  installForkHooks,
  isRecallSubagent,
  launchRecallSubagent,
  resolveRecallModel,
  stageConversationFork,
} from "../src/plugin/recall-host.ts";

type Handler = (event: never, ctx: ExtensionContext) => unknown;

let root: string;
let cwd: string;
let sessions: string;
let sm: SessionManager;
let handlers: Map<string, Handler[]>;

function makeConfig(patch: Record<string, unknown> = {}): HindsightConfig {
  const parsed = parseConfig({
    baseUrl: "http://127.0.0.1:1",
    recallModelRole: "memory",
    banks: [
      { id: "team", bankId: "remote-team", recall: { enabled: true }, retain: { mode: "manual", scopes: "per_tag" } },
    ],
    ...patch,
  }, { role: "main" });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.config;
}

function fakePi(): ExtensionAPI {
  return {
    on(name: string, handler: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    logger: { warn() {}, error() {}, info() {}, debug() {} },
  } as unknown as ExtensionAPI;
}

async function emit(name: string, event: unknown, ctx: ExtensionContext): Promise<unknown> {
  let result: unknown;
  for (const handler of handlers.get(name) ?? []) result = (await handler(event as never, ctx)) ?? result;
  return result;
}

function fakeSession(options: {
  manager: SessionManager | { ensureOnDisk(): Promise<void>; flush(): Promise<void>; getSessionFile(): string | undefined };
  roles?: Record<string, string>;
  task?: AgentTool;
  jobs?: unknown;
  settings?: unknown;
}): AgentSession {
  const roles = options.roles ?? {};
  return {
    sessionManager: options.manager,
    settings: options.settings ?? { getModelRole: (role: string) => roles[role] },
    asyncJobManager: options.jobs ?? {},
    getPlanModeState: () => undefined,
    getToolForEvalBridge: (name: string) => name === "task" ? options.task : undefined,
    getToolByName: () => undefined,
  } as unknown as AgentSession;
}

function fakeTool(run: (id: string, input: Record<string, unknown>) => Promise<AgentToolResult<unknown>>): AgentTool {
  return {
    name: "task",
    label: "task",
    description: "task",
    parameters: {} as AgentTool["parameters"],
    execute: (id: string, input: unknown) => run(id, input as Record<string, unknown>),
  } as AgentTool;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hs-host-"));
  cwd = join(root, "project");
  sessions = join(root, "sessions");
  await Promise.all([mkdir(cwd), mkdir(sessions)]);
  sm = SessionManager.create(cwd, sessions, undefined, { sessionId: "owner-a" });
  handlers = new Map();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("recall subagent identity and model resolution", () => {
  test("isRecallSubagent matches spawned recall ids only", () => {
    const ctxOf = (id: string, name = "task") => ({ agent: { id, name } } as unknown as ExtensionContext);
    expect(isRecallSubagent(ctxOf("HindsightRecall_abc123"))).toBe(true);
    expect(isRecallSubagent(ctxOf("HindsightRecall_abc123-2"))).toBe(true);
    expect(isRecallSubagent(ctxOf("task"))).toBe(false);
    expect(isRecallSubagent(ctxOf("labor"))).toBe(false);
    expect(isRecallSubagent(ctxOf("HindsightRecallXabc"))).toBe(false);
  });

  test("memory resolves to smol then inherit; explicit roles and selectors pass through", () => {
    const session = fakeSession({ manager: sm, roles: { memory: "openai/memory-model", smol: "openai/smol-model", reviewer: "openai/reviewer-model" } });
    expect(resolveRecallModel(session, makeConfig())).toBe("openai/memory-model");
    expect(resolveRecallModel(fakeSession({ manager: sm, roles: { smol: "openai/smol-model" } }), makeConfig())).toBe("openai/smol-model");
    expect(resolveRecallModel(fakeSession({ manager: sm }), makeConfig())).toBeUndefined();
    expect(resolveRecallModel(session, makeConfig({ recallModelRole: "reviewer" }))).toBe("openai/reviewer-model");
    expect(resolveRecallModel(fakeSession({ manager: sm }), makeConfig({ recallModelRole: "unknown" }))).toBeUndefined();
    expect(resolveRecallModel(session, makeConfig({ recallModelRole: "anthropic/claude-exact" }))).toBe("anthropic/claude-exact");
    expect(resolveRecallModel(session, makeConfig({ recallModelRole: "inherit" }))).toBeUndefined();
  });
});

describe("conversation fork staging", () => {
  test("copies the transcript, strips parent runtime state, and appends the developer notice", async () => {
    sm.appendSessionInit({ systemPrompt: ["base prompt"], task: "initial task", tools: ["read"] });
    sm.appendMessage({ role: "user", content: "RETAINED_DIALOGUE", timestamp: 1 });
    sm.appendModelChange("test/model");
    sm.appendThinkingLevelChange("high");
    sm.appendServiceTierChange(null);

    const staged = await stageConversationFork(fakeSession({ manager: sm }), cwd);
    expect(staged).toBeDefined();
    if (staged === undefined) return;
    const records = (await readFile(staged.staging, "utf8")).split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as Record<string, unknown>);
    const header = records.find((record) => record.type === "session");
    expect(header?.cwd).toBe(cwd);
    expect(records.some((record) => record.type === "session_init")).toBe(false);
    expect(records.some((record) => record.type === "model_change")).toBe(false);
    expect(records.some((record) => record.type === "thinking_level_change")).toBe(false);
    expect(records.some((record) => record.type === "service_tier_change")).toBe(false);
    expect(JSON.stringify(records)).toContain("RETAINED_DIALOGUE");
    const notice = records.at(-1)!;
    expect((notice.message as Record<string, unknown>).role).toBe("developer");
    expect(String((notice.message as Record<string, unknown>).content)).toContain("Do not continue");
    await rm(staged.stagingDir, { recursive: true, force: true });
  });

  test("sessions without a persisted journal and failed forks fall back to undefined", async () => {
    const memory = fakeSession({
      manager: { ensureOnDisk: async () => undefined, flush: async () => undefined, getSessionFile: () => undefined },
    });
    expect(await stageConversationFork(memory, cwd)).toBeUndefined();

    const empty = join(root, "missing.jsonl");
    const broken = fakeSession({
      manager: { ensureOnDisk: async () => undefined, flush: async () => undefined, getSessionFile: () => empty },
    });
    expect(await stageConversationFork(broken, cwd)).toBeUndefined();
  });
});

describe("native launch", () => {
  test("moves the staged fork beside the child, overrides the model, and uses the built-in task agent", async () => {
    sm.appendMessage({ role: "user", content: "PARENT_CONTEXT", timestamp: 1 });
    const pi = fakePi();
    const pending = installForkHooks(pi);
    const parentFile = sm.getSessionFile()!;
    const artifactsDir = parentFile.slice(0, -".jsonl".length);
    const ctx = { cwd, sessionManager: sm, agent: { kind: "main", id: "MainA", name: "main", depth: 0 } } as unknown as ExtensionContext;
    let input: Record<string, unknown> = {};
    let hookResult: unknown;
    const task = fakeTool(async (id, params) => {
      input = params;
      hookResult = await emit("before_subagent_spawn", {
        type: "before_subagent_spawn",
        agent: "task",
        invocationKind: "task",
        parentToolCallId: id,
        spawnKey: `${String(params.name)}-1`,
        itemIndex: 0,
      }, ctx);
      return {
        content: [{ type: "text", text: "started" }],
        details: { async: { type: "task", jobId: "job-1" }, progress: [{ id: `${String(params.name)}-1` }] },
      };
    });
    const session = fakeSession({ manager: sm, roles: { reviewer: "openai/reviewer-model" }, task });
    const request = { trigger: "explicit" as const, query: "why two passes", banks: makeConfig().banks, anchorId: null };

    const handle = await launchRecallSubagent(pending, ctx, session, makeConfig({ recallModelRole: "reviewer" }), request, request.banks, undefined);

    expect(handle.jobId).toBe("job-1");
    expect(handle.agentId).toBe(`${String(input.name)}-1`);
    expect(hookResult).toEqual({ model: "openai/reviewer-model" });
    expect(pending.size).toBe(0);
    expect(input).toMatchObject({ agent: "task", isolated: false });
    expect(String(input.solutionSpace)).toContain("memory retrieval");
    expect(String(input.task)).toContain("agent://MainA");
    expect(String(input.task)).toContain("hindsight://team/recall");
    const target = join(artifactsDir, `${String(input.name)}-1.jsonl`);
    const targetRecords = (await readFile(target, "utf8")).split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(targetRecords.find((record) => record.type === "session")?.cwd).toBe(cwd);
    expect(JSON.stringify(targetRecords)).toContain("Do not continue");
  });

  test("effort is forwarded only when the host exposes task.enableEffort", async () => {
    sm.appendMessage({ role: "user", content: "PARENT_CONTEXT", timestamp: 1 });
    const pending = installForkHooks(fakePi());
    const ctx = { cwd, sessionManager: sm, agent: { kind: "main", id: "MainA", name: "main", depth: 0 } } as unknown as ExtensionContext;
    const inputs: Record<string, unknown>[] = [];
    const task = fakeTool(async (id, params) => {
      inputs.push(params);
      await emit("before_subagent_spawn", {
        type: "before_subagent_spawn",
        agent: "task",
        invocationKind: "task",
        parentToolCallId: id,
        spawnKey: `${String(params.name)}-1`,
        itemIndex: 0,
      }, ctx);
      return { content: [{ type: "text", text: "started" }], details: { progress: [{ id: `${String(params.name)}-1` }] } };
    });
    const request = { trigger: "explicit" as const, query: "why", banks: makeConfig().banks, anchorId: null };
    const config = makeConfig({ recallEffort: "hi" });

    await launchRecallSubagent(pending, ctx, fakeSession({ manager: sm, task, settings: Settings.isolated({ "task.enableEffort": true }) }), config, request, request.banks, undefined);
    await launchRecallSubagent(pending, ctx, fakeSession({ manager: sm, task, settings: Settings.isolated() }), config, request, request.banks, undefined);

    expect(inputs[0]?.effort).toBe("hi");
    expect(inputs[1]).not.toHaveProperty("effort");
  });

  test("failed dispatch cleans the pending entry and its staged temp dir", async () => {
    sm.appendMessage({ role: "user", content: "PARENT_CONTEXT", timestamp: 1 });
    const pi = fakePi();
    const pending = installForkHooks(pi);
    const ctx = { cwd, sessionManager: sm, agent: { kind: "main", id: "MainA", name: "main", depth: 0 } } as unknown as ExtensionContext;
    let stagedDir: string | undefined;
    const task = fakeTool(async () => {
      stagedDir = [...pending.values()][0]?.stagingDir;
      throw new Error("boom");
    });
    const session = fakeSession({ manager: sm, task });
    const request = { trigger: "explicit" as const, query: "why", banks: makeConfig().banks, anchorId: null };

    await expect(launchRecallSubagent(pending, ctx, session, makeConfig(), request, request.banks, undefined)).rejects.toBeInstanceOf(DispatchFault);
    expect(pending.size).toBe(0);
    if (stagedDir !== undefined) await expect(access(stagedDir)).rejects.toThrow();
  });

  test("missing job manager, plan mode and the native task tool are fallback-capable faults", async () => {
    const ctx = { cwd, sessionManager: sm, agent: { kind: "main", id: "MainA", name: "main", depth: 0 } } as unknown as ExtensionContext;
    const request = { trigger: "explicit" as const, query: "why", banks: makeConfig().banks, anchorId: null };
    const pending = installForkHooks(fakePi());

    const noJobs = { ...fakeSession({ manager: sm }), asyncJobManager: undefined } as unknown as AgentSession;
    await expect(launchRecallSubagent(pending, ctx, noJobs, makeConfig(), request, request.banks, undefined)).rejects.toMatchObject({ code: "job_manager_unavailable", availableFallback: true });

    const plan = { ...fakeSession({ manager: sm }), getPlanModeState: () => ({ enabled: true }) } as unknown as AgentSession;
    await expect(launchRecallSubagent(pending, ctx, plan, makeConfig(), request, request.banks, undefined)).rejects.toMatchObject({ code: "plan_mode" });

    await expect(launchRecallSubagent(pending, ctx, fakeSession({ manager: sm }), makeConfig(), request, request.banks, undefined)).rejects.toMatchObject({ code: "native_task_unavailable" });
    expect(pending.size).toBe(0);
  });
});
