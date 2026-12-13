/**
 * 直连路由测试：显式动作在三种模式下都绕开 judge/解构器；自然语言只按确定性规则
 * 直连，写操作绝不从话题相似度猜。
 *
 * 全部离线：假客户端只记录调用并按真实响应形状返回。任何一条「零副作用」断言都同时
 * 检查假客户端没有收到调用。
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_ACTIONS } from "../ssot/spec.ts";
import type { HindsightHttpClient, RetainItem } from "../src/core/client.ts";
import { parseConfig } from "../src/core/config.ts";
import type { DecomposerPort } from "../src/core/decomposer.ts";
import {
  ENGINE_ACTION_IDS,
  approvalForPlan,
  bankAllowsWrite,
  isAdapterAction,
  isWriteAction,
  planToolInput,
  type DirectToolPlan,
  type ToolPlan,
  type ToolPlanningPolicy,
} from "../src/core/direct.ts";
import type {
  ChoiceQuestion,
  ExecutionEnv,
  JudgeAnswer,
  JudgePort,
  JudgeState,
} from "../src/core/judge.ts";
import { executeToolInput, type ActionSuccess, type ToolOutcome } from "../src/core/ops.ts";
import type { NameLookupPort } from "../src/core/slots.ts";
import type {
  BankConfig,
  HindsightConfig,
  HindsightToolInput,
  RecallMode,
  RoutingMode,
  ToolActionId,
} from "../src/core/types.ts";

// ─────────────────────────────────────────────────────────────
// 配置与输入夹具
// ─────────────────────────────────────────────────────────────

const VAULT = {
  id: "vault",
  bankId: "role-vault",
  access: "read-write",
  description: "活跃项目记忆库",
  recall: { maxTokens: 900 },
  retain: { mode: "manual", scopes: "per_tag", constantTags: ["harness:omp"] },
};
const TEAM = {
  id: "team",
  bankId: "role-team",
  access: "read-write",
  description: "团队共享库",
  retain: { mode: "manual", scopes: "per_tag" },
};
const ARCHIVE = {
  id: "archive",
  bankId: "omp-archive",
  access: "read",
  retain: { mode: "off", scopes: "per_tag" },
};
const SKILLS = {
  id: "skills",
  bankId: "role-skills",
  access: "read-write",
  description: "受保护的规范库",
  retain: { mode: "manual", scopes: "per_tag", autoTarget: false, constantTags: ["harness:omp"] },
};
const FROZEN = {
  id: "frozen",
  bankId: "frozen",
  access: "read-write",
  retain: { mode: "off", scopes: "per_tag" },
};

function configOf(banks: readonly unknown[], overrides: Record<string, unknown> = {}): HindsightConfig {
  const parsed = parseConfig({ baseUrl: "http://127.0.0.1:18888", banks, ...overrides }, { role: "main" });
  if (!parsed.ok) throw new Error(`测试配置应当合法：${JSON.stringify(parsed.problems)}`);
  return parsed.config;
}

const TWO_WRITABLE = configOf([VAULT, TEAM, ARCHIVE]);
const ONE_WRITABLE = configOf([VAULT, ARCHIVE]);
const SINGLE = configOf([VAULT]);
const NO_IMPLICIT_WRITABLE = configOf([SKILLS, ARCHIVE]);
const FROZEN_ONLY = configOf([FROZEN, ARCHIVE]);
const READ_ONLY = configOf([ARCHIVE]);

const MAIN: ExecutionEnv = { role: "main", isReadonly: false };
const SUB: ExecutionEnv = { role: "sub", isReadonly: true };

function policyOf(
  config: HindsightConfig,
  overrides: Partial<Omit<ToolPlanningPolicy, "banks">> = {},
): ToolPlanningPolicy {
  return {
    banks: config.banks,
    recallMode: overrides.recallMode ?? config.recallMode,
    readOnly: overrides.readOnly ?? false,
    generation: overrides.generation ?? "gen-1",
  };
}

/** 显式动作的 wire 形状（typed 联合没有把 target 列进每个动作的 slots）。 */
function explicit(value: Record<string, unknown>): HindsightToolInput {
  return value as unknown as HindsightToolInput;
}

function legacy(value: Record<string, unknown>): HindsightToolInput {
  return value as unknown as HindsightToolInput;
}

function directPlan(plan: ToolPlan): DirectToolPlan {
  if (plan.kind !== "direct") throw new Error(`应当是 direct 计划，实际是 ${plan.kind}`);
  return plan;
}

function hintPlan(plan: ToolPlan): Extract<ToolPlan, { kind: "hint" }> {
  if (plan.kind !== "hint") throw new Error(`应当是 hint 计划，实际是 ${plan.kind}`);
  return plan;
}

function bankIds(plan: DirectToolPlan): string[] {
  return plan.banks.map((bank) => bank.id);
}

// ─────────────────────────────────────────────────────────────
// 假客户端
// ─────────────────────────────────────────────────────────────

interface RecordedCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

type Responder = (args: readonly unknown[]) => unknown;

function defaultMethods(): Record<string, Responder> {
  return {
    recall: () => ({
      results: [
        { id: "fact-1", text: "索引迁移分两次：先加列，再回填。", type: "world", chunk_id: "chunk-1" },
      ],
    }),
    reflect: () => ({ text: "综合结论：成本主要来自回填。", based_on: { memories: [{ id: "fact-1" }] } }),
    retain: () => ({
      success: true,
      bank_id: "role-vault",
      items_count: 1,
      async: true,
      operation_id: "op-retain-1",
    }),
    getKnowledgeBaseTree: () => ({ roots: [{ id: "kp-old", mental_model_id: "mm-page", children: [] }] }),
    searchKnowledgeBase: () => ({ results: [{ id: "kp-embed", name: "embedding 选型", snippet: "…", score: 0.9 }] }),
    getKnowledgePage: () => ({ id: "kp-embed", name: "embedding 选型", type: "knowledge-page", markdown: "…" }),
    createKnowledgePage: () => ({ page_id: "kp-new", mental_model_id: "mm-new", operation_id: "op-page-1" }),
    updateKnowledgeNode: (args) => ({ id: String(args[1]), kind: "page", name: "新标题" }),
    deleteKnowledgeNode: () => undefined,
    createKnowledgeFolder: () => ({ id: "folder-1", kind: "folder", name: "folder" }),
    listMentalModels: () => ({ items: [], total: 0, limit: 20, offset: 0 }),
    getMentalModel: () => ({ id: "mm-principles", bank_id: "role-vault", name: "工程准则", content: "…" }),
    createMentalModel: () => ({ mental_model_id: "mm-new", operation_id: "op-mm-1" }),
    refreshMentalModel: () => undefined,
    deleteMentalModel: () => undefined,
    listOperations: () => ({ bank_id: "role-vault", total: 0, limit: 20, offset: 0, operations: [] }),
    getOperation: (args) => ({
      operation_id: String(args[1]),
      status: "processing",
      operation_type: "retain",
    }),
    cancelOperation: () => ({ success: true, message: "cancelled" }),
    operationDocumentIds: () => [],
    deleteDocument: () => undefined,
  };
}

