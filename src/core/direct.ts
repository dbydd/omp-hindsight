/**
 * 确定性路由规划：把一份工具输入锁成一个不产生 IO 的执行计划。
 *
 * 同一个纯规划器同时服务审批与执行：审批只需要计划里的保守级别，执行只按计划
 * 派发。这里不读文件、不查名称、不发网络、不问 judge——所以 explicit action 在
 * `direct` / `hybrid` / `judge` 三种模式下都完全绕开分类器与解构器。
 *
 * 自然语言只在确实能确定性判断时直连：精确的 meta 询问、`recall <q>` 这类规范
 * 命令、完整资源门牌的读请求、带正文/文件的普通沉淀。其余输入按路由模式落回
 * legacy，或在 direct 模式下给出点名 explicit `action` 的可照抄提示；绝不从话题
 * 相似度猜一次写入。
 */

import {
  HINT_TEMPLATES,
  TOOL_ACTIONS,
  type HintSpec,
  type HttpActionId,
  type MetaActionId,
  type NoopActionId,
  type RecallActionId,
  type RoutingMode,
  type ToolActionId,
} from "../../ssot/spec.ts";
import { matchPath, type MatchedPath } from "./paths.ts";
import type {
  BankConfig,
  ExplicitActionInput,
  HeuristicHint,
  HindsightConfig,
  HindsightToolInput,
  LegacyIntentInput,
  RecallMode,
} from "./types.ts";

// ─────────────────────────────────────────────────────────────
// 动作派发事实（唯一来源：TOOL_ACTIONS）
// ─────────────────────────────────────────────────────────────

/** 执行层（`ops.ts`）自己派发的动作：typed HTTP、召回拦截与 no-op。 */
export type EngineActionId = HttpActionId | RecallActionId | NoopActionId;

/** SSOT 对每个 ToolActionId 都有登记；缺一次就是表与类型漂移，照缺陷抛出。 */
function actionSpec(action: ToolActionId) {
  const spec = TOOL_ACTIONS[action];
  if (spec === undefined) throw new Error(`TOOL_ACTIONS 未登记动作 ${action}`);
  return spec;
}

/** `url` 与 `meta` 归适配层派发；其余由 core 的执行层处理。 */
export function isAdapterAction(action: ToolActionId): boolean {
  const disposition = actionSpec(action).disposition;
  return disposition === "url" || disposition === "meta";
}

/**
 * 引擎动作是 TOOL_ACTIONS 按派发方式派生出的子集，而不是第二份动作清单。
 * 过滤器直接读 SSOT 的 disposition，新增动作时这张表自动跟上。
 */
export const ENGINE_ACTION_IDS: readonly EngineActionId[] = (Object.keys(TOOL_ACTIONS) as ToolActionId[]).filter(
  (action) => !isAdapterAction(action),
) as EngineActionId[];

const ENGINE_ACTIONS: ReadonlySet<string> = new Set<string>(ENGINE_ACTION_IDS);

export function isEngineAction(action: ToolActionId): action is EngineActionId {
  return ENGINE_ACTIONS.has(action);
}

/** 写动作只看 SSOT 的 effect，不再维护第二张 ACTION_WRITES 表。 */
export function isWriteAction(action: ToolActionId): boolean {
  return actionSpec(action).effect === "write";
}

/** 该动作能否落到这个库：只读库拒绝写入；retain 还要求库接受新记忆。 */
export function bankAllowsWrite(action: ToolActionId, bank: BankConfig): boolean {
  if (!isWriteAction(action)) return true;
  if (bank.access !== "read-write") return false;
  return action === "retain" ? bank.retain.mode !== "off" : true;
}

/**
 * 未显式点名 target 时，写操作只能落在这些库上：可写、接受该动作，且没有
 * 用 `retain.autoTarget:false` 声明「只接受显式写入」。
 */
export function implicitWriteBanks(action: ToolActionId, banks: readonly BankConfig[]): readonly BankConfig[] {
  if (!isWriteAction(action)) return banks;
  return banks.filter((bank) => bankAllowsWrite(action, bank) && bank.retain.autoTarget !== false);
}

// ─────────────────────────────────────────────────────────────
// 计划形状
// ─────────────────────────────────────────────────────────────

/** 运行时按配置代际捕获的一份不可变策略快照。 */
export interface ToolPlanningPolicy {
  readonly banks: readonly BankConfig[];
  readonly recallMode: RecallMode;
  readonly readOnly: boolean;
  readonly generation: string;
}

interface PlanShell {
  readonly policy: ToolPlanningPolicy;
  /** 保守审批级别：审批与执行看到同一份计划。 */
  readonly approval: "read" | "exec";
  /** 计划的配置代际：执行前用它判断策略是否已经被换掉。 */
  readonly generation: string;
}

export interface DirectToolPlan extends PlanShell {
  readonly kind: "direct";
  readonly approval: "read" | "exec";
  /** 解析后的显式动作；自然语言直连时是规划器合成的 typed 动作。 */
  readonly action: ToolActionId;
  readonly input: HindsightToolInput;
  /** 原始 target（显式动作或自然语言里给的）。 */
  readonly target: string | null;
  /** 精确目标库；联邦召回与插件级动作为 null。 */
  readonly bank: BankConfig | null;
  /** 本次可用的库集合：召回是完整合规列表，定向时是单例。 */
  readonly banks: readonly BankConfig[];
  /** 目标是否由原始调用方显式给出（而不是分类器猜的）。 */
  readonly explicitTarget: boolean;
}

export interface LegacyToolPlan extends PlanShell {
  readonly kind: "legacy";
  readonly input: LegacyIntentInput;
}

export interface HintToolPlan extends PlanShell {
  readonly kind: "hint";
  readonly hint: HeuristicHint;
}

export type ToolPlan = DirectToolPlan | LegacyToolPlan | HintToolPlan;

/**
 * 计划的审批级别。`recall` 在 subagent 引擎下会外派一个原生任务，外层按 exec
 * 保守处理；程序化/判定/关闭都是内联读，按 read。其余按动作 effect 派生。
 */
export function approvalForPlan(plan: ToolPlan, recall: RecallMode = plan.policy.recallMode): "read" | "exec" {
  if (plan.kind === "legacy") return "exec";
  if (plan.kind === "hint") return plan.approval;
  return directApproval(plan.action, recall);
}

function directApproval(action: ToolActionId, recall: RecallMode): "read" | "exec" {
  if (isWriteAction(action)) return "exec";
  if (action === "recall" && recall === "subagent") return "exec";
  return "read";
}

