/**
 * 单工具边界：provider schema、同步审批、适配层派发、召回委派、legacy 惰性装载与 opt-in 提醒。
 *
 * 全部离线：假客户端只按真实响应形状返回；判定端口是一条「被调用就抛错」的哨兵，
 * 用来证明默认 direct 路径既不解析 judge 也不调用解构器。真正的模块加载边界由文末
 * 的隔离进程陷阱检查（加载真实扩展工厂 + 全部默认路径）。
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CustomMessagePayload, ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { TOOL_ACTIONS, TOOL_PARAMETERS } from "../ssot/spec.ts";
import type { HindsightHttpClient } from "../src/core/client.ts";
import { parseConfig } from "../src/core/config.ts";
import type { DecomposerPort } from "../src/core/decomposer.ts";
import type { DirectToolPlan } from "../src/core/direct.ts";
import type { JudgePort } from "../src/core/judge.ts";
import { executeToolInput, type ToolOutcome } from "../src/core/ops.ts";
import type { NameLookupPort } from "../src/core/slots.ts";
import type { ActionOutcome, HindsightConfig, HindsightToolInput } from "../src/core/types.ts";
import type { RecallDispatch, RecallRequest, RecallService } from "../src/plugin/recall-service.ts";
import { defaultConfigPaths, HindsightPluginRuntime, setRuntime, stopRuntime } from "../src/plugin/runtime.ts";
import { registerHindsightTool, registerRetainNudge } from "../src/plugin/tool.ts";

// ─────────────────────────────────────────────────────────────
// 夹具
// ─────────────────────────────────────────────────────────────

const BANK = {
  id: "vault",
  bankId: "role-vault",
  access: "read-write",
  description: "活跃项目记忆库",
  retain: { mode: "manual", scopes: "per_tag" },
};

const ROOT = join(import.meta.dir, "..");
const probeDirs: string[] = [];

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "hs-tool-modes-"));
});

afterEach(() => {
  stopRuntime();
});

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
  for (const dir of probeDirs) await rm(dir, { recursive: true, force: true });
});

function configOf(overrides: Record<string, unknown> = {}, banks: readonly unknown[] = [BANK]): HindsightConfig {
  const parsed = parseConfig({ baseUrl: "http://127.0.0.1:18888", banks, ...overrides }, { role: "main" });
  if (!parsed.ok) throw new Error(`测试配置应当合法：${JSON.stringify(parsed.problems)}`);
  return parsed.config;
}

function runtimeOf(config: HindsightConfig, cwd = tempDir): HindsightPluginRuntime {
  return new HindsightPluginRuntime({
    config,
    cwd,
    paths: defaultConfigPaths(cwd),
    loaded: [],
    mainSessionId: "sess-main",
  });
}

function ctxOf(kind: "main" | "sub" = "main", sessionId = "sess-main"): ExtensionContext {
  return {
    cwd: tempDir,
    hasUI: false,
    agent: { kind, name: kind === "main" ? "main" : "sub", id: `agent-${kind}`, depth: kind === "main" ? 0 : 1 },
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionFile: () => undefined,
      getHeader: () => null,
      getLeafId: () => "leaf-1",
      getEntry: () => ({}),
      getBranch: () => [],
    },
    modelRegistry: {},
    model: undefined,
  } as unknown as ExtensionContext;
}

interface ToolResult {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly details: { readonly outcome: ToolOutcome | null };
}

interface CapturedTool {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly strict: boolean;
  readonly loadMode: string;
  readonly parameters: {
    safeParse(value: unknown): { success: boolean; data?: unknown; error?: { message: string } };
    toJsonSchema(): Record<string, unknown>;
  };
  approval(raw: unknown): "read" | "exec";
  execute(
    id: string,
    raw: unknown,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: ExtensionContext,
  ): Promise<ToolResult>;
}

interface MockPi {
  readonly tools: CapturedTool[];
  readonly handlers: Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>;
  readonly messages: CustomMessagePayload[];
  readonly logger: { info(): void; warn(): void };
  registerTool(tool: CapturedTool): void;
  registerMessageRenderer(): void;
  registerCommand(): void;
  on(name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown): void;
  sendMessage(message: CustomMessagePayload): void;
}

function mockPi(): MockPi {
  const tools: CapturedTool[] = [];
  const handlers = new Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>();
  const messages: CustomMessagePayload[] = [];
  return {
    tools,
    handlers,
    messages,
    logger: { info() {}, warn() {} },
    registerTool(tool) {
      tools.push(tool);
    },
    registerMessageRenderer() {},
    registerCommand() {},
    on(name, handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    sendMessage(message) {
      messages.push(message);
    },
  };
}

function registered(recall?: RecallService): { pi: MockPi; tool: CapturedTool } {
  const pi = mockPi();
  registerHindsightTool(pi as unknown as ExtensionAPI, recall);
  const tool = pi.tools.at(-1);
  if (tool === undefined) throw new Error("hindsight tool was not registered");
  return { pi, tool };
}

function serviceOf(
  dispatch: RecallDispatch | ((request: RecallRequest) => RecallDispatch),
): { service: RecallService; requests: RecallRequest[] } {
  const requests: RecallRequest[] = [];
  return {
    requests,
    service: {
      async request(_ctx, _runtime, request) {
        requests.push(request);
        return typeof dispatch === "function" ? dispatch(request) : dispatch;
      },
      retire() {},
    },
  };
}

function outcomeOf(result: ToolResult): ToolOutcome {
  const outcome = result.details.outcome;
  if (outcome === null) throw new Error("tool returned no outcome");
  return outcome;
}

// ─────────────────────────────────────────────────────────────
// 假客户端（direct 动作不触网）
// ─────────────────────────────────────────────────────────────

function fakeClient(): HindsightHttpClient {
  const surface: Record<string, unknown> = {
    recall: async () => ({
      results: [{ id: "fact-1", text: "索引迁移分两次：先加列，再回填。", type: "world", chunk_id: "chunk-1" }],
    }),
    reflect: async () => ({ text: "综合结论。", based_on: { memories: [{ id: "fact-1" }] } }),
    retain: async () => ({ success: true, bank_id: "role-vault", items_count: 1, async: true, operation_id: "op-1" }),
    getKnowledgeBaseTree: async () => ({ roots: [{ id: "kp-old", name: "旧页", kind: "page", children: [] }] }),
    searchKnowledgeBase: async () => ({ results: [{ id: "kp-embed", name: "embedding 选型", score: 0.9 }] }),
    getKnowledgePage: async () => ({ id: "kp-embed", name: "embedding 选型", markdown: "…" }),
    createKnowledgePage: async () => ({ page_id: "kp-new", operation_id: "op-page" }),
    updateKnowledgeNode: async () => ({ id: "kp-old", kind: "page", name: "新页" }),
    deleteKnowledgeNode: async () => undefined,
    createKnowledgeFolder: async () => ({ id: "folder-1", kind: "folder", name: "folder" }),
    listMentalModels: async () => ({ items: [], total: 0, limit: 20, offset: 0 }),
    getMentalModel: async () => ({ id: "mm-1", bank_id: "role-vault", name: "工程准则", content: "…" }),
    createMentalModel: async () => ({ mental_model_id: "mm-new", operation_id: "op-mm" }),
    refreshMentalModel: async () => undefined,
    deleteMentalModel: async () => undefined,
    listOperations: async () => ({ bank_id: "role-vault", total: 0, limit: 20, offset: 0, operations: [] }),
    getOperation: async () => ({ operation_id: "op-1", status: "processing", operation_type: "retain" }),
    cancelOperation: async () => ({ success: true, message: "cancelled" }),
    operationDocumentIds: async () => [],
    deleteDocument: async () => undefined,
  };
  return surface as unknown as HindsightHttpClient;
}

const NAME_LOOKUP: NameLookupPort = {
  async resolveKnowledgePageId(_bank, name) {
    return name === "旧页" ? "kp-old" : null;
  },
  async resolveMentalModelId(_bank, name) {
    return name === "工程准则" ? "mm-principles" : null;
  },
};

function inlineOutcome(plan: DirectToolPlan): ActionOutcome {
  return {
    status: "ok",
    action: plan.action,
    bank: plan.bank?.id ?? "",
    paths: [],
    receipt: null,
    content: `dispatch:${plan.action}`,
  };
}

// ─────────────────────────────────────────────────────────────
// provider schema
// ─────────────────────────────────────────────────────────────

describe("provider schema", () => {
  test("注册一个 essential 的 hindsight 工具，13 个字段与 SSOT 完全一致", () => {
    const { tool } = registered();
    expect(tool.name).toBe("hindsight");
    expect(tool.loadMode).toBe("essential");
    expect(tool.strict).toBe(true);
    expect(typeof tool.approval).toBe("function");

    // toJsonSchema 是 provider schema 的唯一可读投影；测试只读 properties 键集。
    const schema = tool.parameters.toJsonSchema() as { properties?: Record<string, unknown> };
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([...Object.keys(TOOL_PARAMETERS)].sort());
    expect(Object.keys(TOOL_PARAMETERS)).toHaveLength(13);
  });

  test("显式动作、legacy 形态与严格键校验", () => {
    const { tool } = registered();
    const valid = [
      { action: "recall", query: "为什么索引迁移需要两遍" },
      { action: "meta.status" },
      { action: "meta.help" },
      { action: "nothing" },
      { action: "retain", target: "vault", file: "papers/a.pdf" },
      { action: "knowledge_base.page_update", target: "vault", lookupName: "旧页", name: "新页", parentId: null, tags: [], refresh: true },
      { intent: "检索 SDANet 的消融实验" },
      { intent: "记录结论", content: "正文", target: "vault" },
    ];
    for (const input of valid) expect(tool.parameters.safeParse(input).success).toBe(true);

    const invalid = [
      {},
      { action: "nope" },
      { action: "recall", query: "q", bogus: 1 },
      { intent: "x", bogus: 1 },
      { action: "recall", query: "" },
      { action: "recall", query: "q", parentId: 1 },
      { action: "recall", query: "q", tags: "nope" },
    ];
    for (const input of invalid) expect(tool.parameters.safeParse(input).success).toBe(false);
  });

  test("执行层拒绝动作不适用的字段，未知 action 不回落 intent", async () => {
    const runtime = runtimeOf(configOf());
    setRuntime(runtime);
    const { tool } = registered();
    const ctx = ctxOf();

    const legacyWithActionField = await tool.execute("c1", { intent: "检索", query: "q" }, undefined, undefined, ctx);
    expect(legacyWithActionField.content[0]?.text).toContain("Invalid arguments");

    const unknownAction = await tool.execute("c2", { action: "nope", intent: "检索" }, undefined, undefined, ctx);
    expect(unknownAction.content[0]?.text).toContain("Invalid arguments");
  });
});

// ─────────────────────────────────────────────────────────────
// 审批：同步、按调用方策略快照分类
// ─────────────────────────────────────────────────────────────

describe("审批层级", () => {
  function tierFor(config: HindsightConfig, raw: unknown): "read" | "exec" {
    setRuntime(runtimeOf(config));
    const { tool } = registered();
    return tool.approval(raw);
  }

  test("确定性读与 plugin 级动作走 read", () => {
    const config = configOf({ recallMode: "programmatic" });
    expect(tierFor(config, { action: "meta.status" })).toBe("read");
    expect(tierFor(config, { action: "meta.help" })).toBe("read");
    expect(tierFor(config, { action: "read", target: "hindsight://plugin/config" })).toBe("read");
    expect(tierFor(config, { action: "reflect", target: "vault", query: "综合" })).toBe("read");
    expect(tierFor(config, { action: "knowledge_base.tree", target: "vault" })).toBe("read");
    expect(tierFor(config, { action: "mental_model.list", target: "vault" })).toBe("read");
    expect(tierFor(config, { action: "operation.list", target: "vault" })).toBe("read");
    expect(tierFor(config, { action: "nothing" })).toBe("read");
  });

  test("召回按 recallMode 分类：subagent 外派任务所以 exec，内联引擎 read", () => {
    const input = { action: "recall", query: "为什么索引迁移需要两遍", target: "vault" };
    expect(tierFor(configOf({ recallMode: "subagent" }), input)).toBe("exec");
    expect(tierFor(configOf({ recallMode: "programmatic" }), input)).toBe("read");
    expect(tierFor(configOf({ recallMode: "judge" }), input)).toBe("read");
    expect(tierFor(configOf({ recallMode: "off" }), input)).toBe("read");
  });

  test("所有写动作、legacy 意图、未知输入都要求 exec", () => {
    const config = configOf({ recallMode: "programmatic" });
    const writes = [
      { action: "retain", target: "vault", content: "结论" },
      { action: "document.delete", target: "vault", id: "doc-1" },
      { action: "knowledge_base.page_delete", target: "vault", id: "kp-1" },
      { action: "knowledge_base.page_create", target: "vault", name: "新页", sourceQuery: "源" },
      { action: "knowledge_base.folder_create", target: "vault", name: "folder" },
      { action: "knowledge_base.page_update", target: "vault", lookupName: "旧页", name: "新页" },
      { action: "mental_model.create", target: "vault", name: "模型", sourceQuery: "源" },
      { action: "mental_model.refresh", target: "vault", id: "mm-1" },
      { action: "mental_model.delete", target: "vault", id: "mm-1" },
      { action: "operation.cancel", target: "vault", id: "op-1" },
      { intent: "把这篇文章写入 vault" },
      { action: "nope" },
      {},
    ];
    for (const input of writes) expect(tierFor(config, input)).toBe("exec");
  });

  test("冲突门牌与 hybrid 的复合意图保守升级为 exec", () => {
    const conflict = {
      action: "knowledge_base.get",
      target: "hindsight://vault/knowledge-base/pages/kp-1",
      id: "kp-2",
    };
    expect(tierFor(configOf(), conflict)).toBe("exec");
    expect(tierFor(configOf({ routingMode: "hybrid" }), { intent: "删除文档 doc-1 然后新建知识页" })).toBe("exec");
  });

  test("没有调用方快照时按动作 effect 保守分类", () => {
    stopRuntime();
    const { tool } = registered();
    expect(tool.approval({ action: "meta.status" })).toBe("read");
    expect(tool.approval({ action: "reflect", target: "vault", query: "综合" })).toBe("read");
    expect(tool.approval({ action: "recall", query: "问题", target: "vault" })).toBe("exec");
    expect(tool.approval({ action: "retain", target: "vault", content: "结论" })).toBe("exec");
    expect(tool.approval({ intent: "检索" })).toBe("exec");
    expect(tool.approval({})).toBe("exec");
  });
});

// ─────────────────────────────────────────────────────────────
// 默认 direct 路径禁止 judge / 解构器
// ─────────────────────────────────────────────────────────────

describe("direct 路径不触碰 judge/解构器", () => {
  // wire 形状跨动作不同；这个表只用于逐条执行，动作本身由 planner 校验。
  const actions = [
    { action: "recall", query: "为什么索引迁移需要两遍", target: "vault" },
    { action: "reflect", query: "综合结论", target: "vault" },
    { action: "knowledge_base.search", query: "embedding", target: "vault" },
    { action: "retain", target: "vault", content: "部署门禁是 bun run verify。" },
    { action: "document.delete", target: "vault", id: "doc-1" },
    { action: "knowledge_base.tree", target: "vault" },
    { action: "mental_model.list", target: "vault" },
    { action: "operation.list", target: "vault" },
    { action: "knowledge_base.get", target: "vault", lookupName: "旧页" },
    { action: "knowledge_base.page_delete", target: "vault", id: "kp-1" },
    { action: "knowledge_base.page_create", target: "vault", name: "新页", sourceQuery: "回滚条件" },
    { action: "knowledge_base.folder_create", target: "vault", name: "folder" },
    { action: "knowledge_base.page_update", target: "vault", lookupName: "旧页", name: "新页" },
    { action: "mental_model.get", target: "vault", id: "mm-1" },
    { action: "mental_model.refresh", target: "vault", id: "mm-1" },
    { action: "mental_model.delete", target: "vault", id: "mm-1" },
    { action: "mental_model.create", target: "vault", name: "模型", sourceQuery: "源" },
    { action: "operation.get", target: "vault", id: "op-1" },
    { action: "operation.cancel", target: "vault", id: "op-1" },
    { action: "read", target: "hindsight://vault" },
    { action: "meta.status" },
    { action: "meta.config" },
    { action: "meta.banks" },
    { action: "meta.queue" },
    { action: "meta.help" },
    { action: "nothing" },
  ] as unknown as readonly HindsightToolInput[];

  test("每个 direct 动作在会抛错的 judge/解构器下仍然执行", async () => {
    let judgeCalls = 0;
    let decomposeCalls = 0;
    const judge: JudgePort = async () => {
      judgeCalls += 1;
      throw new Error("judge must not run on direct paths");
    };
    const decompose: DecomposerPort = async () => {
      decomposeCalls += 1;
      throw new Error("decomposer must not run on direct paths");
    };
    const config = configOf();
    const client = fakeClient();
    const recall = async (): Promise<ActionOutcome> => ({
      status: "ok",
      action: "recall",
      bank: "vault",
      paths: [],
      receipt: { kind: "recall", bank: "vault", matchCount: 0, facts: [], chunkPaths: [] },
      content: null,
    });

    for (const input of actions) {
      const outcome = await executeToolInput(input, config, client, judge, { role: "main", isReadonly: false }, {
        decompose,
        nameLookup: NAME_LOOKUP,
        dispatch: async (plan) => inlineOutcome(plan),
        onRecall: recall,
      });
      expect(["ok", "hint"]).toContain(outcome.status);
    }
    expect(judgeCalls).toBe(0);
    expect(decomposeCalls).toBe(0);
  });

  test("适配层派发：read 与 meta.* 全部走资源视图，不发 HTTP", async () => {
    const runtime = runtimeOf(configOf());
    setRuntime(runtime);
    const { tool } = registered();
    const ctx = ctxOf();

    for (const input of [
      { action: "meta.status" },
      { action: "meta.config" },
      { action: "meta.banks" },
      { action: "meta.queue" },
      { action: "meta.help" },
      { action: "read", target: "hindsight://plugin/config" },
      { action: "read", target: "hindsight://vault" },
    ]) {
      const outcome = outcomeOf(await tool.execute("call", input, undefined, undefined, ctx));
      expect(outcome.status).toBe("ok");
      if (outcome.status !== "ok") continue;
      const expected = "action" in input ? input.action : "";
      expect(String(outcome.actions[0]?.action)).toBe(String(expected));
      expect(outcome.actions[0]?.content ?? "").not.toHaveLength(0);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// 召回委派
// ─────────────────────────────────────────────────────────────

describe("onRecall：RecallDispatch 映射", () => {
  function recallTool(dispatch: RecallDispatch): {
    tool: CapturedTool;
    ctx: ExtensionContext;
    requests: RecallRequest[];
  } {
    setRuntime(runtimeOf(configOf({ recallMode: "programmatic" })));
    const { service, requests } = serviceOf(dispatch);
    const { tool } = registered(service);
    return { tool, ctx: ctxOf(), requests };
  }

  for (const disposition of ["started"] as const) {
    test(`agent/${disposition}: 回执保留真实 agent 与 job 门牌`, async () => {
      const { tool, ctx, requests } = recallTool({
        kind: "agent",
        disposition,
        requestId: "req-1",
        agentId: "child-1",
        jobId: "job-9",
      });
      const outcome = outcomeOf(
        await tool.execute("call", { action: "recall", query: "为什么", target: "vault" }, undefined, undefined, ctx),
      );
      expect(outcome.status).toBe("ok");
      if (outcome.status !== "ok") return;
      const action = outcome.actions[0]!;
      expect(action.action).toBe("recall");
      expect(action.bank).toBe("vault");
      expect(action.receipt?.kind).toBe("delegated_recall");
      if (action.receipt?.kind !== "delegated_recall") return;
      expect(action.receipt.agentId).toBe("child-1");
      expect(action.receipt.jobId).toBe("job-9");
      expect(action.receipt.disposition).toBe(disposition);
      expect(action.content).toContain("agent://child-1");
      expect(action.content).toContain("proc://job-9");
      expect(requests[0]?.trigger).toBe("explicit");
      expect(requests[0]?.query).toBe("为什么");
      expect(requests[0]?.banks.map((bank) => bank.id)).toEqual(["vault"]);
      expect(requests[0]?.anchorId).toBe("leaf-1");
    });
  }

  test("agentId 与 jobId 各自独立，绝不互相顶替", async () => {
    const { tool, ctx } = recallTool({
      kind: "agent",
      disposition: "started",
      requestId: "req-2",
      agentId: "child-2",
    });
    const outcome = outcomeOf(
      await tool.execute("call", { action: "recall", query: "问题", target: "vault" }, undefined, undefined, ctx),
    );
    if (outcome.status !== "ok") throw new Error(outcome.hint.diagnosis);
    const receipt = outcome.actions[0]?.receipt;
    expect(receipt?.kind).toBe("delegated_recall");
    if (receipt?.kind !== "delegated_recall") return;
    expect(receipt.agentId).toBe("child-2");
    expect(receipt.jobId).toBeUndefined();
  });

  test("inline: 真实 recall 回执携带事实与门牌", async () => {
    const message: CustomMessagePayload = {
      customType: "hindsight.recall",
      content: "FENCED FACTS",
      display: true,
      attribution: "agent",
      details: {
        fence: "hindsight-recall",
        query: "为什么",
        banks: ["vault"],
        facts: [
          {
            bank: "vault",
            id: "fact-1",
            text: "先加列，再回填。",
            type: "world",
            path: "hindsight://vault/facts/fact-1",
            chunkPath: "hindsight://vault/chunks/chunk-1",
            antiPattern: false,
          },
        ],
      },
    };
    const { tool, ctx } = recallTool({
      kind: "inline",
      engine: "programmatic",
      message,
      reached: ["vault"],
      failed: [],
    });
    const outcome = outcomeOf(
      await tool.execute("call", { action: "recall", query: "为什么", target: "vault" }, undefined, undefined, ctx),
    );
    if (outcome.status !== "ok") throw new Error(outcome.hint.diagnosis);
    const action = outcome.actions[0]!;
    expect(action.receipt?.kind).toBe("recall");
    if (action.receipt?.kind !== "recall") return;
    expect(action.receipt.matchCount).toBe(1);
    expect(action.receipt.engine).toBe("programmatic");
    expect(action.receipt.reached).toEqual(["vault"]);
    expect(action.paths).toEqual(["hindsight://vault/facts/fact-1", "hindsight://vault/chunks/chunk-1"]);
    expect(action.content).toBe("FENCED FACTS");
  });

  test("inline 无结果时仍是干净的空回执", async () => {
    const { tool, ctx } = recallTool({ kind: "inline", engine: "programmatic", reached: ["vault"], failed: [] });
    const outcome = outcomeOf(
      await tool.execute("call", { action: "recall", query: "没有结果", target: "vault" }, undefined, undefined, ctx),
    );
    if (outcome.status !== "ok") throw new Error(outcome.hint.diagnosis);
    const receipt = outcome.actions[0]?.receipt;
    expect(receipt?.kind).toBe("recall");
    if (receipt?.kind !== "recall") return;
    expect(receipt.matchCount).toBe(0);
    expect(outcome.actions[0]?.paths).toEqual([]);
  });

  test("recallMode=off 在协调器之前就拒绝，service 不被调用", async () => {
    setRuntime(runtimeOf(configOf({ recallMode: "off" })));
    const { service, requests } = serviceOf({ kind: "skipped", code: "recall_disabled", reason: "不调用" });
    const { tool } = registered(service);
    const outcome = outcomeOf(
      await tool.execute("call", { action: "recall", query: "问题", target: "vault" }, undefined, undefined, ctxOf()),
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("recall_disabled");
    expect(requests).toHaveLength(0);
  });

  test("skipped/error 都给出带修复指引的诊断回执", async () => {
    const cases: Array<{ dispatch: RecallDispatch; kind: string; code: string; contains: string }> = [
      {
        dispatch: { kind: "skipped", code: "recall_disabled", reason: "配置已关闭召回" },
        kind: "recall_disabled",
        code: "recall_disabled",
        contains: "reflect",
      },

      {
        dispatch: { kind: "error", code: "launch_failed", reason: "任务启动失败" },
        kind: "recall_unavailable",
        code: "launch_failed",
        contains: "hindsight://plugin/status.json",
      },
    ];

    for (const item of cases) {
      const { tool, ctx } = recallTool(item.dispatch);
      const outcome = outcomeOf(
        await tool.execute("call", { action: "recall", query: "问题", target: "vault" }, undefined, undefined, ctx),
      );
      if (outcome.status !== "ok") throw new Error(outcome.hint.diagnosis);
      const action = outcome.actions[0]!;
      expect(String(action.receipt?.kind)).toBe(item.kind);
      if (action.receipt === null || !("code" in action.receipt)) continue;
      expect(action.receipt.code).toBe(item.code);
      expect(action.content).toContain(item.contains);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// legacy 惰性装载
// ─────────────────────────────────────────────────────────────

describe("legacy 只在需要时装载", () => {
  test("hybrid 的复合意图落到 legacy，host 不可用时返回结构化提示而不是崩溃", async () => {
    setRuntime(runtimeOf(configOf({ routingMode: "hybrid" })));
    const { tool } = registered();
    const outcome = outcomeOf(
      await tool.execute("call", { intent: "删除文档 doc-1 然后新建知识页" }, undefined, undefined, ctxOf()),
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") {
      expect(outcome.hint.scenario).toBe("unresolved_intent");
      expect(outcome.hint.diagnosis.toLowerCase()).toContain("legacy");
    }
  });

  test("judge 模式下的显式动作仍然直连，不走 legacy", async () => {
    const runtime = runtimeOf(configOf({ routingMode: "judge" }));
    setRuntime(runtime);
    const { tool } = registered();
    const outcome = outcomeOf(await tool.execute("call", { action: "meta.status" }, undefined, undefined, ctxOf()));
    expect(outcome.status).toBe("ok");
  });
});

// ─────────────────────────────────────────────────────────────
// retainNudge：默认静默，opt-in 每会话一次
// ─────────────────────────────────────────────────────────────

describe("retainNudge", () => {
  function fire(pi: MockPi, name: string, event: unknown, ctx: ExtensionContext): void {
    for (const handler of pi.handlers.get(name) ?? []) handler(event, ctx);
  }

  test("默认 retainNudge=false：context_notes 后完全静默", () => {
    const runtime = runtimeOf(configOf());
    setRuntime(runtime);
    const pi = mockPi();
    registerRetainNudge(pi as unknown as ExtensionAPI);
    fire(pi, "tool_execution_end", { toolName: "context_notes", toolCallId: "c1" }, ctxOf());
    expect(pi.messages).toHaveLength(0);
  });

  test("retainNudge=true：只提醒一次，压缩后重新给一次机会", () => {
    const runtime = runtimeOf(configOf({ retainNudge: true }));
    setRuntime(runtime);
    const pi = mockPi();
    registerRetainNudge(pi as unknown as ExtensionAPI);
    const ctx = ctxOf();

    fire(pi, "tool_execution_end", { toolName: "context_notes", toolCallId: "c1" }, ctx);
    expect(pi.messages).toHaveLength(1);
    expect(JSON.stringify(pi.messages[0])).toContain(runtime.promptPack.guidance.retainNudgeText);

    fire(pi, "tool_execution_end", { toolName: "context_notes", toolCallId: "c2" }, ctx);
    expect(pi.messages).toHaveLength(1);

    fire(pi, "session_compact", {}, ctx);
    fire(pi, "tool_execution_end", { toolName: "context_notes", toolCallId: "c3" }, ctx);
    expect(pi.messages).toHaveLength(2);
  });

  test("子代理与非 context_notes 工具都不提醒", () => {
    setRuntime(runtimeOf(configOf({ retainNudge: true })));
    const pi = mockPi();
    registerRetainNudge(pi as unknown as ExtensionAPI);
    fire(pi, "tool_execution_end", { toolName: "context_notes", toolCallId: "c1" }, ctxOf("sub"));
    fire(pi, "tool_execution_end", { toolName: "read", toolCallId: "c2" }, ctxOf());
    expect(pi.messages).toHaveLength(0);
  });

  test("没有可写 bank 时不催记", () => {
    const readOnly = [
      { id: "archive", bankId: "omp-archive", access: "read", retain: { mode: "off", scopes: "per_tag" } },
    ];
    setRuntime(runtimeOf(configOf({ retainNudge: true }, readOnly)));
    const pi = mockPi();
    registerRetainNudge(pi as unknown as ExtensionAPI);
    fire(pi, "tool_execution_end", { toolName: "context_notes", toolCallId: "c1" }, ctxOf());
    expect(pi.messages).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────
// 隔离进程陷阱：真实扩展工厂 + 默认路径不加载 legacy judge
// ─────────────────────────────────────────────────────────────

const TRAP = String.raw`
import { mock } from "bun:test";
import { appendFileSync } from "node:fs";
import * as fs from "node:fs";
import * as ai from "@oh-my-pi/pi-ai";
import * as judgment from "@oh-my-pi/pi-coding-agent/judgment";

const logPath = process.env.HS_TRAP_LOG;
function record(what) {
  if (logPath) appendFileSync(logPath, what + "\n");
}
function forbid(what) {
  record(what);
  throw new Error("forbidden: " + what);
}

const realRead = fs.readFileSync;
mock.module("node:fs", () => ({
  ...fs,
  default: fs,
  readFileSync: (path, options) => {
    const text = String(path);
    if (/[\\/]packs[\\/].*[\\/]judge[\\/]/.test(text)) forbid("judge-pack:" + text);
    return realRead(path, options);
  },
}));
mock.module(Bun.resolveSync("@oh-my-pi/pi-ai", process.cwd()), () => ({
  ...ai,
  completeSimple: () => forbid("completeSimple"),
}));
mock.module(Bun.resolveSync("@oh-my-pi/pi-coding-agent/judgment", process.cwd()), () => ({
  ...judgment,
  resolveJudge: () => forbid("resolveJudge"),
}));

if (process.env.HS_TRAP_LEGACY === "1") {
  mock.module(process.env.HS_LEGACY_PATH, () => {
    record("legacy-module");
    throw new Error("forbidden: legacy-module");
  });
}
`;

const DEFAULT_CHILD = String.raw`
import { expect, test } from "bun:test";

const root = process.env.HS_ROOT;

function mockPi() {
  const tools = [];
  const handlers = new Map();
  const messages = [];
  return {
    tools,
    handlers,
    messages,
    logger: { info() {}, warn() {} },
    registerTool(tool) { tools.push(tool); },
    registerMessageRenderer() {},
    registerCommand() {},
    on(name, handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    sendMessage(message) { messages.push(message); },
  };
}

function ctxFor() {
  return {
    cwd: root,
    hasUI: false,
    agent: { kind: "main", name: "main", id: "agent-main", depth: 0 },
    sessionManager: {
      getSessionId: () => "sess-main",
      getSessionFile: () => undefined,
      getHeader: () => null,
      getLeafId: () => "leaf-1",
      getEntry: () => ({}),
      getBranch: () => [],
    },
    modelRegistry: {},
    model: undefined,
  };
}

test("real extension factory + every default path stays off the legacy lane", async () => {
  const { default: factory } = await import(root + "/src/index.ts");
  const spec = await import(root + "/ssot/spec.ts");
  const configMod = await import(root + "/src/core/config.ts");
  const runtimeMod = await import(root + "/src/plugin/runtime.ts");

  const pi = mockPi();
  factory(pi);
  const tool = pi.tools.find((candidate) => candidate.name === "hindsight");
  expect(tool).toBeDefined();

  for (const action of Object.keys(spec.TOOL_ACTIONS)) {
    expect(["read", "exec"]).toContain(tool.approval({ action }));
  }

  for (const routingMode of ["direct", "hybrid", "judge"]) {
    const parsed = configMod.parseConfig({
      baseUrl: "http://127.0.0.1:18888",
      routingMode,
      recallMode: "programmatic",
      banks: [{ id: "vault", bankId: "role-vault", access: "read-write", retain: { scopes: "per_tag" } }],
    }, { role: "main" });
    expect(parsed.ok).toBe(true);
    const runtime = new runtimeMod.HindsightPluginRuntime({
      config: parsed.config,
      cwd: root,
      paths: runtimeMod.defaultConfigPaths(root),
      loaded: [],
      mainSessionId: "sess-main",
    });
    runtimeMod.setRuntime(runtime);
    const ctx = ctxFor();
    for (const input of [
      { action: "meta.status" },
      { action: "meta.help" },
      { action: "nothing" },
      { action: "read", target: "hindsight://plugin/config" },
    ]) {
      const result = await tool.execute("call", input, undefined, undefined, ctx);
      expect(result.details.outcome).not.toBeNull();
    }
  }
});
`;

const POSITIVE_CHILD = String.raw`
import { expect, test } from "bun:test";

const root = process.env.HS_ROOT;

test("explicit legacy load is detected by the trap", async () => {
  const toolMod = await import(root + "/src/plugin/tool.ts");
  const port = toolMod.createJudgePort({
    cwd: root,
    modelRegistry: {},
    model: undefined,
    sessionManager: { getSessionId: () => "sess-main" },
  });
  await expect(port({}, {})).rejects.toThrow("forbidden");
});
`;

function runChildFiles(
  dir: string,
  trapPath: string,
  childPath: string,
  logPath: string,
  source: string,
  legacy: boolean,
): { status: number | null; log: string; output: string } {
  // 路径必须在项目内：mock.module 的裸包名按项目 node_modules 解析。
  const result = spawnSync(
    process.execPath,
    ["test", "--preload", trapPath, childPath],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        HS_ROOT: ROOT,
        HS_TRAP_LOG: logPath,
        HS_TRAP_LEGACY: legacy ? "1" : "0",
        HS_LEGACY_PATH: join(ROOT, "src", "plugin", "legacy-judge.ts"),
      },
      encoding: "utf8",
      timeout: 120_000,
    },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { status: result.status, log: readLogIfPresent(logPath), output };
}

function readLogIfPresent(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

async function prepareChild(name: string, source: string): Promise<{ dir: string; trapPath: string; childPath: string; logPath: string }> {
  // 陷阱必须落在项目内：mock.module 的裸包名按陷阱文件所在目录解析。
  const dir = await mkdtemp(join(ROOT, ".hs-trap-"));
  probeDirs.push(dir);
  const trapPath = join(dir, "trap.ts");
  const childPath = join(dir, "child.test.ts");
  await writeFile(trapPath, TRAP, "utf8");
  await writeFile(childPath, source, "utf8");
  return { dir, trapPath, childPath, logPath: join(dir, `${name}.log`) };
}

describe("隔离进程：默认路径零 legacy 加载", () => {
  test("真实扩展工厂与全部默认路径：不读 judge markdown、不解析 judge、不加载 legacy 模块", async () => {
    const { dir, trapPath, childPath, logPath } = await prepareChild("default", DEFAULT_CHILD);
    const run = runChildFiles(dir, trapPath, childPath, logPath, DEFAULT_CHILD, true);
    expect(run.output).toContain("1 pass");
    expect(run.status).toBe(0);
    expect(run.log.trim()).toBe("");
  }, 120_000);

  test("positive control：显式 legacy 装载会被陷阱捕获", async () => {
    const { dir, trapPath, childPath, logPath } = await prepareChild("positive-module", POSITIVE_CHILD);
    const run = runChildFiles(dir, trapPath, childPath, logPath, POSITIVE_CHILD, true);
    expect(run.status).toBe(0);
    expect(run.log).toContain("legacy-module");
  }, 120_000);

  test("positive control：显式 judge 解析会被陷阱捕获", async () => {
    const positive = String.raw`
import { expect, test } from "bun:test";
const root = process.env.HS_ROOT;
test("explicit judge resolution is detected", async () => {
  const legacy = await import(root + "/src/plugin/legacy-judge.ts");
  const port = legacy.createLegacyJudgePort({
    cwd: root,
    modelRegistry: {},
    model: undefined,
    sessionManager: { getSessionId: () => "sess-main" },
  });
  await expect(port({}, {})).rejects.toThrow("forbidden");
});
`;
    const { dir, trapPath, childPath, logPath } = await prepareChild("positive-judge", positive);
    const run = runChildFiles(dir, trapPath, childPath, logPath, positive, false);
    expect(run.status).toBe(0);
    expect(run.log).toContain("resolveJudge");
  }, 120_000);
});