function makeClient(overrides: Record<string, Responder> = {}): {
  readonly client: HindsightHttpClient;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const surface: Record<string, unknown> = {};
  for (const [method, respond] of Object.entries(defaultMethods())) {
    surface[method] = async (...args: unknown[]) => {
      calls.push({ method, args });
      const override = overrides[method];
      return override === undefined ? respond(args) : override(args);
    };
  }
  return { client: surface as unknown as HindsightHttpClient, calls };
}

function methodsOf(calls: readonly RecordedCall[]): string[] {
  return calls.map((call) => call.method);
}

function retainedItem(calls: readonly RecordedCall[]): RetainItem {
  const call = calls.find((candidate) => candidate.method === "retain");
  if (call === undefined) throw new Error("没有 retain 调用");
  return call.args[1] as RetainItem;
}

function patchOf(calls: readonly RecordedCall[]): Record<string, unknown> {
  const call = calls.find((candidate) => candidate.method === "updateKnowledgeNode");
  if (call === undefined) throw new Error("没有 updateKnowledgeNode 调用");
  return call.args[2] as Record<string, unknown>;
}

function okOutcomes(outcome: ToolOutcome): readonly ActionSuccess[] {
  if (outcome.status !== "ok") throw new Error(`期望 ok，实际 hint：${outcome.hint.diagnosis}`);
  return outcome.actions;
}

// ─────────────────────────────────────────────────────────────
// 端口夹具
// ─────────────────────────────────────────────────────────────

const NO_NAME_LOOKUP: NameLookupPort = {
  async resolveKnowledgePageId(_bank, name) {
    return name === "旧页" ? "kp-old" : name === "embedding 选型" ? "kp-embed" : null;
  },
  async resolveMentalModelId(_bank, name) {
    return name === "工程准则" ? "mm-principles" : null;
  },
};

const EXPLODING_JUDGE: JudgePort = async () => {
  throw new Error("judge 不应在 direct 路径上运行");
};

function neverDecompose(): DecomposerPort {
  return async () => {
    throw new Error("解构器不应在 direct 路径上运行");
  };
}

function answer(choice: string, confidence = 0.95): JudgeAnswer {
  return { choice, confidence, probabilities: { [choice]: confidence } };
}

function commandOf(state: JudgeState): string {
  const focus = state.focus;
  if (typeof focus !== "object" || focus === null || Array.isArray(focus)) return "";
  const command = focus.command;
  return typeof command === "string" ? command : "";
}

/** legacy 召回端口：只回答问题集合里的题，不臆造。 */
function recallJudge(cardinality: "atomic" | "composite" = "atomic"): JudgePort {
  return async (state, questions: Record<string, ChoiceQuestion>) => {
    const answers: Record<string, JudgeAnswer> = {};
    if (questions.intent_cardinality !== undefined) answers.intent_cardinality = answer(cardinality);
    if (questions.action_family !== undefined) {
      answers.action_family = answer(commandOf(state).includes("删") ? "operation_view" : "memory_query");
    }
    if (questions.retrieval_depth !== undefined) answers.retrieval_depth = answer("recall");
    if (questions.operation_action !== undefined) {
      answers.operation_action = answer(commandOf(state).includes("删") ? "delete_document" : "list");
    }
    if (questions.target_bank !== undefined) {
      answers.target_bank = answer(Object.keys(questions.target_bank.criteria)[0] ?? "");
    }
    return answers;
  };
}

// ─────────────────────────────────────────────────────────────
// 临时文件
// ─────────────────────────────────────────────────────────────

const tempRoots: string[] = [];
async function fixture(name: string, content: string | Uint8Array): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hindsight-direct-"));
  tempRoots.push(root);
  const path = join(root, name);
  await writeFile(path, content);
  return path;
}