/** 从运行时配置捕获策略快照；`generation` 由 runtime 提供，缺省给稳定占位。 */
export function planningPolicy(config: HindsightConfig, readOnly: boolean, generation = "unversioned"): ToolPlanningPolicy {
  return { banks: config.banks, recallMode: config.recallMode, readOnly, generation };
}

// ─────────────────────────────────────────────────────────────
// 提示：文案来自 HINT_TEMPLATES，诊断与示例按本次输入具体化
// ─────────────────────────────────────────────────────────────

export type HintScenario = HintSpec["scenario"];

/** 引导模板的唯一查找点；`suggestedAction` 可替换成这次可直接照抄的调用。 */
export function hintFor(scenario: HintScenario, diagnosis: string, suggestedAction?: string): HeuristicHint {
  const template = HINT_TEMPLATES.find((candidate) => candidate.scenario === scenario);
  if (template === undefined) throw new Error(`HINT_TEMPLATES 没有 ${scenario}`);
  return { scenario, diagnosis, suggestedAction: suggestedAction ?? template.suggestedAction };
}

const ACTION_CATALOG = Object.keys(TOOL_ACTIONS).join("、");

// ─────────────────────────────────────────────────────────────
// 纯规划入口
// ─────────────────────────────────────────────────────────────

export function planToolInput(
  input: HindsightToolInput,
  mode: RoutingMode,
  policy: ToolPlanningPolicy,
): ToolPlan {
  const target = targetOf(input);

  if (isExplicitAction(input)) return planExplicit(input, target, policy);

  if (target !== undefined && matchPath(target) === null) {
    return hintPlan(policy, ambiguousTargetHint(target, policy), "exec");
  }

  // 清晰的 meta 询问在三种模式下都直连：judge 模式也要在 cardinality 之前截住。
  const meta = metaActionFor(input.intent);
  if (meta !== null) return planMeta(meta, policy);

  // 裸召回动词不是一次查询：任何模式都报 missing_query，绝不放成全域宽召回。
  if (isBareRetrievalVerb(input.intent)) return missingQueryPlan(policy);

  if (mode === "judge") return legacyPlan(input, policy);

  const command = commandFor(input.intent);
  if (command !== null) return planCommand(command, target, policy);

  const readTarget = readIntentTarget(input.intent, target);
  if (readTarget !== null) return planRead(readTarget, policy);

  if (input.content !== undefined || input.file !== undefined) {
    if (!looksLikeQueryIntent(input.intent)) return planIntentRetain(input, target, policy);
  }

  const mutation = detectMutation(input.intent);
  if (mutation !== null) {
    if (mode === "hybrid") return legacyPlan(input, policy);
    return hintPlan(policy, mutationHint(mutation, policy, target), mutation.effect);
  }

  if (mode === "hybrid") return legacyPlan(input, policy);
  return planFreeRecall(input.intent, target, policy);
}

function isExplicitAction(input: HindsightToolInput): input is ExplicitActionInput {
  return typeof input.action === "string";
}

/**
 * 显式动作的 target 是 wire 字段；typed 联合里只有 `read` 把它列进 slots。
 * 这里按运行时字段读取，`action` 分支与审批/执行看到的是同一份输入。
 */
export function targetOf(input: HindsightToolInput): string | undefined {
  if (!("target" in input)) return undefined;
  const value: unknown = input.target;
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

// ─────────────────────────────────────────────────────────────
// 显式动作
// ─────────────────────────────────────────────────────────────

function planExplicit(input: ExplicitActionInput, target: string | undefined, policy: ToolPlanningPolicy): ToolPlan {
  const action = input.action;
  if (!Object.hasOwn(TOOL_ACTIONS, action)) {
    return hintPlan(
      policy,
      hintFor(
        "unresolved_intent",
        `未知的 action「${String(action)}」：动作 ID 必须来自 TOOL_ACTIONS，未知 ID 绝不会回落到 intent。`,
        `{"action":"<动作 ID>"}，可用：${ACTION_CATALOG}`,
      ),
      "exec",
    );
  }

  const fields = fieldView(input);
  const applicability = checkApplicableFields(action, fields, target);
  if (applicability !== null) return hintPlan(policy, applicability, isWriteAction(action) ? "exec" : "read");

  const resolved = resolveTarget(target, policy, action);
  if (resolved.kind === "hint") {
    return hintPlan(policy, resolved.hint, isWriteAction(action) ? "exec" : "read");
  }

  const fieldHint = validateFields(action, fields, resolved);
  if (fieldHint !== null) return hintPlan(policy, fieldHint, isWriteAction(action) ? "exec" : "read");

  const conflicts = conflictHint(action, fields, resolved);
  if (conflicts !== null) return hintPlan(policy, conflicts, "exec");

  if (action === "read") {
    return planReadWithView(input, resolved, policy);
  }

  // 插件级动作（meta.*）与 no-op 不属于任何库：不参与库选择，也不会被歧义拦截。
  if (actionSpec(action).target !== "bank") {
    return directPlan(action, input, target ?? null, null, [], false, policy);
  }

  const selection = selectBanks(action, resolved, policy);
  if (selection.status === "hint") return hintPlan(policy, selection.hint, isWriteAction(action) ? "exec" : "read");

  return directPlan(action, input, target ?? null, selection.bank, selection.banks, selection.explicitTarget, policy);
}

function directPlan(
  action: ToolActionId,
  input: HindsightToolInput,
  target: string | null,
  bank: BankConfig | null,
  banks: readonly BankConfig[],
  explicitTarget: boolean,
  policy: ToolPlanningPolicy,
): DirectToolPlan {
  return {
    kind: "direct",
    action,
    input,
    target,
    bank,
    banks,
    explicitTarget,
    policy,
    approval: directApproval(action, policy.recallMode),
    generation: policy.generation,
  };
}

function hintPlan(policy: ToolPlanningPolicy, hint: HeuristicHint, effect: "read" | "exec"): HintToolPlan {
  return { kind: "hint", hint, policy, approval: effect, generation: policy.generation };
}

function legacyPlan(input: LegacyIntentInput, policy: ToolPlanningPolicy): LegacyToolPlan {
  return { kind: "legacy", input, policy, approval: "exec", generation: policy.generation };
}

interface FieldView {
  readonly query: string | null;
  readonly id: string | null;
  readonly lookupName: string | null;
  readonly name: string | null;
  readonly sourceQuery: string | null;
  readonly parentId: string | null | undefined;
  readonly tags: readonly string[] | undefined;
  readonly refresh: boolean;
  readonly content: string | null;
  readonly file: string | null;
  readonly intent: string | null;
}

function fieldView(input: HindsightToolInput): FieldView {
  // Wire 输入是有限字段的扁平对象；联合类型只对 action 分支收窄，字段在这里统一按
  // 运行时值校验，未提供的字段读成 null/undefined，绝不相信未经检查的形状。
  const record: Readonly<Record<string, unknown>> = input as unknown as Readonly<Record<string, unknown>>;
  return {
    query: readString(record.query),
    id: readString(record.id),
    lookupName: readString(record.lookupName),
    name: readString(record.name),
    sourceQuery: readString(record.sourceQuery),
    parentId: readParentId(record.parentId),
    tags: readStringArray(record.tags),
    refresh: record.refresh === true,
    content: typeof record.content === "string" ? record.content : null,
    file: readString(record.file),
    intent: readString(record.intent),
  };
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** `undefined`（未给）与 `null`（移到根）是两种不同语义，不能合并。 */
function readParentId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function readStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

/**
 * 拒绝动作不适用的字段：未知键、其它动作的槽位、以及 plugin 级动作上的 target。
 * 「未知 action 绝不回落 intent」也在这里守住。
 */
function checkApplicableFields(action: ToolActionId, fields: FieldView, target: string | undefined): HeuristicHint | null {
  const spec = actionSpec(action);
  const allowsTarget = spec.target === "bank";
  const allowed = new Set<string>(["action", ...Object.keys(spec.fields)]);
  if (allowsTarget) allowed.add("target");
  if (fields.intent !== null) allowed.add("intent");

  const present: string[] = [];
  if (fields.intent !== null) present.push("intent");
  if (target !== undefined) present.push("target");
  if (fields.query !== null) present.push("query");
  if (fields.id !== null) present.push("id");
  if (fields.lookupName !== null) present.push("lookupName");
  if (fields.name !== null) present.push("name");
  if (fields.sourceQuery !== null) present.push("sourceQuery");
  if (fields.parentId !== undefined) present.push("parentId");
  if (fields.tags !== undefined) present.push("tags");
  if (fields.refresh) present.push("refresh");
  if (fields.content !== null) present.push("content");
  if (fields.file !== null) present.push("file");

  const rejected = present.filter((name) => !allowed.has(name));
  if (rejected.length === 0) return null;
  return hintFor(
    "unresolved_intent",
    `动作 ${action} 不接受字段 ${rejected.join("、")}；一次调用只表达一个动作。`,
    `{"action":"${action}"${[...allowed].filter((name) => name !== "action").length === 0 ? "" : ",…"}}`,
  );
}

function validateFields(action: ToolActionId, fields: FieldView, target: ResolvedTarget): HeuristicHint | null {
  const targetLeaf = leafId(target);
  switch (action) {
    case "recall":
    case "reflect":
    case "knowledge_base.search":
      return fields.query === null
        ? hintFor(
            "unresolved_intent",
            `missing_query: ${action} 需要一个非空查询词；空查询不会退化成全域宽召回。`,
            `{"action":"${action}","query":"<关键词或问题>"}`,
          )
        : null;

    case "retain": {
      if (fields.content === null && fields.file === null) {
        return hintFor(
          "unresolved_intent",
          "retain 需要恰好一个正文来源：content 或 file；direct 路径不会从 intent 里猜正文。",
          '{"action":"retain","target":"<bank>","content":"<正文>"}',
        );
      }
      if (fields.content !== null && fields.file !== null) {
        return hintFor(
          "unresolved_intent",
          "retain 的 content 与 file 是互斥来源：一次调用只能给一个，插件不会替你挑。",
          '{"action":"retain","target":"<bank>","file":"<本地路径>"}',
        );
      }
      if (fields.content !== null && fields.content.trim().length === 0) {
        return hintFor("unresolved_intent", "retain 的 content 为空：空写入只会生成 0 单元的脏文档。", '{"action":"retain","content":"<正文>"}');
      }
      return null;
    }

    case "document.delete":
      return fields.id === null && targetLeaf === null
        ? hintFor(
            "ambiguous_target",
            "删除文档需要 id，或 target 指向 documents/<文档 id>。",
            '{"action":"document.delete","target":"<bank>","id":"<文档 id>"}',
          )
        : null;

    case "knowledge_base.tree":
    case "mental_model.list":
    case "operation.list":
      return null;

    case "knowledge_base.get":
    case "knowledge_base.page_delete":
      return fields.id === null && fields.lookupName === null && targetLeaf === null
        ? hintFor(
            "ambiguous_target",
            `${action} 需要 id、lookupName，或 target 指向唯一知识页。`,
            `{"action":"${action}","target":"<bank>","lookupName":"<页名>"}`,
          )
        : null;

    case "knowledge_base.page_create":
    case "mental_model.create":
      if (fields.name === null) {
        return hintFor(
          "unresolved_intent",
          `${action} 需要 name（简短标题）。`,
          `{"action":"${action}","target":"<bank>","name":"<名称>","sourceQuery":"<取材问题>"}`,
        );
      }
      if (fields.sourceQuery === null) {
        return hintFor(
          "unresolved_intent",
          `${action} 需要 sourceQuery（这个页面/模型要回答的问题）。`,
          `{"action":"${action}","target":"<bank>","name":"${fields.name}","sourceQuery":"<取材问题>"}`,
        );
      }
      return null;

    case "knowledge_base.folder_create":
      return fields.name === null
        ? hintFor(
            "unresolved_intent",
            "knowledge_base.folder_create 需要 name。",
            '{"action":"knowledge_base.folder_create","target":"<bank>","name":"<文件夹名>"}',
          )
        : null;

    case "knowledge_base.page_update": {
      if (fields.id === null && fields.lookupName === null && targetLeaf === null) {
        return hintFor(
          "ambiguous_target",
          "更新知识页需要 id、lookupName，或 target 指向唯一页面。",
          '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<页名>","name":"<新标题>"}',
        );
      }
      const hasPatch =
        fields.name !== null ||
        fields.sourceQuery !== null ||
        fields.parentId !== undefined ||
        fields.tags !== undefined ||
        fields.refresh;
      return hasPatch
        ? null
        : hintFor(
            "unresolved_intent",
            "更新知识页至少要给一个补丁：name、sourceQuery、parentId（null 移到根）、tags（[] 清空）或 refresh:true。",
            '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<页名>","refresh":true}',
          );
    }

    case "mental_model.get":
    case "mental_model.refresh":
    case "mental_model.delete":
      return fields.id === null && fields.lookupName === null && targetLeaf === null
        ? hintFor(
            "ambiguous_target",
            `${action} 需要 id、lookupName，或 target 指向唯一心智模型。`,
            `{"action":"${action}","target":"<bank>","lookupName":"<模型名>"}`,
          )
        : null;

    case "operation.get":
    case "operation.cancel":
      return fields.id === null && targetLeaf === null
        ? hintFor(
            "ambiguous_target",
            `${action} 需要 id，或 target 指向 operations/<任务 id>。`,
            `{"action":"${action}","target":"<bank>","id":"<任务 id>"}`,
          )
        : null;

    case "read":
      return target.kind === "none"
        ? hintFor("ambiguous_target", "read 需要一个已登记的资源门牌 target。", '{"action":"read","target":"hindsight://<bank>/…"}')
        : null;

    case "meta.status":
    case "meta.config":
    case "meta.banks":
    case "meta.queue":
    case "meta.help":
    case "nothing":
      return null;
  }
}

/** `id` 与 target 叶子是同一份门牌的两种写法：同时出现时必须一致。 */
function conflictHint(action: ToolActionId, fields: FieldView, target: ResolvedTarget): HeuristicHint | null {
  if (target.kind !== "ok") return null;
  const leaf = leafId(target);
  if (leaf === null) return null;

  if (fields.id !== null && fields.id !== leaf) {
    return hintFor(
      "ambiguous_target",
      `target 里的 id「${leaf}」与参数 id「${fields.id}」不一致：两种门牌写法必须指向同一份资源。`,
      `{"action":"${action}","target":"${target.view.matched.path}"}`,
    );
  }

  if (action === "knowledge_base.page_create" || action === "mental_model.create") {
    const generated = GENERATED_ID_SEGMENT.test(leaf) || UUID_SEGMENT.test(leaf);
    if (generated) {
      const followup = action === "knowledge_base.page_create" ? "knowledge_base.page_update" : "mental_model.refresh";
      return hintFor(
        "ambiguous_target",
        `create 不能拿一个已存在的叶子「${leaf}」当新名称；如果是要改已存在对象，请用 ${followup}。`,
        followup === "knowledge_base.page_update"
          ? `{"action":"knowledge_base.page_update","target":"${target.view.matched.path}","refresh":true}`
          : `{"action":"${followup}","target":"${target.view.matched.path}"}`,
      );
    }
    if (fields.name !== null && fields.name !== leaf) {
      return hintFor(
        "ambiguous_target",
        `target 里的名称「${leaf}」与 name「${fields.name}」不一致：两个名称必须一致或只给一个。`,
        `{"action":"${action}","target":"<bank>","name":"${fields.name}","sourceQuery":"<取材问题>"}`,
      );
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// target 解析与库授权
// ─────────────────────────────────────────────────────────────

type ResolvedTarget =
  | { readonly kind: "none" }
  | { readonly kind: "ok"; readonly view: TargetView }
  | { readonly kind: "hint"; readonly hint: HeuristicHint };

interface TargetView {
  readonly raw: string;
  readonly matched: MatchedPath;
  /** `:bank` 段解析出的配置库；插件级路径为 null。 */
  readonly bank: BankConfig | null;
}

function resolveTarget(raw: string | undefined, policy: ToolPlanningPolicy, action: ToolActionId): ResolvedTarget {
  if (raw === undefined) return { kind: "none" };
  const matched = matchPath(raw);
  if (matched === null) return { kind: "hint", hint: unknownTargetHint(raw) };

  const bank = matched.bank === null ? null : policy.banks.find((candidate) => candidate.id === matched.bank) ?? null;
  if (matched.bank !== null && bank === null) {
    return { kind: "hint", hint: unknownBankHint(matched.bank, policy) };
  }

  const patterns = TARGET_PATTERNS[action];
  if (matched.bank !== null && patterns !== "any" && !patterns.includes(matched.route.pattern)) {
    return {
      kind: "hint",
      hint: hintFor(
        "ambiguous_target",
        `target「${raw}」指向 ${matched.route.pattern}，不是 ${action} 能用的叶子类型。`,
        `{"action":"${action}","target":"${expectedTargetExample(action, policy)}"}`,
      ),
    };
  }

  // `read` 可以读插件级地址；其余 bank 动作拿到插件地址就是错的叶子类型。
  if (matched.bank === null && action !== "read" && actionSpec(action).target === "bank") {
    return {
      kind: "hint",
      hint: hintFor(
        "ambiguous_target",
        `target「${raw}」是插件级地址，${action} 需要一个记忆库。`,
        `{"action":"${action}","target":"<bank>"}`,
      ),
    };
  }

  return { kind: "ok", view: { raw, matched, bank } };
}

/** 每种动作允许的 target 叶子类型；`any` 只给 `read`（任意已登记门牌）。 */
const TARGET_PATTERNS: Readonly<Record<ToolActionId, readonly string[] | "any">> = {
  recall: [":bank", ":bank/facts", ":bank/recall", ":bank/observations"],
  reflect: [":bank"],
  "knowledge_base.search": [":bank", ":bank/knowledge-base", ":bank/kb"],
  retain: [":bank", ":bank/documents", ":bank/documents/:doc"],
  "document.delete": [":bank", ":bank/documents", ":bank/documents/:doc"],
  "knowledge_base.tree": [":bank", ":bank/knowledge-base", ":bank/kb"],
  "mental_model.list": [":bank", ":bank/mental-models"],
  "operation.list": [":bank", ":bank/operations"],
  "knowledge_base.get": [":bank", ":bank/knowledge-base", ":bank/kb", ":bank/knowledge-base/pages/:id"],
  "knowledge_base.page_delete": [":bank", ":bank/knowledge-base", ":bank/kb", ":bank/knowledge-base/pages/:id"],
  "knowledge_base.page_create": [":bank", ":bank/knowledge-base", ":bank/kb", ":bank/knowledge-base/pages/:id"],
  "knowledge_base.folder_create": [":bank", ":bank/knowledge-base", ":bank/kb"],
  "knowledge_base.page_update": [":bank", ":bank/knowledge-base", ":bank/kb", ":bank/knowledge-base/pages/:id"],
  "mental_model.get": [":bank", ":bank/mental-models", ":bank/mental-models/:id"],
  "mental_model.refresh": [":bank", ":bank/mental-models", ":bank/mental-models/:id"],
  "mental_model.delete": [":bank", ":bank/mental-models", ":bank/mental-models/:id"],
  "mental_model.create": [":bank", ":bank/mental-models", ":bank/mental-models/:id"],
  "operation.get": [":bank", ":bank/operations", ":bank/operations/:id"],
  "operation.cancel": [":bank", ":bank/operations", ":bank/operations/:id"],
  read: "any",
  "meta.status": [],
  "meta.config": [],
  "meta.banks": [],
  "meta.queue": [],
  "meta.help": [],
  nothing: [],
};

function leafId(target: ResolvedTarget): string | null {
  if (target.kind !== "ok") return null;
  const { id, doc, n } = target.view.matched.params;
  return readString(id) ?? readString(doc) ?? readString(n);
}

interface BankSelection {
  readonly status: "ok";
  readonly bank: BankConfig | null;
  readonly banks: readonly BankConfig[];
  readonly explicitTarget: boolean;
}

type BankSelectionResult = BankSelection | { readonly status: "hint"; readonly hint: HeuristicHint };

function selectBanks(action: ToolActionId, target: ResolvedTarget, policy: ToolPlanningPolicy): BankSelectionResult {
  if (target.kind === "hint") return { status: "hint", hint: target.hint };

  if (target.kind === "ok" && target.view.bank !== null) {
    const bank = target.view.bank;
    const gate = writeGate(action, bank, true, policy.readOnly);
    if (gate !== null) return { status: "hint", hint: gate };
    if (action === "recall" && !bank.recall.enabled) {
      return {
        status: "hint",
        hint: hintFor(
          "recall_disabled",
          `库 ${bank.id} 的 recall.enabled=false，工具召回不会隐式开启它；显式浏览仍可读资源树。`,
          `read hindsight://${bank.id}`,
        ),
      };
    }
    return { status: "ok", bank, banks: [bank], explicitTarget: true };
  }

  if (action === "recall") return selectRecallBanks(policy);

  if (isWriteAction(action)) {
    const candidates = implicitWriteBanks(action, policy.banks);
    if (candidates.length !== 1) {
      return { status: "hint", hint: ambiguousWriteBankHint(action, candidates, policy.banks) };
    }
    const bank = candidates[0] as BankConfig;
    return { status: "ok", bank, banks: [bank], explicitTarget: false };
  }

  if (policy.banks.length !== 1) {
    return {
      status: "hint",
      hint: hintFor(
        "ambiguous_bank",
        policy.banks.length === 0
          ? "没有配置任何记忆库，这个动作无从派发。"
          : `${action} 需要恰好一个库，但当前有多个（${policy.banks.map((bank) => bank.id).join(", ")}）；direct 路径不会替你挑库。`,
        `{"action":"${action}","target":"<bank>"}`,
      ),
    };
  }
  const bank = policy.banks[0] as BankConfig;
  return { status: "ok", bank, banks: [bank], explicitTarget: false };
}

function selectRecallBanks(policy: ToolPlanningPolicy): BankSelectionResult {
  if (policy.recallMode === "off") {
    return {
      status: "hint",
      hint: hintFor("recall_disabled", "recallMode=off：工具召回与所有自动检索都已关闭；显式 reflect 仍可用。", '{"action":"reflect","target":"<bank>","query":"<问题>"}'),
    };
  }
  const eligible = policy.banks.filter((bank) => bank.recall.enabled);
  if (eligible.length === 0) {
    return {
      status: "hint",
      hint: hintFor(
        "recall_disabled",
        policy.banks.length === 0
          ? "没有配置记忆库，无法召回。"
          : "没有开启 recall.enabled 的记忆库：联邦召回不会隐式扫过被禁用的库。",
        "在配置里为要召回的库打开 recall.enabled，或显式指定一个开启的库。",
      ),
    };
  }
  return { status: "ok", bank: null, banks: eligible, explicitTarget: false };
}

/** 共享写入门禁：主会话、可写库、retain 接受新记忆、autoTarget 只给显式写入。 */
export function writeGate(
  action: ToolActionId,
  bank: BankConfig,
  explicitTarget: boolean,
  readOnly: boolean,
): HeuristicHint | null {
  if (!isWriteAction(action)) return null;
  if (readOnly) {
    return hintFor(
      "readonly_subagent_guard",
      `${action} 是写操作，当前会话处于只读子代理环境；写入必须在 main 会话里发生。`,
      "把结论与目标库交回 main 会话，由它发起这次写入。",
    );
  }
  if (bank.access !== "read-write") {
    return hintFor(
      "ambiguous_bank",
      `库 ${bank.id} 的 access=${bank.access}，写操作被拒绝；direct 路径不会再试别的库。`,
      `{"action":"${action}","target":"<可写 bank>"}`,
    );
  }
  if (action === "retain" && bank.retain.mode === "off") {
    return hintFor(
      "ambiguous_bank",
      `库 ${bank.id} 的 retain.mode=off，不接受新记忆。`,
      `{"action":"retain","target":"<接受写入的 bank>","content":"<正文>"}`,
    );
  }
  if (!explicitTarget && bank.retain.autoTarget === false) {
    return hintFor(
      "ambiguous_bank",
      `库 ${bank.id} 设置了 retain.autoTarget=false：只有原始调用方显式点名这个库才允许写入，分类器猜出来的库不算。`,
      `{"action":"${action}","target":"${bank.id}"${action === "retain" ? ',"content":"<正文>"' : ""}}`,
    );
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// 读门牌（read）
// ─────────────────────────────────────────────────────────────

function planRead(target: string, policy: ToolPlanningPolicy): ToolPlan {
  const resolved = resolveTarget(target, policy, "read");
  if (resolved.kind === "hint") return hintPlan(policy, resolved.hint, "read");
  return planReadWithView({ action: "read", target } as unknown as HindsightToolInput, resolved, policy);
}

function planReadWithView(input: HindsightToolInput, target: ResolvedTarget, policy: ToolPlanningPolicy): ToolPlan {
  if (target.kind !== "ok") {
    return hintPlan(
      policy,
      hintFor("ambiguous_target", "read 需要一个已登记的资源门牌。", '{"action":"read","target":"hindsight://<bank>/…"}'),
      "read",
    );
  }
  if (policy.readOnly && target.view.matched.route.scope === "main") {
    return hintPlan(
      policy,
      hintFor(
        "readonly_subagent_guard",
        `「${target.view.matched.path}」是 main 专属视图，只读子代理不能读。`,
        "在 main 会话里读这个门牌，或改读该库的公开视图。",
      ),
      "read",
    );
  }
  const bank = target.view.bank;
  return directPlan("read", input, target.view.raw, bank, bank === null ? [] : [bank], bank !== null, policy);
}

// ─────────────────────────────────────────────────────────────
// 自然语言：meta / 规范命令
// ─────────────────────────────────────────────────────────────

const EDGE = /^[\s,，.。、;；:：!！?？]+|[\s,，.。、;；:：!！?？]+$/g;

const META_INQUIRIES: ReadonlyArray<readonly [MetaActionId, RegExp]> = [
  [
    "meta.help",
    /^(?:hindsight\s*)?(?:help|usage|how\s+to\s+use(?:\s+(?:the\s+)?(?:hindsight\s+)?tool)?|how\s+do\s+i\s+use(?:\s+(?:the\s+)?(?:hindsight\s+)?tool)?|what\s+can\s+you\s+do|(?:hindsight\s*)?(?:工具)?(?:怎么用|如何使用|使用方法|使用说明|用法|调用格式|调用规范|帮助))$/i,
  ],
  ["meta.status", /^(?:hindsight\s*)?(?:status|health|health\s*check|运行状态|服务状态|连接状态|健康状态|状态|健康状况)$/i],
  [
    "meta.config",
    /^(?:hindsight\s*)?(?:config|configuration|show\s+(?:the\s+)?config(?:uration)?|view\s+(?:the\s+)?config(?:uration)?|(?:查看|显示|看看)(?:当前)?配置|配置是什么|配置是怎样的|当前配置)$/i,
  ],
  [
    "meta.banks",
    /^(?:hindsight\s*)?(?:banks|list\s+banks|show\s+banks|bank\s+list|(?:有哪些|列出|显示|查看)(?:所有)?(?:记忆)?库|(?:记忆)?库列表|(?:记忆)?库清单)$/i,
  ],
  [
    "meta.queue",
    /^(?:hindsight\s*)?(?:queue|local\s+queue|retry\s+queue|show\s+(?:the\s+)?queue|(?:查看|显示|看看)?(?:本地|重试)?队列(?:状态)?)$/i,
  ],
];

function metaActionFor(intent: string): MetaActionId | null {
  const text = intent.trim().replace(EDGE, "");
  for (const [action, pattern] of META_INQUIRIES) {
    if (pattern.test(text)) return action;
  }
  return null;
}

function planMeta(action: MetaActionId, policy: ToolPlanningPolicy): ToolPlan {
  return directPlan(action, { action } as unknown as HindsightToolInput, null, null, [], false, policy);
}

const CANONICAL_COMMAND = /^(recall|reflect|knowledge_base\.search)\b\s*[:：,，\-—]?\s*([\s\S]*)$/i;

interface CommandMatch {
  readonly action: "recall" | "reflect" | "knowledge_base.search";
  readonly remainder: string;
}

function commandFor(intent: string): CommandMatch | null {
  const match = CANONICAL_COMMAND.exec(intent.trim());
  if (match === null) return null;
  const action = (match[1] as string).toLowerCase() as CommandMatch["action"];
  return { action, remainder: (match[2] ?? "").trim() };
}

function planCommand(command: CommandMatch, target: string | undefined, policy: ToolPlanningPolicy): ToolPlan {
  if (command.remainder.length === 0) return missingQueryPlan(policy);
  const targetView = resolveTarget(target, policy, command.action);
  if (targetView.kind === "hint") return hintPlan(policy, targetView.hint, "read");
  const selection = selectBanks(command.action, targetView, policy);
  if (selection.status === "hint") return hintPlan(policy, selection.hint, "read");
  const input = { action: command.action, query: command.remainder } as unknown as HindsightToolInput;
  return directPlan(command.action, input, target ?? null, selection.bank, selection.banks, selection.explicitTarget, policy);
}

const RETRIEVAL_VERB =
  /^(?:please\s+|请\s*|帮我\s*|帮忙\s*)*(?:recall|search|look\s*up|find|retrieve|召回|回忆|查一下|查一查|查查|查询|搜索|搜一下|检索|找一下|找找)\s*(?:一下|下|看看|看下)?\s*[:：,，、\-—]?\s*$/i;

function isBareRetrievalVerb(intent: string): boolean {
  return RETRIEVAL_VERB.test(intent.trim());
}

function missingQueryPlan(policy: ToolPlanningPolicy): ToolPlan {
  return hintPlan(
    policy,
    hintFor(
      "unresolved_intent",
      "missing_query: 召回需要一个非空查询词；裸 recall 不会变成一次全域宽召回。",
      '{"action":"recall","query":"<要查的关键词或问题>"}',
    ),
    policy.recallMode === "subagent" ? "exec" : "read",
  );
}

// ─────────────────────────────────────────────────────────────
// 自然语言：完整门牌读意图
// ─────────────────────────────────────────────────────────────

const READ_VERB =
  /^(?:please\s+|请\s*|帮我\s*|帮忙\s*)*(?:read|show|cat|open|view|display|print|look\s+at|看一下|看看|读取|读一下|读读|打开|查看|显示|内容|是什么|讲什么)/i;
const HINDSIGHT_URL = /hindsight:\/\/[^\s"'<>]+/i;

function readIntentTarget(intent: string, target: string | undefined): string | null {
  const text = intent.trim();
  const urlInText = HINDSIGHT_URL.exec(text)?.[0] ?? null;
  const explicitUrl = target !== undefined && target.startsWith("hindsight://") ? target : null;
  if (urlInText === null && explicitUrl === null) return null;
  if (!READ_VERB.test(text)) return null;
  return urlInText ?? explicitUrl;
}

// ─────────────────────────────────────────────────────────────
// 自然语言：普通沉淀
// ─────────────────────────────────────────────────────────────

const QUERY_MARKER =
  /[?？]|^(?:查|找|搜|检索|回忆|看看|解释|总结|对比|比较|评估|综述|why|what|how|which|who|when|where|did|do\s+we|explain|summari[sz]e|compare)\b|(?:什么|为什么|怎么|如何|哪些|哪个|是否|有没有|多少)/i;

function looksLikeQueryIntent(text: string): boolean {
  return QUERY_MARKER.test(text.trim());
}

function planIntentRetain(input: LegacyIntentInput, target: string | undefined, policy: ToolPlanningPolicy): ToolPlan {
  const targetView = resolveTarget(target, policy, "retain");
  if (targetView.kind === "hint") return hintPlan(policy, targetView.hint, "exec");
  const selection = selectBanks("retain", targetView, policy);
  if (selection.status === "hint") return hintPlan(policy, selection.hint, "exec");
  // 四字段 legacy 形态保留 file-first：content 与 file 同时出现时，进入库的是文件。
  const fields: Readonly<Record<string, unknown>> = {
    action: "retain",
    ...(input.file !== undefined
      ? { file: input.file }
      : input.content !== undefined
        ? { content: input.content }
        : {}),
    ...(target !== undefined ? { target } : {}),
  };
  const plan = directPlan("retain", fields as unknown as HindsightToolInput, target ?? null, selection.bank, selection.banks, selection.explicitTarget, policy);
  return plan;
}

// ─────────────────────────────────────────────────────────────
// 自然语言：辨识得出的写操作 → 点名 explicit action 的提示
// ─────────────────────────────────────────────────────────────

interface MutationMatch {
  readonly action: ToolActionId;
  readonly label: string;
  readonly example: string;
  readonly effect: "exec";
  /** 原文里出现并列/串行标记：这类输入必须拆成独立调用。 */
  readonly compound: boolean;
}

interface MutationRule {
  readonly pattern: RegExp;
  readonly action: ToolActionId;
  readonly label: string;
  readonly example: string;
}

const COMPOUND = /[;；]|然后|接着|随后|再然后|\bthen\b|\bafter\s+that\b/i;

const MUTATION_RULES: readonly MutationRule[] = [
  {
    pattern: /(?:取消|撤销|终止|cancel)[^\n]{0,16}(?:任务|operation)|(?:任务|operation)[^\n]{0,12}(?:取消|撤销|cancel)/i,
    action: "operation.cancel",
    label: "取消异步任务",
    example: '{"action":"operation.cancel","target":"<bank>","id":"<任务 id>"}',
  },
  {
    pattern: /(?:删除|删掉|移除|delete|remove)[^\n]{0,12}(?:文档|document)|(?:文档|document)[^\n]{0,12}(?:删除|删掉|移除|delete|remove)/i,
    action: "document.delete",
    label: "删除文档",
    example: '{"action":"document.delete","target":"<bank>","id":"<文档 id>"}',
  },
  {
    pattern: /(?:删除|删掉|移除|delete|remove)[^\n]{0,12}(?:知识页|页面|旧页|page)|(?:知识页|页面|旧页)[^\n]{0,12}(?:删除|删掉|移除|delete|remove)/i,
    action: "knowledge_base.page_delete",
    label: "删除知识页",
    example: '{"action":"knowledge_base.page_delete","target":"<bank>","lookupName":"<页名>"}',
  },
  {
    pattern: /(?:新建|创建|建立|create|new)[^\n]{0,12}(?:文件夹|目录|folder)|(?:建|建一个|建个)[^\n]{0,8}(?:目录|文件夹)/i,
    action: "knowledge_base.folder_create",
    label: "新建文件夹",
    example: '{"action":"knowledge_base.folder_create","target":"<bank>","name":"<文件夹名>"}',
  },
  {
    pattern: /(?:新建|创建|建立|建一篇|建一页|写一篇|create|new)[^\n]{0,12}(?:知识页|页面|page)/i,
    action: "knowledge_base.page_create",
    label: "新建知识页",
    example: '{"action":"knowledge_base.page_create","target":"<bank>","name":"<标题>","sourceQuery":"<取材问题>"}',
  },
  {
    pattern: /(?:更新|修改|补充|改名|重命名|刷新|重建|重新生成|重新构建|重新归纳|rename|update|refresh|rebuild)[^\n]{0,12}(?:知识页|页面|page)|(?:知识页|页面)[^\n]{0,12}(?:更新|修改|补充|改名|重命名|刷新|重建|refresh)/i,
    action: "knowledge_base.page_update",
    label: "更新知识页",
    example: '{"action":"knowledge_base.page_update","target":"<bank>","lookupName":"<页名>","name":"<新标题>"}',
  },
  {
    pattern: /(?:新建|创建|建立|登记|建一个|create|new)[^\n]{0,16}(?:心智模型|mental\s*model)/i,
    action: "mental_model.create",
    label: "新建心智模型",
    example: '{"action":"mental_model.create","target":"<bank>","name":"<名称>","sourceQuery":"<取材问题>"}',
  },
  {
    pattern: /(?:刷新|重建|重新归纳|重新生成|refresh|rebuild)[^\n]{0,16}(?:心智模型|mental\s*model)|(?:心智模型)[^\n]{0,12}(?:刷新|重建|refresh)/i,
    action: "mental_model.refresh",
    label: "刷心智模型",
    example: '{"action":"mental_model.refresh","target":"<bank>","lookupName":"<模型名>"}',
  },
  {
    pattern: /(?:删除|删掉|注销|delete|remove)[^\n]{0,12}(?:心智模型|mental\s*model)/i,
    action: "mental_model.delete",
    label: "删除心智模型",
    example: '{"action":"mental_model.delete","target":"<bank>","lookupName":"<模型名>"}',
  },
  {
    pattern: /(?:保存|写入|存到|存入|记录|沉淀|收录|存档|记住|retain|save|store|remember)[^\n]{0,40}(?:记忆|库|bank|knowledge|vault)|(?:记忆|库|bank)[^\n]{0,20}(?:保存|写入|记录|沉淀|收录|存档|retain|save)/i,
    action: "retain",
    label: "沉淀正文",
    example: '{"action":"retain","target":"<bank>","content":"<正文>"}',
  },
];

const GENERIC_MUTATION =
  /^(?:please\s+|请\s*|帮我\s*|帮忙\s*|麻烦\s*)*(?:删除|删掉|移除|新建|创建|建立|更新|修改|补充|改名|重命名|刷新|重建|取消|撤销|回滚|保存|写入|存到|存入|记录|沉淀|收录|存档|记住|处理|调整|重构|实现|优化|改成|改一下|rename|delete|remove|create|update|refresh|rebuild|cancel|rollback|save|store|retain|implement|refactor|fix|make)/i;

/** 非 Hindsight 的改写请求（「帮我把这个函数改成异步的」）：不该被当成一次记忆召回。 */
const LOCAL_REWRITE = /^(?:please\s+|请\s*|帮我\s*|帮忙\s*|麻烦\s*)?(?:把|将)[\s\S]{0,30}(?:改成|改一下|修改|重构|实现|优化|fix|refactor|implement)/i;

const MEMORY_NOUN = /知识页|页面|知识库|文件夹|心智模型|模型|文档|任务|队列|记忆|库|bank|page|document|operation|mental\s*model|memory/i;

function detectMutation(intent: string): MutationMatch | null {
  const text = intent.trim();
  if (
    looksLikeQuestion(text) &&
    !/^(?:please\s+|请\s*|帮我\s*|帮忙\s*|麻烦\s*|能帮我|可以帮我|can\s+you|could\s+you|would\s+you)/i.test(text)
  ) {
    return null;
  }

  const compound = COMPOUND.test(text);
  for (const rule of MUTATION_RULES) {
    if (rule.pattern.test(text)) {
      return { action: rule.action, label: rule.label, example: rule.example, effect: "exec", compound };
    }
  }

  if (LOCAL_REWRITE.test(text) && !MEMORY_NOUN.test(text)) {
    return {
      action: "meta.help",
      label: "非 Hindsight 操作",
      example: '{"action":"meta.help"}',
      effect: "exec",
      compound,
    };
  }

  if (GENERIC_MUTATION.test(text) && MEMORY_NOUN.test(text)) {
    return {
      action: "meta.help",
      label: "未指定具体写入动作",
      example: '{"action":"retain","target":"<bank>","content":"<正文>"}',
      effect: "exec",
      compound,
    };
  }

  if (GENERIC_MUTATION.test(text)) {
    return {
      action: "meta.help",
      label: "非 Hindsight 操作",
      example: '{"action":"meta.help"}',
      effect: "exec",
      compound,
    };
  }

  return null;
}

function mutationHint(mutation: MutationMatch, policy: ToolPlanningPolicy, target: string | undefined): HeuristicHint {
  const example = withTarget(mutation.example, target);
  if (mutation.action === "meta.help") {
    return hintFor(
      "unresolved_intent",
      mutation.label === "非 Hindsight 操作"
        ? "这句话不是 Hindsight 的记忆/知识库操作；本工具不会把它改写成一次写入。可用动作见 meta.help。"
        : `${mutation.label}：direct 路由不从自然语言猜写入。要操作 Hindsight，请用显式 action；要查看用法，调用 {"action":"meta.help"}。`,
      example,
    );
  }
  return hintFor(
    "unresolved_intent",
    mutation.compound
      ? `这句话里有多件事（${mutation.label}）：单次 hindsight 调用只做一个动作，请拆成独立调用，例如 ${mutation.action}。`
      : `「${mutation.label}」是写操作（${mutation.action}）；direct 路由不会按话题相似度猜一次写入，请改用显式 action。`,
    example,
  );
}

/** 提示里的示例沿用调用方已经给出的 target，避免修复动作再多一次选择。 */
function withTarget(example: string, target: string | undefined): string {
  if (target === undefined || !example.includes('"target":"<bank>"')) return example;
  return example.replace('"target":"<bank>"', `"target":${JSON.stringify(target)}`);
}

function looksLikeQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (/[?？]\s*$/.test(trimmed)) return true;
  return /^(?:why|what|how|which|who|when|where|did|does|is|are|can|解释|为什么|为何|怎么|如何|什么|哪些|哪个|哪次|是否|有没有|多少|谁|何时|哪里)/i.test(trimmed);
}

// ─────────────────────────────────────────────────────────────
// 自然语言：自由召回
// ─────────────────────────────────────────────────────────────

function planFreeRecall(intent: string, target: string | undefined, policy: ToolPlanningPolicy): ToolPlan {
  const text = intent.trim();
  if (text.length === 0) {
    return hintPlan(
      policy,
      hintFor("unresolved_intent", "intent 不能为空：要么给 action，要么给一句要查的记忆问题。", '{"action":"recall","query":"<问题>"}'),
      "read",
    );
  }
  const targetView = resolveTarget(target, policy, "recall");
  if (targetView.kind === "hint") return hintPlan(policy, targetView.hint, "read");
  const selection = selectBanks("recall", targetView, policy);
  if (selection.status === "hint") return hintPlan(policy, selection.hint, "read");
  const input = { action: "recall", query: text } as unknown as HindsightToolInput;
  return directPlan("recall", input, target ?? null, selection.bank, selection.banks, selection.explicitTarget, policy);
}

// ─────────────────────────────────────────────────────────────
// 诊断文案
// ─────────────────────────────────────────────────────────────

function ambiguousTargetHint(target: string, policy: ToolPlanningPolicy): HeuristicHint {
  const banks = policy.banks.map((bank) => bank.id);
  return hintFor(
    "ambiguous_target",
    `target「${target}」不是一个可识别的记忆门牌。${banks.length === 0 ? "当前没有配置记忆库。" : `可用短名：${banks.join(", ")}。`}`,
    banks.length === 0 ? "先在配置里登记记忆库。" : `{"action":"recall","target":"${banks[0]}","query":"<问题>"}`,
  );
}

function unknownTargetHint(raw: string): HeuristicHint {
  return hintFor(
    "ambiguous_target",
    `target「${raw}」不是已登记的资源路径。`,
    '{"action":"read","target":"hindsight://<bank>/…"}',
  );
}

function unknownBankHint(name: string, policy: ToolPlanningPolicy): HeuristicHint {
  const banks = policy.banks.map((bank) => bank.id);
  return hintFor(
    "ambiguous_target",
    `target 里的库「${name}」不在配置里。${banks.length === 0 ? "当前没有配置记忆库。" : `可用短名：${banks.join(", ")}。`}`,
    banks.length === 0 ? "先在配置里登记记忆库。" : `{"action":"recall","target":"${banks[0]}","query":"<问题>"}`,
  );
}

function ambiguousWriteBankHint(action: ToolActionId, candidates: readonly BankConfig[], all: readonly BankConfig[]): HeuristicHint {
  if (all.length === 0) {
    return hintFor("ambiguous_bank", "没有配置任何记忆库，写操作无处落地。", "先在配置里登记一个可写记忆库。");
  }
  if (candidates.length === 0) {
    return hintFor(
      "ambiguous_bank",
      `${action} 没有候选库：配置里的库（${all.map((bank) => bank.id).join(", ")}）要么只读，要么 retain.mode=off，要么声明了 autoTarget:false（需要显式 target）。`,
      `{"action":"${action}","target":"<可写 bank>","content":"<正文>"}`,
    );
  }
  return hintFor(
    "ambiguous_bank",
    `有多个可写库（${candidates.map((bank) => bank.id).join(", ")}）都能接这次 ${action}；direct 路径不会按主题替你挑库。`,
    `{"action":"${action}","target":"${candidates[0]?.id ?? "<bank>"}"${action === "retain" ? ',"content":"<正文>"' : ""}}`,
  );
}

const GENERATED_ID_SEGMENT = /^(?:kp|mm|op|doc)-/i;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function expectedTargetExample(action: ToolActionId, policy: ToolPlanningPolicy): string {
  const bank = policy.banks[0]?.id ?? "<bank>";
  switch (action) {
    case "knowledge_base.get":
    case "knowledge_base.page_delete":
    case "knowledge_base.page_update":
      return `hindsight://${bank}/knowledge-base/pages/<页 id>`;
    case "mental_model.get":
    case "mental_model.refresh":
    case "mental_model.delete":
      return `hindsight://${bank}/mental-models/<模型 id>`;
    case "operation.get":
    case "operation.cancel":
      return `hindsight://${bank}/operations/<任务 id>`;
    case "document.delete":
    case "retain":
      return `hindsight://${bank}/documents/<文档 id>`;
    default:
      return `hindsight://${bank}`;
  }
}