afterAll(async () => {
  for (const root of tempRoots) await rm(root, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────
// 1. 显式动作在三种模式下都直连
// ─────────────────────────────────────────────────────────────

describe("explicit action: 三种模式都绕开 judge/解构器", () => {
  const modes: readonly RoutingMode[] = ["direct", "hybrid", "judge"];

  for (const mode of modes) {
    test(`${mode}: recall 计划是 direct，保留 target 与库`, () => {
      const plan = directPlan(
        planToolInput(explicit({ action: "recall", query: "为什么索引迁移需要两遍", target: "team" }), mode, policyOf(TWO_WRITABLE)),
      );
      expect(plan.action).toBe("recall");
      expect(plan.bank?.id).toBe("team");
      expect(bankIds(plan)).toEqual(["team"]);
      expect(plan.explicitTarget).toBe(true);
      expect(plan.target).toBe("team");
    });
  }

  test("显式 retain 在没有 judge/解构器时仍完整执行", async () => {
    const { client, calls } = makeClient();
    let decomposed = 0;
    const outcome = await executeToolInput(
      explicit({ action: "retain", target: "vault", content: "  部署门禁是 bun run verify。  " }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
      {
        decompose: async () => {
          decomposed += 1;
          return [];
        },
        extractSlots: async () => {
          throw new Error("显式动作不应调用槽位提取器");
        },
      },
    );
    const actions = okOutcomes(outcome);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.action).toBe("retain");
    expect(decomposed).toBe(0);
    expect(methodsOf(calls)).toEqual(["retain"]);
    expect(retainedItem(calls).content).toBe("  部署门禁是 bun run verify。  ");
  });

  test("显式 recall 即使传入会抛错的 judge 也不会调用它", async () => {
    const { client, calls } = makeClient();
    const seen: Array<readonly string[]> = [];
    const outcome = await executeToolInput(
      explicit({ action: "recall", query: "索引迁移" }),
      TWO_WRITABLE,
      client,
      EXPLODING_JUDGE,
      MAIN,
      {
        onRecall: async (_query, banks) => {
          seen.push(banks.map((bank) => bank.id));
          return {
            status: "ok",
            action: "recall",
            bank: "",
            paths: [],
            receipt: null,
            content: "delegated",
          };
        },
      },
    );
    expect(okOutcomes(outcome)[0]?.action).toBe("recall");
    expect(seen).toEqual([["vault", "team", "archive"]]);
    expect(calls).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 2. onRecall 的库范围
// ─────────────────────────────────────────────────────────────

describe("onRecall: 联邦召回传完整库列表，显式 target 传单例", () => {
  test("无 target 的显式 recall 传回所有 recall.enabled 的库", async () => {
    const { client, calls } = makeClient();
    const seen: Array<{ query: string; banks: readonly string[]; explicit: boolean }> = [];
    const outcome = await executeToolInput(explicit({ action: "recall", query: " 索引迁移 " }), TWO_WRITABLE, client, undefined, MAIN, {
      onRecall: async (query, banks, explicitTarget) => {
        seen.push({ query, banks: banks.map((bank) => bank.id), explicit: explicitTarget });
        return { status: "ok", action: "recall", bank: "", paths: [], receipt: null, content: null };
      },
    });
    expect(outcome.status).toBe("ok");
    expect(seen).toEqual([{ query: "索引迁移", banks: ["vault", "team", "archive"], explicit: false }]);
    expect(calls).toEqual([]);
  });

  test("显式 target 只传那一个库，并标记 explicitTarget", async () => {
    const { client } = makeClient();
    let captured: readonly string[] = [];
    let explicitTarget = false;
    await executeToolInput(explicit({ action: "recall", query: "索引迁移", target: "team" }), TWO_WRITABLE, client, undefined, MAIN, {
      onRecall: async (_query, banks, explicit) => {
        captured = banks.map((bank) => bank.id);
        explicitTarget = explicit;
        return { status: "ok", action: "recall", bank: "team", paths: [], receipt: null, content: null };
      },
    });
    expect(captured).toEqual(["team"]);
    expect(explicitTarget).toBe(true);
  });

  test("recallMode=off 在调用端口之前就拒绝", async () => {
    const { client } = makeClient();
    let called = 0;
    const outcome = await executeToolInput(explicit({ action: "recall", query: "索引迁移" }), TWO_WRITABLE, client, undefined, MAIN, {
      policy: policyOf(TWO_WRITABLE, { recallMode: "off" }),
      onRecall: async () => {
        called += 1;
        return { status: "ok", action: "recall", bank: "", paths: [], receipt: null, content: null };
      },
    });
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("recall_disabled");
    expect(called).toBe(0);
  });

  test("显式 target 的库 recall.enabled=false 时解释而不是隐式开启", () => {
    const config = configOf([
      { ...VAULT, recall: { enabled: false, maxTokens: 900 } },
      TEAM,
    ]);
    const plan = hintPlan(
      planToolInput(explicit({ action: "recall", query: "索引迁移", target: "vault" }), "direct", policyOf(config)),
    );
    expect(plan.hint.scenario).toBe("recall_disabled");
  });

  test("legacy 判定出的一步只把被判定的库交给 onRecall", async () => {
    const { client } = makeClient();
    const seen: Array<{ banks: readonly string[]; explicit: boolean }> = [];
    const outcome = await executeToolInput(
      legacy({ intent: "查一下索引迁移" }),
      ONE_WRITABLE,
      client,
      recallJudge(),
      MAIN,
      {
        routingMode: "judge",
        onRecall: async (query, banks, explicitTarget) => {
          seen.push({ banks: banks.map((bank) => bank.id), explicit: explicitTarget });
          return { status: "ok", action: "recall", bank: "vault", paths: [], receipt: null, content: query };
        },
      },
    );
    expect(okOutcomes(outcome)[0]?.action).toBe("recall");
    expect(seen).toEqual([{ banks: ["vault"], explicit: false }]);
  });

  test("legacy 的原始 target 才构成 autoTarget 的显式同意", async () => {
    const { client } = makeClient();
    let explicitTarget = false;
    await executeToolInput(
      legacy({ intent: "查一下索引迁移", target: "vault" }),
      ONE_WRITABLE,
      client,
      recallJudge(),
      MAIN,
      {
        routingMode: "judge",
        onRecall: async (_query, _banks, explicit) => {
          explicitTarget = explicit;
          return { status: "ok", action: "recall", bank: "vault", paths: [], receipt: null, content: null };
        },
      },
    );
    expect(explicitTarget).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// 3. retain 载荷：精确、非空、无解构
// ─────────────────────────────────────────────────────────────

describe("retain: 精确载荷与来源门禁", () => {
  test("content 原样提交，不写 intent、不做解构", async () => {
    const { client, calls } = makeClient();
    const body = "两侧索引迁移的顺序：先加可空列，再回填，最后收紧约束。";
    const outcome = await executeToolInput(
      explicit({ action: "retain", target: "vault", content: body, intent: "把这条结论保存进记忆" }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
    );
    okOutcomes(outcome);
    const item = retainedItem(calls);
    expect(item.content).toBe(body);
    expect(item.context).toBeUndefined();
    expect(item.tags).not.toContain("把这条结论保存进记忆");
  });

  test("file 文本按文件载荷提交，正文完整", async () => {
    const path = await fixture("note.md", "# 规范\n\n任何写入都必须带 observationScopes。\n");
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(explicit({ action: "retain", target: "vault", file: path }), ONE_WRITABLE, client, undefined, MAIN);
    okOutcomes(outcome);
    const item = retainedItem(calls);
    expect(typeof item.content).toBe("string");
    expect(item.content).toContain("observationScopes");
    expect((outcome.status === "ok" ? outcome.actions[0]?.receipt : null)?.kind).toBe("retain");
  });

  test("大文件不会被截断", async () => {
    const body = "A".repeat(64 * 1024);
    const path = await fixture("large.txt", body);
    const { client, calls } = makeClient();
    okOutcomes(await executeToolInput(explicit({ action: "retain", target: "vault", file: path }), ONE_WRITABLE, client, undefined, MAIN));
    const item = retainedItem(calls);
    expect(typeof item.content).toBe("string");
    expect((item.content as string).length).toBe(body.length);
  });

  test("PNG 魔数按图片载荷提交，不把字节当 UTF-8", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    const path = await fixture("chart.png", bytes);
    const { client, calls } = makeClient();
    okOutcomes(await executeToolInput(explicit({ action: "retain", target: "vault", file: path }), ONE_WRITABLE, client, undefined, MAIN));
    const item = retainedItem(calls);
    expect(Array.isArray(item.content)).toBe(true);
    expect(Array.isArray(item.content) && item.content[0]?.type).toBe("image");
    const receipt = okOutcomes(
      await executeToolInput(explicit({ action: "retain", target: "vault", file: path }), ONE_WRITABLE, client, undefined, MAIN),
    )[0]?.receipt;
    expect(receipt?.kind === "retain" ? receipt.payloadKind : null).toBe("multimodal");
  });

  test("content 与 file 同时给出时拒绝，零调用", async () => {
    const path = await fixture("both.md", "正文");
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "retain", target: "vault", content: "正文", file: path }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.diagnosis).toContain("mutually exclusive");
    expect(calls).toEqual([]);
  });

  test("空白 content 与操作话术都不会写成脏文档", async () => {
    const { client, calls } = makeClient();
    for (const content of ["   \n ", "保存到记忆库"]) {
      const outcome = await executeToolInput(explicit({ action: "retain", target: "vault", content }), ONE_WRITABLE, client, undefined, MAIN);
      expect(outcome.status).toBe("hint");
    }
    expect(calls).toEqual([]);
  });

  test("constant、frontmatter 与显式 tags 合并", async () => {
    const body = "---\ntype: idea\ntags: [status:active]\n---\n结论正文。";
    const { client, calls } = makeClient();
    okOutcomes(
      await executeToolInput(
        explicit({ action: "retain", target: "skills", content: body, tags: ["kind:manual"] }),
        NO_IMPLICIT_WRITABLE,
        client,
        undefined,
        MAIN,
      ),
    );
    const tags = retainedItem(calls).tags;
    expect(tags).toContain("harness:omp");
    expect(tags).toContain("kind:idea");
    expect(tags).toContain("status:active");
    expect(tags).toContain("kind:manual");
  });
});

// ─────────────────────────────────────────────────────────────
// 4. 写入门禁
// ─────────────────────────────────────────────────────────────

describe("写入门禁：autoTarget、歧义、只读子代理", () => {
  test("autoTarget:false 的库只有显式 target 才允许写入", async () => {
    const implicit = hintPlan(
      planToolInput(explicit({ action: "retain", content: "正文" }), "direct", policyOf(NO_IMPLICIT_WRITABLE)),
    );
    expect(implicit.hint.scenario).toBe("ambiguous_bank");
    expect(implicit.hint.diagnosis).toContain("skills");

    const { client, calls } = makeClient();
    okOutcomes(
      await executeToolInput(explicit({ action: "retain", target: "skills", content: "正文" }), NO_IMPLICIT_WRITABLE, client, undefined, MAIN),
    );
    expect(retainedItem(calls).content).toBe("正文");
  });

  test("多个可写库且未给 target 时拒绝，零调用", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(explicit({ action: "retain", content: "正文" }), TWO_WRITABLE, client, undefined, MAIN);
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") {
      expect(outcome.hint.scenario).toBe("ambiguous_bank");
      expect(outcome.hint.diagnosis).toContain("vault");
      expect(outcome.hint.diagnosis).toContain("team");
    }
    expect(calls).toEqual([]);
  });

  test("retain.mode=off 与只读库都拒绝写入", () => {
    const off = hintPlan(planToolInput(explicit({ action: "retain", target: "frozen", content: "正文" }), "direct", policyOf(FROZEN_ONLY)));
    expect(off.hint.scenario).toBe("ambiguous_bank");
    expect(off.hint.diagnosis).toContain("retain.mode=off");

    const readOnlyBank = hintPlan(planToolInput(explicit({ action: "retain", target: "archive", content: "正文" }), "direct", policyOf(READ_ONLY)));
    expect(readOnlyBank.hint.scenario).toBe("ambiguous_bank");
    expect(readOnlyBank.hint.diagnosis).toContain("access=read");
  });

  test("只读子代理在读取载荷之前就被拦截", async () => {
    const path = await fixture("sub.md", "不该被读取");
    let loads = 0;
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(explicit({ action: "retain", target: "vault", file: path }), ONE_WRITABLE, client, undefined, SUB, {
      loadPayload: async () => {
        loads += 1;
        return { status: "ok", content: "x", payloadKind: "file" };
      },
    });
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("readonly_subagent_guard");
    expect(loads).toBe(0);
    expect(calls).toEqual([]);

    const planned = hintPlan(planToolInput(explicit({ action: "retain", target: "vault", file: path }), "direct", policyOf(ONE_WRITABLE, { readOnly: true })));
    expect(planned.hint.scenario).toBe("readonly_subagent_guard");
  });
});

// ─────────────────────────────────────────────────────────────
// 5. 知识页更新语义
// ─────────────────────────────────────────────────────────────

describe("knowledge_base.page_update: 省略与 null、tags:[]、refresh-only", () => {
  const base = { action: "knowledge_base.page_update", target: "vault", lookupName: "旧页" } as const;

  async function runUpdate(extra: Record<string, unknown>): Promise<{ patch: Record<string, unknown>; calls: readonly RecordedCall[] }> {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(explicit({ ...base, ...extra }), ONE_WRITABLE, client, undefined, MAIN, {
      nameLookup: NO_NAME_LOOKUP,
    });
    okOutcomes(outcome);
    return { patch: patchOf(calls), calls };
  }

  test("省略 parentId 不改归属；name 是替换值", async () => {
    const { patch } = await runUpdate({ name: "新标题" });
    expect(patch).toEqual({ name: "新标题" });
    expect("parentId" in patch).toBe(false);
  });

  test("parentId:null 是移到根，不是省略", async () => {
    const { patch } = await runUpdate({ parentId: null });
    expect(patch).toEqual({ parentId: null });
  });

  test("tags:[] 清空标签", async () => {
    const { patch } = await runUpdate({ tags: [] });
    expect(patch).toEqual({ tags: [] });
  });

  test("refresh-only 合法：不更新节点，只刷新支撑模型", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(explicit({ ...base, refresh: true }), ONE_WRITABLE, client, undefined, MAIN, {
      nameLookup: NO_NAME_LOOKUP,
    });
    okOutcomes(outcome);
    expect(methodsOf(calls)).not.toContain("updateKnowledgeNode");
    expect(methodsOf(calls)).toContain("refreshMentalModel");
    expect(calls.find((call) => call.method === "getKnowledgeBaseTree")?.args[0]).toBe("role-vault");
  });

  test("id 与 target 叶子冲突时在副作用之前拒绝", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({
        action: "knowledge_base.get",
        id: "kp-b",
        target: "hindsight://vault/knowledge-base/pages/kp-a",
      }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("ambiguous_target");
    expect(calls).toEqual([]);

    const wrongLeaf = hintPlan(
      planToolInput(explicit({ action: "knowledge_base.page_delete", target: "hindsight://vault/documents/doc-1" }), "direct", policyOf(ONE_WRITABLE)),
    );
    expect(wrongLeaf.hint.scenario).toBe("ambiguous_target");
  });

  test("id 与 lookupName 指向不同实体时拒绝", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "knowledge_base.get", target: "vault", id: "kp-a", lookupName: "旧页" }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
      { nameLookup: NO_NAME_LOOKUP },
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("ambiguous_target");
    expect(calls).toEqual([]);
  });

  test("解析不到的 lookupName 在副作用之前拒绝", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "knowledge_base.get", target: "vault", lookupName: "不存在的页" }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
      { nameLookup: NO_NAME_LOOKUP },
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("not_found");
    expect(calls).toEqual([]);
  });

  test("create 不能拿已存在的生成叶子当 target，提示 page_update", () => {
    const plan = hintPlan(
      planToolInput(
        explicit({
          action: "knowledge_base.page_create",
          target: "hindsight://vault/knowledge-base/pages/kp-existing",
          name: "新页",
          sourceQuery: "新页要回答什么？",
        }),
        "direct",
        policyOf(ONE_WRITABLE),
      ),
    );
    expect(plan.hint.scenario).toBe("ambiguous_target");
    expect(plan.hint.diagnosis).toContain("knowledge_base.page_update");
  });

  test("page_create 保留 name/sourceQuery/tags", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "knowledge_base.page_create", target: "vault", name: "探索日志", sourceQuery: "探索到哪一步？", tags: [] }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
    );
    const actions = okOutcomes(outcome);
    expect(actions[0]?.receipt?.kind).toBe("knowledge_page");
    const params = calls.find((call) => call.method === "createKnowledgePage")?.args[1] as Record<string, unknown>;
    expect(params.name).toBe("探索日志");
    expect(params.sourceQuery).toBe("探索到哪一步？");
    expect(params.tags).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 6. 自然语言：meta / 命令 / 读门牌
// ─────────────────────────────────────────────────────────────

describe("自然语言直连：meta 询问在三种模式下都直连", () => {
  const cases: ReadonlyArray<readonly [string, ToolActionId]> = [
    ["status", "meta.status"],
    ["运行状态", "meta.status"],
    ["查看配置", "meta.config"],
    ["有哪些库", "meta.banks"],
    ["队列", "meta.queue"],
    ["帮助", "meta.help"],
    ["usage", "meta.help"],
  ];

  for (const mode of ["direct", "hybrid", "judge"] as const) {
    for (const [intent, action] of cases) {
      test(`${mode}: 「${intent}」→ ${action}`, () => {
        const plan = directPlan(planToolInput(legacy({ intent }), mode, policyOf(TWO_WRITABLE)));
        expect(plan.action).toBe(action);
        expect(plan.bank).toBeNull();
        expect(approvalForPlan(plan)).toBe("read");
      });
    }
  }

  test("历史问题的「队列」不会被当成 meta.queue", () => {
    const judge = planToolInput(legacy({ intent: "历史上重试队列是怎么设计的？" }), "judge", policyOf(TWO_WRITABLE));
    expect(judge.kind).toBe("legacy");

    const direct = directPlan(planToolInput(legacy({ intent: "历史上重试队列是怎么设计的？" }), "direct", policyOf(TWO_WRITABLE)));
    expect(direct.action).toBe("recall");
    expect(directPlan(direct).input).toEqual(expect.objectContaining({ action: "recall" }));
  });
});

describe("自然语言直连：规范命令、读门牌与召回", () => {
  test("recall <q> / reflect <q> / knowledge_base.search <q> 保留剩余查询词", () => {
    const recall = directPlan(planToolInput(legacy({ intent: "recall 索引迁移" }), "direct", policyOf(TWO_WRITABLE)));
    expect(recall.action).toBe("recall");
    expect(recall.input).toEqual(expect.objectContaining({ action: "recall", query: "索引迁移" }));

    const reflect = directPlan(planToolInput(legacy({ intent: "reflect 两套方案的成本差异" }), "hybrid", policyOf(SINGLE)));
    expect(reflect.action).toBe("reflect");
    expect(reflect.input).toEqual(expect.objectContaining({ query: "两套方案的成本差异" }));

    const search = directPlan(planToolInput(legacy({ intent: "knowledge_base.search 缓存策略" }), "direct", policyOf(SINGLE)));
    expect(search.action).toBe("knowledge_base.search");
  });

  test("完整门牌 + 读动词 → read", () => {
    const plan = directPlan(
      planToolInput(legacy({ intent: "看一下 hindsight://vault/facts/fact-1" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(plan.action).toBe("read");
    expect(plan.bank?.id).toBe("vault");
    expect(plan.target).toBe("hindsight://vault/facts/fact-1");
    expect(approvalForPlan(plan)).toBe("read");

    const viaTarget = directPlan(
      planToolInput(legacy({ intent: "读取这条事实", target: "hindsight://vault/facts/fact-1" }), "hybrid", policyOf(TWO_WRITABLE)),
    );
    expect(viaTarget.action).toBe("read");
  });

  test("自由问题按原文成为召回 query", () => {
    const plan = directPlan(
      planToolInput(legacy({ intent: "为什么索引迁移需要两遍？" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(plan.action).toBe("recall");
    expect(plan.input).toEqual(expect.objectContaining({ query: "为什么索引迁移需要两遍？" }));
    expect(bankIds(plan)).toEqual(["vault", "team", "archive"]);
  });

  test("hybrid: 自由文本回落 legacy，规范命令仍直连", () => {
    const ambiguous = planToolInput(legacy({ intent: "为什么索引迁移需要两遍？" }), "hybrid", policyOf(TWO_WRITABLE));
    expect(ambiguous.kind).toBe("legacy");

    const command = planToolInput(legacy({ intent: "recall 索引迁移" }), "hybrid", policyOf(TWO_WRITABLE));
    expect(command.kind).toBe("direct");
  });

  test("judge: 自由文本回落 legacy，显式动作仍直连", () => {
    const nl = planToolInput(legacy({ intent: "帮我把这个函数改成异步的" }), "judge", policyOf(TWO_WRITABLE));
    expect(nl.kind).toBe("legacy");

    const explicitPlan = planToolInput(explicit({ action: "reflect", query: "两套方案" }), "judge", policyOf(SINGLE));
    expect(explicitPlan.kind).toBe("direct");
  });

  test("裸召回动词返回 missing_query，三种模式一致且无调用", async () => {
    const { client, calls } = makeClient();
    for (const mode of ["direct", "hybrid", "judge"] as const) {
      for (const intent of ["recall", "查一下", "检索"]) {
        const plan = hintPlan(planToolInput(legacy({ intent }), mode, policyOf(TWO_WRITABLE)));
        expect(plan.hint.diagnosis).toContain("missing_query");
        const outcome = await executeToolInput(legacy({ intent }), TWO_WRITABLE, client, EXPLODING_JUDGE, MAIN, { routingMode: mode });
        expect(outcome.status).toBe("hint");
        if (outcome.status === "hint") expect(outcome.hint.diagnosis).toContain("missing_query");
      }
    }
    expect(calls).toEqual([]);
  });

  test("direct: 识别得出的写操作给点名 action 的提示，不猜写入", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      legacy({ intent: "删除团队库里的旧页" }),
      TWO_WRITABLE,
      client,
      EXPLODING_JUDGE,
      MAIN,
      { routingMode: "direct" },
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status !== "hint") return;
    expect(outcome.hint.diagnosis).toContain("knowledge_base.page_delete");
    expect(outcome.hint.suggestedAction).toContain('"action":"knowledge_base.page_delete"');
    expect(calls).toEqual([]);

    const hybrid = planToolInput(legacy({ intent: "删除团队库里的旧页" }), "hybrid", policyOf(TWO_WRITABLE));
    expect(hybrid.kind).toBe("legacy");
  });

  test("direct: 复合写入提示拆成独立调用", () => {
    const plan = hintPlan(
      planToolInput(legacy({ intent: "先查一下索引迁移，然后把结论保存进团队库" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(plan.hint.diagnosis).toContain("split it into separate calls");
  });

  test("direct: 非 Hindsight 的改写请求不会被当成召回", () => {
    const plan = hintPlan(
      planToolInput(legacy({ intent: "帮我把这个函数改成异步的" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(plan.hint.scenario).toBe("unresolved_intent");
  });
});

// ─────────────────────────────────────────────────────────────
// 7. 自然语言 retain
// ─────────────────────────────────────────────────────────────

describe("自然语言 retain: 普通沉淀直连，问题不写成文档", () => {
  test("content + 普通入库意图 → retain（唯一可写库）", () => {
    const plan = directPlan(
      planToolInput(legacy({ intent: "把这条结论保存进记忆", content: "先加列再回填。" }), "direct", policyOf(ONE_WRITABLE)),
    );
    expect(plan.action).toBe("retain");
    expect(plan.bank?.id).toBe("vault");
    expect(plan.explicitTarget).toBe(false);
  });

  test("file + 普通入库意图在 hybrid 也直连", () => {
    const plan = directPlan(
      planToolInput(legacy({ intent: "收录这份 changelog 进记忆", file: "changelog.md" }), "hybrid", policyOf(ONE_WRITABLE)),
    );
    expect(plan.action).toBe("retain");
  });

  test("带正文的提问是召回，不是写入", () => {
    const plan = directPlan(
      planToolInput(legacy({ intent: "这篇论文讲了什么？", file: "paper.md" }), "direct", policyOf(ONE_WRITABLE)),
    );
    expect(plan.action).toBe("recall");
  });

  test("judge 模式下带正文的四字段形态仍走 legacy", () => {
    const plan = planToolInput(legacy({ intent: "把这条结论保存进记忆", content: "正文" }), "judge", policyOf(ONE_WRITABLE));
    expect(plan.kind).toBe("legacy");
  });

  test("四字段 legacy 形态同时给 content 与 file 时保留 file-first", async () => {
    const path = await fixture("file-first.md", "文件正文：先加列再回填。");
    const { client, calls } = makeClient();
    okOutcomes(
      await executeToolInput(
        legacy({ intent: "把这条结论保存进记忆", content: "内联正文", file: path }),
        ONE_WRITABLE,
        client,
        EXPLODING_JUDGE,
        MAIN,
        { routingMode: "direct" },
      ),
    );
    const content = retainedItem(calls).content;
    expect(typeof content === "string" ? content : "").toContain("文件正文");
  });

  test("多个可写库且未给 target 的 NL 入库 → 歧义提示，零调用", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      legacy({ intent: "把这条结论保存进记忆", content: "正文" }),
      TWO_WRITABLE,
      client,
      EXPLODING_JUDGE,
      MAIN,
      { routingMode: "direct" },
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("ambiguous_bank");
    expect(calls).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 8. 适配层派发（read / meta）
// ─────────────────────────────────────────────────────────────

describe("适配层动作：dispatch 端口接管 read 与 meta", () => {
  test("read 计划带库，执行交给 dispatch", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "read", target: "hindsight://vault/facts/fact-1" }),
      ONE_WRITABLE,
      client,
      undefined,
      MAIN,
      {
        dispatch: async (plan) => ({
          status: "ok",
          action: plan.action,
          bank: plan.bank?.id ?? "",
          paths: [],
          receipt: null,
          content: "fact text",
        }),
      },
    );
    const actions = okOutcomes(outcome);
    expect(actions[0]?.action).toBe("read");
    expect(actions[0]?.content).toBe("fact text");
    expect(calls).toEqual([]);
  });

  test("meta.status 也走 dispatch，且不需要 judge", async () => {
    const { client } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "meta.status" }),
      TWO_WRITABLE,
      client,
      EXPLODING_JUDGE,
      MAIN,
      {
        dispatch: async (plan) => ({
          status: "ok",
          action: plan.action,
          bank: "",
          paths: [],
          receipt: null,
          content: "healthy",
        }),
      },
    );
    expect(okOutcomes(outcome)[0]?.action).toBe("meta.status");
  });

  test("没有 dispatch 时适配层动作是装配缺陷，直接报错", async () => {
    const { client } = makeClient();
    await expect(
      executeToolInput(explicit({ action: "meta.status" }), TWO_WRITABLE, client, undefined, MAIN),
    ).rejects.toThrow(/dispatched by the adapter layer/);
  });

  test("只读子代理读 main 专属门牌被拒绝", () => {
    const plan = hintPlan(
      planToolInput(
        explicit({ action: "read", target: "hindsight://plugin/config" }),
        "direct",
        policyOf(TWO_WRITABLE, { readOnly: true }),
      ),
    );
    expect(plan.hint.scenario).toBe("readonly_subagent_guard");
  });
});

// ─────────────────────────────────────────────────────────────
// 9. 审批
// ─────────────────────────────────────────────────────────────

describe("approvalForPlan: 与计划同源，按效果与引擎保守分级", () => {
  test("写动作 exec，读动作 read", () => {
    const retain = directPlan(planToolInput(explicit({ action: "retain", target: "vault", content: "正文" }), "direct", policyOf(ONE_WRITABLE)));
    expect(retain.approval).toBe("exec");
    expect(approvalForPlan(retain)).toBe("exec");

    const meta = directPlan(planToolInput(explicit({ action: "meta.config" }), "direct", policyOf(ONE_WRITABLE)));
    expect(approvalForPlan(meta)).toBe("read");

    const reflect = directPlan(planToolInput(explicit({ action: "reflect", query: "q" }), "direct", policyOf(SINGLE)));
    expect(approvalForPlan(reflect)).toBe("read");
  });

  test("recall 在 subagent 引擎下是外派，按 exec", () => {
    const plan = directPlan(planToolInput(explicit({ action: "recall", query: "q" }), "direct", policyOf(TWO_WRITABLE)));
    expect(approvalForPlan(plan, "programmatic")).toBe("read");
    expect(approvalForPlan(plan, "judge")).toBe("read");
    expect(approvalForPlan(plan, "off")).toBe("read");
    expect(approvalForPlan(plan, "subagent")).toBe("exec");
  });

  test("legacy 计划保守 exec；写提示也是 exec", () => {
    const legacyPlan = planToolInput(legacy({ intent: "查找历史结论" }), "judge", policyOf(TWO_WRITABLE));
    expect(legacyPlan.kind).toBe("legacy");
    expect(approvalForPlan(legacyPlan)).toBe("exec");

    const hint = hintPlan(planToolInput(legacy({ intent: "删除知识页 旧页" }), "direct", policyOf(TWO_WRITABLE)));
    expect(approvalForPlan(hint)).toBe("exec");
  });
});

// ─────────────────────────────────────────────────────────────
// 10. 策略代际与部分成功
// ─────────────────────────────────────────────────────────────

describe("policy_changed 与部分成功", () => {
  test("计划代际与执行策略不一致时在副作用之前拒绝", async () => {
    const { client, calls } = makeClient();
    const planned = planToolInput(explicit({ action: "retain", target: "vault", content: "正文" }), "direct", policyOf(ONE_WRITABLE, { generation: "g1" }));
    const outcome = await executeToolInput(explicit({ action: "retain", target: "vault", content: "正文" }), ONE_WRITABLE, client, undefined, MAIN, {
      plan: planned,
      policy: policyOf(ONE_WRITABLE, { generation: "g2" }),
    });
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("policy_changed");
    expect(calls).toEqual([]);
  });

  test("目标库从新策略里消失也是 policy_changed", async () => {
    const { client, calls } = makeClient();
    const planned = planToolInput(explicit({ action: "retain", target: "vault", content: "正文" }), "direct", policyOf(ONE_WRITABLE));
    const next = configOf([ARCHIVE]);
    const outcome = await executeToolInput(explicit({ action: "retain", target: "vault", content: "正文" }), next, client, undefined, MAIN, {
      plan: planned,
      policy: policyOf(next, { generation: planned.generation }),
    });
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") expect(outcome.hint.scenario).toBe("policy_changed");
    expect(calls).toEqual([]);
  });

  test("legacy 复合输入：部分成功不会伪装成全部成功", async () => {
    const decompose: DecomposerPort = async () => [
      { command: "查一下索引迁移", payload: null, file: null, target: null },
      { command: "删除文档", payload: null, file: null, target: null },
    ];

    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      legacy({ intent: "先查一下索引迁移，然后删除文档" }),
      ONE_WRITABLE,
      client,
      recallJudge("composite"),
      MAIN,
      { routingMode: "judge", decompose },
    );
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(outcome.actions.map((action) => action.action)).toEqual(["recall"]);
    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]?.index).toBe(2);
    expect(outcome.failures[0]?.label).toContain("step 2");
    expect(methodsOf(calls)).toEqual(["recall"]);
  });

  test("legacy 复合输入：零完成时保留旧 hint 形状", async () => {
    const decompose: DecomposerPort = async () => [
      { command: "删除文档", payload: null, file: null, target: null },
    ];
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      legacy({ intent: "删除文档" }),
      ONE_WRITABLE,
      client,
      recallJudge("composite"),
      MAIN,
      { routingMode: "judge", decompose },
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") {
      expect(outcome.hint.scenario).toBe("unresolved_intent");
      expect(outcome.completed).toEqual([]);
    }
    expect(calls).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 11. 目录总覆盖：引擎动作与适配层动作恰好分区
// ─────────────────────────────────────────────────────────────

describe("动作目录：引擎与适配层派发恰好分区", () => {
  test("ENGINE_ACTION_IDS 与适配层动作不重不漏", () => {
    const all = Object.keys(TOOL_ACTIONS) as ToolActionId[];
    const adapter = all.filter(isAdapterAction);
    const union = [...ENGINE_ACTION_IDS, ...adapter].sort();
    expect(union).toEqual([...all].sort());
    expect(ENGINE_ACTION_IDS.filter(isAdapterAction)).toEqual([]);
    expect(adapter).toContain("read");
    expect(adapter).toContain("meta.status");
    expect(ENGINE_ACTION_IDS).toContain("recall");
    expect(ENGINE_ACTION_IDS).toContain("retain");
  });

  test("每个写动作都有一个可执行动作或显式提示，不存在未分类分支", () => {
    for (const action of Object.keys(TOOL_ACTIONS) as ToolActionId[]) {
      const spec = TOOL_ACTIONS[action];
      expect(spec === undefined).toBe(false);
      if (spec === undefined) continue;
      expect(["http", "recall", "meta", "url", "noop"]).toContain(spec.disposition);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// 12. 类型与参数：named slots 不会丢
// ─────────────────────────────────────────────────────────────

describe("显式动作的命名槽位不会丢", () => {
  test("operation.cancel 的 id、mental_model.get 的 lookupName 都原样落地", async () => {
    const { client, calls } = makeClient();
    okOutcomes(
      await executeToolInput(explicit({ action: "operation.cancel", target: "vault", id: "op-123" }), ONE_WRITABLE, client, undefined, MAIN),
    );
    expect(calls.find((call) => call.method === "cancelOperation")?.args[1]).toBe("op-123");

    const modelCalls = makeClient();
    okOutcomes(
      await executeToolInput(explicit({ action: "mental_model.get", target: "vault", lookupName: "工程准则" }), ONE_WRITABLE, modelCalls.client, undefined, MAIN, {
        nameLookup: NO_NAME_LOOKUP,
      }),
    );
    expect(modelCalls.calls.find((call) => call.method === "getMentalModel")?.args[1]).toBe("mm-principles");
  });

  test("未知字段与不适用的槽位被拒绝", () => {
    const unknown = hintPlan(
      planToolInput(explicit({ action: "recall", query: "q", content: "不该给" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(unknown.hint.scenario).toBe("unresolved_intent");
    expect(unknown.hint.diagnosis).toContain("content");

    const metaTarget = hintPlan(
      planToolInput(explicit({ action: "meta.status", target: "vault" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(metaTarget.hint.scenario).toBe("unresolved_intent");
    expect(metaTarget.hint.diagnosis).toContain("target");
  });

  test("未知 action 绝不回落 intent", () => {
    const plan = hintPlan(
      planToolInput(explicit({ action: "not.a.real.action", intent: "查一下历史结论" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(plan.hint.diagnosis).toContain("Unknown action");
  });

  test("read 的 target 缺失是明确提示", () => {
    const plan = hintPlan(planToolInput(explicit({ action: "read" }), "direct", policyOf(TWO_WRITABLE)));
    expect(plan.hint.scenario).toBe("ambiguous_target");
  });

  test("无法识别的 target 是硬提示", () => {
    const plan = hintPlan(
      planToolInput(explicit({ action: "knowledge_base.get", target: "not/a/registered/path/x" }), "direct", policyOf(TWO_WRITABLE)),
    );
    expect(plan.hint.scenario).toBe("ambiguous_target");
  });
});

// ─────────────────────────────────────────────────────────────
// 13. 召回模式与选区
// ─────────────────────────────────────────────────────────────

describe("召回引擎与库范围", () => {
  test("recallMode=programmatic 的显式召回直接内联，不走外派审批", () => {
    const config = configOf([VAULT, TEAM]);
    const policy = policyOf(config, { recallMode: "programmatic" as RecallMode });
    const plan = directPlan(planToolInput(explicit({ action: "recall", query: "q" }), "direct", policy));
    expect(approvalForPlan(plan)).toBe("read");
  });

  test("recall.enabled=false 的库不进入联邦召回", () => {
    const config = configOf([
      VAULT,
      { ...TEAM, recall: { enabled: false } },
      ARCHIVE,
    ]);
    const plan = directPlan(planToolInput(explicit({ action: "recall", query: "q" }), "direct", policyOf(config)));
    expect(bankIds(plan)).toEqual(["vault", "archive"]);
  });

  test("全部库 recall.enabled=false 时明确拒绝", () => {
    const config = configOf([{ ...VAULT, recall: { enabled: false } }]);
    const plan = hintPlan(planToolInput(explicit({ action: "recall", query: "q" }), "direct", policyOf(config)));
    expect(plan.hint.scenario).toBe("recall_disabled");
  });
});

// ─────────────────────────────────────────────────────────────
// 14. 只读配置下的写动作
// ─────────────────────────────────────────────────────────────

describe("只读配置：写动作没有候选库", () => {
  test("只有只读库时 retain 提示 ambiguous_bank 且零调用", async () => {
    const { client, calls } = makeClient();
    const outcome = await executeToolInput(
      explicit({ action: "retain", content: "正文" }),
      READ_ONLY,
      client,
      undefined,
      MAIN,
    );
    expect(outcome.status).toBe("hint");
    if (outcome.status === "hint") {
      expect(outcome.hint.scenario).toBe("ambiguous_bank");
      expect(outcome.hint.diagnosis).toContain("archive");
    }
    expect(calls).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 15. 银行授权的事实来自 SSOT
// ─────────────────────────────────────────────────────────────

describe("动作事实来自 SSOT", () => {
  test("写动作的身份与 TOOL_ACTIONS.effect 一致", () => {
    for (const action of Object.keys(TOOL_ACTIONS) as ToolActionId[]) {
      expect(isWriteAction(action)).toBe(TOOL_ACTIONS[action]?.effect === "write");
    }
    const writes = (Object.keys(TOOL_ACTIONS) as ToolActionId[]).filter((action) => TOOL_ACTIONS[action]?.effect === "write");
    expect(writes).toContain("retain");
    expect(writes).toContain("knowledge_base.page_update");
    expect(writes).not.toContain("recall");
    expect(writes).not.toContain("read");
  });

  test("bankAllowsWrite 只对写动作施加库约束", () => {
    const vault = ONE_WRITABLE.banks[0] as BankConfig;
    const archive = ONE_WRITABLE.banks[1] as BankConfig;
    expect(bankAllowsWrite("recall", archive)).toBe(true);
    expect(bankAllowsWrite("retain", vault)).toBe(true);
    expect(bankAllowsWrite("retain", archive)).toBe(false);
  });

  test("计划里的 policy 快照与输入库列表同一份", () => {
    const policy = policyOf(TWO_WRITABLE);
    const plan = directPlan(planToolInput(explicit({ action: "recall", query: "q" }), "direct", policy));
    expect(plan.policy).toBe(policy);
    expect(plan.generation).toBe(policy.generation);
  });
});

// ─────────────────────────────────────────────────────────────
// 16. 自然语言直连的审核级别不会把读动作升级
// ─────────────────────────────────────────────────────────────

test("直连自然语言召回的审批是 read（programmatic）", () => {
  const config = configOf([VAULT], { recallMode: "programmatic" });
  const plan = directPlan(planToolInput(legacy({ intent: "为什么索引迁移需要两遍？" }), "direct", policyOf(config)));
  expect(approvalForPlan(plan)).toBe("read");
});

