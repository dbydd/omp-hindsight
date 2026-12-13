/**
 * 执行层：把锁定的动作发到 Hindsight，并把结果收成回执或提示。
 *
 * 回执只有一种形状（`RECEIPT_TEMPLATES` 的三个 kind），成功必须有可寻址门牌；
 * 失败必须给诊断 + 可直接照抄的下一步（`HINT_TEMPLATES`），绝不把原始错误码
 * 直接抛给 agent（INV-13）。唯一的例外是未知异常：那是缺陷，照原样抛出。
 */

import {
  HindsightRequestError,
  HindsightUnavailableError,
  type HindsightHttpClient,
  type KnowledgeNodePatch,
  type RetainItem,
} from "./client.ts";
import { inputAsStep, decomposeInput, type DecomposedStep, type DecomposerPort } from "./decomposer.ts";
import {
  hintFor,
  isAdapterAction,
  isEngineAction,
  isWriteAction,
  planToolInput,
  planningPolicy,
  writeGate,
  type DirectToolPlan,
  type EngineActionId,
  type HintScenario,
  type ToolPlan,
  type ToolPlanningPolicy,
} from "./direct.ts";
import {
  decideAction,
  decideCardinality,
  type ExecutionEnv,
  type JudgeLimits,
  type JudgeOverrides,
  type JudgePort,
  type UnresolvedReason,
} from "./judge.ts";
import { t } from "./i18n.ts";
import { buildPath, matchPath } from "./paths.ts";
import type { RetryQueue } from "./queue.ts";
import {
  assembleDirectSlots,
  assembleSlots,
  directSlotFields,
  type ActionParams,
  type ActionSlots,
  type KnowledgePageUpdateParams,
  type NameLookupPort,
  type PayloadLoader,
  type RetainParams,
  type SlotExtractionPort,
  type SlotAssembly,
} from "./slots.ts";
import type {
  BankConfig,
  HeuristicHint,
  HindsightConfig,
  HindsightToolInput,
  InternalPath,
  KnowledgePageReceipt,
  LegacyIntentInput,
  RecallFact,
  RecallReceipt,
  Receipt,
  RetainReceipt,
  RoutingMode,
  ToolActionId,
} from "./types.ts";

// ─────────────────────────────────────────────────────────────
// 动作 → 参数：mapped 联合，switch 能按动作把参数收窄成对应形状
// ─────────────────────────────────────────────────────────────

type ActionCall = {
  readonly [Action in EngineActionId]: { readonly action: Action; readonly params: ActionSlots[Action] };
}[EngineActionId];

export interface ExecuteOptions {
  /** 资源树与回执里用的 bank 短名；缺省与 `bankId` 相同。 */
  readonly resourceBank?: string;
  /** 远端不可达时 retain 落到哪里。 */
  readonly queue?: RetryQueue;
}

export interface ActionSuccess {
  readonly status: "ok";
  readonly action: ToolActionId;
  /** bank 短名（资源树第一段）；nothing 为空串。 */
  readonly bank: string;
  /** 执行完还能持久寻址的门牌。 */
  readonly paths: readonly InternalPath[];
  readonly receipt: Receipt | null;
  /** 没有持久门牌的产物（reflect 的综合结论）随回执返回。 */
  readonly content: string | null;
}

export type ActionOutcome = ActionSuccess | { readonly status: "hint"; readonly hint: HeuristicHint };

export async function executeAction(
  action: EngineActionId,
  bankId: string,
  params: unknown,
  client: HindsightHttpClient,
  options: ExecuteOptions = {},
): Promise<ActionOutcome> {
  if (params === undefined) throw new Error(t("ops.missing_params", { action }));
  // assembleSlots 是参数的唯一生产者，动作与形状在它那里成对产生；这里把这
  // 一对断言回联合类型，之后 switch 就能按动作收窄到具体参数形状。
  const call = { action, params } as ActionCall;
  const resourceBank = options.resourceBank ?? bankId;
  try {
    return await runAction(call, bankId, resourceBank, client);
  } catch (error) {
    return await failure(call, bankId, error, options);
  }
}

async function runAction(
  call: ActionCall,
  bankId: string,
  resourceBank: string,
  client: HindsightHttpClient,
): Promise<ActionOutcome> {
  switch (call.action) {
    case "nothing":
      return ok("nothing", resourceBank);

    case "recall": {
      const response = await client.recall(bankId, call.params.query, {
        maxTokens: call.params.maxTokens ?? undefined,
      });
      const facts: RecallFact[] = response.results.map((result) => ({
        id: result.id,
        text: result.text,
        type: result.type ?? null,
        path: buildPath(":bank/facts/:id", { bank: resourceBank, id: result.id }),
      }));
      const chunkPaths = chunkPathsFor(response.results, resourceBank);
      const receipt: RecallReceipt = {
        kind: "recall",
        bank: resourceBank,
        matchCount: facts.length,
        facts,
        chunkPaths,
      };
      return ok("recall", resourceBank, { receipt, paths: [...facts.map((fact) => fact.path), ...chunkPaths] });
    }

    case "reflect": {
      const response = await client.reflect(bankId, call.params.query, { includeFacts: true });
      const paths = (response.based_on?.memories ?? []).flatMap((memory) =>
        typeof memory.id === "string" && memory.id.length > 0
          ? [buildPath(":bank/facts/:id", { bank: resourceBank, id: memory.id })]
          : [],
      );
      return ok("reflect", resourceBank, { paths, content: response.text });
    }

    case "retain": {
      const response = await client.retain(bankId, retainItem(call.params), { async: true });
      const operationId = response.operation_id ?? response.operation_ids?.[0] ?? "";
      const resourcePath =
        operationId.length > 0
          ? buildPath(":bank/operations/:id", { bank: resourceBank, id: operationId })
          : call.params.documentId === null
            ? buildPath(":bank/documents", { bank: resourceBank })
            : buildPath(":bank/documents/:doc", { bank: resourceBank, doc: call.params.documentId });
      const receipt: RetainReceipt = {
        kind: "retain",
        bank: resourceBank,
        payloadKind: call.params.payloadKind,
        operationId,
        resourcePath,
      };
      return ok("retain", resourceBank, { receipt, paths: [resourcePath] });
    }

    case "document.delete":
      await client.deleteDocument(bankId, call.params.documentId);
      return ok("document.delete", resourceBank, {
        paths: [buildPath(":bank/documents", { bank: resourceBank })],
        content: t("ops.document_deleted", { id: call.params.documentId }),
      });

    case "knowledge_base.tree":
      await client.getKnowledgeBaseTree(bankId);
      return ok("knowledge_base.tree", resourceBank, {
        paths: [buildPath(":bank/knowledge-base", { bank: resourceBank })],
      });

    case "knowledge_base.search": {
      const response = await client.searchKnowledgeBase(bankId, call.params.query);
      const paths = response.results.map((result) =>
        buildPath(":bank/knowledge-base/pages/:id", { bank: resourceBank, id: result.id }),
      );
      return ok("knowledge_base.search", resourceBank, { paths });
    }

    case "knowledge_base.get": {
      const page = await client.getKnowledgePage(bankId, call.params.pageId);
      return ok("knowledge_base.get", resourceBank, {
        paths: [buildPath(":bank/knowledge-base/pages/:id", { bank: resourceBank, id: page.id })],
      });
    }

    case "knowledge_base.page_create": {
      const response = await client.createKnowledgePage(bankId, {
        name: call.params.name,
        sourceQuery: call.params.sourceQuery,
        parentId: call.params.parentId ?? undefined,
        tags: [...call.params.tags],
        // 手工建库的 bank 没有 observation：只按默认的世界事实取材，冷启动页面会是空的。
        // 三类事实全取、每次整篇重生，页面内容才能跟上后续写入。
        trigger: { factTypes: ["world", "experience", "observation"], mode: "full" },
      });
      const pagePath = buildPath(":bank/knowledge-base/pages/:id", {
        bank: resourceBank,
        id: response.page_id,
      });
      const operationId = response.operation_id ?? "";
      const receipt: KnowledgePageReceipt = {
        kind: "knowledge_page",
        bank: resourceBank,
        pagePath,
        sourceQuery: call.params.sourceQuery,
        tags: [...call.params.tags],
        operationId,
      };
      const paths =
        operationId.length === 0
          ? [pagePath]
          : [pagePath, buildPath(":bank/operations/:id", { bank: resourceBank, id: operationId })];
      return ok("knowledge_base.page_create", resourceBank, { receipt, paths });
    }

    case "knowledge_base.page_update": {
      const patch = patchFor(call.params);
      const hasPatch = Object.keys(patch).length > 0;
      // 刷新目标先解析再改节点：解析失败时请求整体不落地，不留「标题改了但没重建」的半套状态。
      const mentalModelId = call.params.refresh
        ? await backingMentalModelId(client, bankId, call.params.nodeId)
        : null;
      if (call.params.refresh && mentalModelId === null) {
        return hinted("not_found", t("ops.page_refresh_not_found", { id: call.params.nodeId }));
      }
      const node = hasPatch ? await client.updateKnowledgeNode(bankId, call.params.nodeId, patch) : null;
      if (mentalModelId !== null) await client.refreshMentalModel(bankId, mentalModelId);
      const pagePath = buildPath(":bank/knowledge-base/pages/:id", {
        bank: resourceBank,
        id: node?.id ?? call.params.nodeId,
      });
      const paths =
        node !== null && node.kind === "folder"
          ? [buildPath(":bank/knowledge-base", { bank: resourceBank })]
          : [pagePath];
      return ok("knowledge_base.page_update", resourceBank, { paths });
    }

    case "knowledge_base.page_delete":
      await client.deleteKnowledgeNode(bankId, call.params.pageId);
      return ok("knowledge_base.page_delete", resourceBank, {
        paths: [buildPath(":bank/knowledge-base", { bank: resourceBank })],
      });

    case "knowledge_base.folder_create":
      await client.createKnowledgeFolder(bankId, {
        name: call.params.name,
        parentId: call.params.parentId ?? undefined,
      });
      return ok("knowledge_base.folder_create", resourceBank, {
        paths: [buildPath(":bank/knowledge-base", { bank: resourceBank })],
      });

    case "mental_model.list":
      await client.listMentalModels(bankId);
      return ok("mental_model.list", resourceBank, {
        paths: [buildPath(":bank/mental-models", { bank: resourceBank })],
      });

    case "mental_model.get": {
      const model = await client.getMentalModel(bankId, call.params.mentalModelId);
      return ok("mental_model.get", resourceBank, {
        paths: [buildPath(":bank/mental-models/:id", { bank: resourceBank, id: model.id })],
      });
    }

    case "mental_model.create": {
      const response = await client.createMentalModel(bankId, {
        name: call.params.name,
        sourceQuery: call.params.sourceQuery,
        tags: [...call.params.tags],
      });
      const modelId = response.mental_model_id ?? null;
      const paths: InternalPath[] = [
        modelId === null
          ? buildPath(":bank/mental-models", { bank: resourceBank })
          : buildPath(":bank/mental-models/:id", { bank: resourceBank, id: modelId }),
      ];
      if (response.operation_id !== null && response.operation_id !== undefined) {
        paths.push(buildPath(":bank/operations/:id", { bank: resourceBank, id: response.operation_id }));
      }
      return ok("mental_model.create", resourceBank, { paths });
    }

    case "mental_model.refresh":
      await client.refreshMentalModel(bankId, call.params.mentalModelId);
      return ok("mental_model.refresh", resourceBank, {
        paths: [buildPath(":bank/mental-models/:id", { bank: resourceBank, id: call.params.mentalModelId })],
      });

    case "mental_model.delete":
      await client.deleteMentalModel(bankId, call.params.mentalModelId);
      return ok("mental_model.delete", resourceBank, {
        paths: [buildPath(":bank/mental-models", { bank: resourceBank })],
      });

    case "operation.list":
      await client.listOperations(bankId);
      return ok("operation.list", resourceBank, { paths: [buildPath(":bank/operations", { bank: resourceBank })] });

    case "operation.get": {
      const operation = await client.getOperation(bankId, call.params.operationId);
      return ok("operation.get", resourceBank, {
        paths: [buildPath(":bank/operations/:id", { bank: resourceBank, id: operation.operation_id })],
      });
    }

    case "operation.cancel": {
      const operationId = call.params.operationId;
      const operation = await client.getOperation(bankId, operationId);
      if (operation.status === "not_found") {
        return hinted("not_found", t("ops.operation_not_found", { id: operationId }));
      }
      if (operation.status === "completed") {
        return await undoCompletedOperation(client, bankId, resourceBank, operationId, operation.operation_type ?? "");
      }
      if (operation.status === "failed" || operation.status === "cancelled") {
        return hinted(
          "unresolved_intent",
          t("ops.operation_finished", { id: operationId, status: operation.status }),
        );
      }
      let result;
      try {
        result = await client.cancelOperation(bankId, operationId);
      } catch (error) {
        // 读取与取消之间任务跑完了：服务端拒绝取消，但回滚仍然有意义。
        if (error instanceof HindsightRequestError && error.statusCode === 409) {
          return await undoCompletedOperation(client, bankId, resourceBank, operationId, operation.operation_type ?? "");
        }
        throw error;
      }
      if (!result.success) {
        return hinted(
          "unresolved_intent",
          t("ops.cancel_failed", { id: operationId, message: result.message }),
        );
      }
      return ok("operation.cancel", resourceBank, {
        paths: [buildPath(":bank/operations/:id", { bank: resourceBank, id: operationId })],
        content: t("ops.cancelled", { id: operationId }),
      });
    }

    default: {
      // 适配层动作（read/meta）不该进入 HTTP 执行器；走到这里说明派发层排错了。
      const unhandled: never = call;
      throw new Error(t("ops.unhandled_adapter", { action: JSON.stringify(unhandled) }));
    }
  }
}

/**
 * 已完成任务的回滚不是「取消」：服务端拒绝取消终态任务，能做的是删掉它写出的文档。
 * 文档 id 从任务响应里收集（父任务、子任务与提交载荷都可能带）。
 */
async function undoCompletedOperation(
  client: HindsightHttpClient,
  bankId: string,
  resourceBank: string,
  operationId: string,
  operationType: string,
): Promise<ActionOutcome> {
  // 只回滚 retain 类任务：导出、刷新等任务的载荷里也可能出现文档 id，照着删会误删。
  if (!operationType.includes("retain")) {
    return hinted(
      "unresolved_intent",
      t("ops.undo_not_retain", {
        id: operationId,
        type: operationType.length === 0 ? t("ops.unknown_type") : operationType,
      }),
    );
  }
  const documentIds = await client.operationDocumentIds(bankId, operationId);
  if (documentIds.length === 0) {
    return hinted(
      "unresolved_intent",
      t("ops.undo_no_documents", { id: operationId, bank: resourceBank }),
    );
  }
  const deleted: string[] = [];
  const missing: string[] = [];
  for (const documentId of documentIds) {
    try {
      await client.deleteDocument(bankId, documentId);
      deleted.push(documentId);
    } catch (error) {
      // 已经不在库里等同于删过：回滚要幂等，重试一次不该报错。
      if (error instanceof HindsightRequestError && error.statusCode === 404) {
        missing.push(documentId);
        continue;
      }
      throw error;
    }
  }
  if (deleted.length === 0) {
    return hinted(
      "not_found",
      t("ops.undo_all_missing", { id: operationId, documents: missing.join(", ") }),
    );
  }
  const rest =
    missing.length === 0 ? "" : t("ops.undo_some_missing", { documents: missing.join(", ") });
  return ok("operation.cancel", resourceBank, {
    paths: [buildPath(":bank/documents", { bank: resourceBank })],
    content: t("ops.undo_deleted", {
      id: operationId,
      documents: deleted.join(", "),
      rest,
    }),
  });
}

/** 树节点递归形状：只需要 id、类型与支撑它的心智模型 id。 */
interface KnowledgeTreeNode {
  readonly id: string;
  readonly mental_model_id?: string | null;
  readonly children?: readonly KnowledgeTreeNode[];
}

/**
 * 知识页的支撑心智模型 id 只出现在树节点上：`getKnowledgePage` 的响应没有这一项，
 * 搜索响应有但要先知道查询词。树是唯一能按节点 id 直接查到的映射，缺了就如实报不可刷新。
 */
export async function backingMentalModelId(
  client: HindsightHttpClient,
  bankId: string,
  nodeId: string,
): Promise<string | null> {
  const tree = await client.getKnowledgeBaseTree(bankId);
  return findMentalModelId(tree.roots, nodeId);
}

function findMentalModelId(nodes: readonly KnowledgeTreeNode[], nodeId: string): string | null {
  for (const node of nodes) {
    if (node.id === nodeId) return node.mental_model_id ?? null;
    const nested = findMentalModelId(node.children ?? [], nodeId);
    if (nested !== null) return nested;
  }
  return null;
}

async function failure(
  call: ActionCall,
  bankId: string,
  error: unknown,
  options: ExecuteOptions,
): Promise<ActionOutcome> {
  if (error instanceof HindsightUnavailableError) {
    if (call.action === "retain" && options.queue !== undefined) {
      const queue = options.queue;
      try {
        const entry = await queue.enqueue(bankId, retainItem(call.params), { lastError: error.message });
        return hinted(
          "offline_queued",
          t("ops.offline_queued", {
            path: `${queue.pendingPath}/${entry.id}.json`,
            message: error.message,
          }),
        );
      } catch (queueError) {
        return hinted(
          "offline_queued",
          t("ops.offline_queue_failed", { message: messageOf(queueError) }),
        );
      }
    }
    return hinted("offline_queued", t("ops.offline_not_submitted", { message: error.message }));
  }
  if (error instanceof HindsightRequestError) {
    if (error.statusCode === 404) return hinted("not_found", error.message);
    return hinted("unresolved_intent", t("ops.request_rejected", { message: error.message }));
  }
  throw error;
}

// ─────────────────────────────────────────────────────────────
// 入口编排
// ─────────────────────────────────────────────────────────────

export interface ToolPorts {
  /** 解构通道：adapter 接到 `decomposerRole`。 */
  readonly decompose?: DecomposerPort;
  /** 槽位提取器：adapter 接到会话主模型或廉价小模型。 */
  readonly extractSlots?: SlotExtractionPort;
  /** 名称 → 远端 id：指令里只写了资产名时由它兜底。 */
  readonly nameLookup?: NameLookupPort;
  /** retain 载荷读取器：缺省由 slots 自己读本地文件。 */
  readonly loadPayload?: PayloadLoader;
  /** 离线重试队列：不给则 retain 失败只报提示，不入队。 */
  readonly queue?: RetryQueue;
  /** 判定题目与判据覆盖：供微调与测试注入。 */
  readonly judgeOverrides?: JudgeOverrides;
  /**
   * 召回协调器：插件装配总会提供。direct 召回传完整合规库列表（显式 target 时是单例），
   * legacy 判定出的一步只传被判定的那个库。缺省时保留 standalone 的单库 HTTP recall。
   */
  readonly onRecall?: (query: string, banks: readonly BankConfig[], explicitTarget: boolean) => Promise<ActionOutcome>;
  /** 审批时捕获的策略快照；执行必须用同一份，代际变了就是 policy_changed。 */
  readonly policy?: ToolPlanningPolicy;
  /** 路由模式覆盖：缺省取 `config.routingMode`。 */
  readonly routingMode?: RoutingMode;
  /** 审批阶段已经算好的计划：执行复用它，而不是重新猜一次。 */
  readonly plan?: ToolPlan;
  /**
   * 适配层动作（`read` 与 meta.*）的派发口：资源视图与运行态只有 adapter 知道。
   * 缺省时收到适配层动作会直接报错——那是装配错误，不是用户输入问题。
   */
  readonly dispatch?: (plan: DirectToolPlan) => Promise<ActionOutcome>;
}

/** 单步失败：多步请求里一步失败不该抹掉其余步骤的结果。 */
export interface StepFailure {
  /** 1 起算的步骤序号。 */
  readonly index: number;
  readonly label: string;
  readonly diagnosis: string;
  readonly suggestedAction: string;
  /** 失败归因；零完成时用它还原成一条 hint。 */
  readonly scenario: string;
}

export type ToolOutcome =
  | {
      readonly status: "ok";
      readonly actions: readonly ActionSuccess[];
      /** 执行过的步骤全成功时为空数组。 */
      readonly failures: readonly StepFailure[];
    }
  | {
      readonly status: "hint";
      readonly hint: HeuristicHint;
      /** 多步请求里已经执行完的步骤：失败提示不能把已发生的写入说成没发生。 */
      readonly completed: readonly ActionSuccess[];
    };

export async function executeToolInput(
  input: HindsightToolInput,
  config: HindsightConfig,
  client: HindsightHttpClient,
  judgePort: JudgePort | undefined,
  env: ExecutionEnv,
  ports: ToolPorts = {},
): Promise<ToolOutcome> {
  const plan = ports.plan ?? planToolInput(input, ports.routingMode ?? config.routingMode, ports.policy ?? planningPolicy(config, env.isReadonly));
  // 执行沿用计划里捕获的策略快照；只有调用方显式给出新快照时才比较代际。
  const policy = ports.policy ?? plan.policy;

  const stale = stalePlanHint(plan, policy);
  if (stale !== null) return hintOutcome(stale);

  switch (plan.kind) {
    case "hint":
      return hintOutcome(plan.hint);
    case "direct":
      return await executeDirect(plan, client, env, ports);
    case "legacy": {
      if (judgePort === undefined) {
        return hintOutcome(
          hintFor("unresolved_intent", t("ops.legacy_not_wired"), t("ops.suggest.recall")),
        );
      }
      return await executeLegacy(plan.input, config, client, judgePort, env, ports, plan.policy);
    }
  }
}

/** 计划生成后策略被换掉（配置换代/库消失）时，副作用之前先拒绝。 */
function stalePlanHint(plan: ToolPlan, policy: ToolPlanningPolicy): HeuristicHint | null {
  if (plan.generation !== policy.generation) {
    return hintFor(
      "policy_changed",
      t("ops.stale_generation", { plan: plan.generation, current: policy.generation }),
      '{"action":"meta.status"}',
    );
  }
  if (plan.kind === "direct" && plan.bank !== null) {
    const alive = policy.banks.some((bank) => bank.id === plan.bank?.id && bank.bankId === plan.bank?.bankId);
    if (!alive) {
      return hintFor(
        "policy_changed",
        t("ops.stale_bank", { bank: plan.bank.id }),
        '{"action":"meta.banks"}',
      );
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// direct：显式动作与确定性自然语言
// ─────────────────────────────────────────────────────────────

async function executeDirect(
  plan: DirectToolPlan,
  client: HindsightHttpClient,
  env: ExecutionEnv,
  ports: ToolPorts,
): Promise<ToolOutcome> {
  // 效果门禁在副作用之前再确认一次：只读子代理、目标库可写性与 autoTarget 授权。
  if (env.isReadonly && isWriteAction(plan.action)) {
    return hintOutcome(
      hintFor(
        "readonly_subagent_guard",
        t("ops.readonly_write", { action: plan.action }),
        t("ops.suggest.hand_back"),
      ),
    );
  }
  if (plan.bank !== null) {
    const gate = writeGate(plan.action, plan.bank, plan.explicitTarget, env.isReadonly);
    if (gate !== null) return hintOutcome(gate);
  }

  if (plan.action === "recall") return await executeDirectRecall(plan, client, ports);

  if (isAdapterAction(plan.action)) {
    if (ports.dispatch === undefined) {
      throw new Error(t("ops.dispatch_required", { action: plan.action }));
    }
    const outcome = await ports.dispatch(plan);
    return outcome.status === "ok" ? { status: "ok", actions: [outcome], failures: [] } : hintOutcome(outcome.hint);
  }

  const assembly = await assembleDirectSlots(plan.action, directSlotFields(plan.input), plan.bank, {
    target: plan.target,
    ...(ports.nameLookup === undefined ? {} : { nameLookup: ports.nameLookup }),
    ...(ports.loadPayload === undefined ? {} : { payloadLoader: ports.loadPayload }),
  });
  if (assembly.status === "incomplete") {
    const scenario = assembly.hintScenario ?? "unresolved_intent";
    return hintOutcome(
      hintFor(
        scenario,
        t("ops.missing_slots", {
          action: plan.action,
          missing: assembly.missing.join(t("ops.list_separator")),
          reason: assembly.reason,
        }),
      ),
    );
  }

  // 到这里 action 必然是引擎动作：read/meta 已经在上面的适配层分支派发。
  if (!isEngineAction(plan.action)) {
    throw new Error(t("ops.unhandled_action", { action: plan.action }));
  }
  const outcome = await executeAction(plan.action, plan.bank?.bankId ?? "", assembly.params, client, {
    resourceBank: plan.bank?.id,
    queue: ports.queue,
  });
  return outcome.status === "ok" ? { status: "ok", actions: [outcome], failures: [] } : hintOutcome(outcome.hint);
}

async function executeDirectRecall(
  plan: DirectToolPlan,
  client: HindsightHttpClient,
  ports: ToolPorts,
): Promise<ToolOutcome> {
  if (plan.policy.recallMode === "off") {
    return hintOutcome(
      hintFor("recall_disabled", t("direct.recall_mode_off"), t("direct.suggest.reflect")),
    );
  }
  const query = directSlotFields(plan.input).query?.trim() ?? "";
  if (query.length === 0) {
    return hintOutcome(
      hintFor("unresolved_intent", t("ops.missing_query"), t("ops.suggest.recall")),
    );
  }
  if (plan.banks.length === 0) {
    return hintOutcome(
      hintFor("recall_disabled", t("ops.no_recall_banks"), t("ops.suggest.enable_recall")),
    );
  }

  if (ports.onRecall !== undefined) {
    const outcome = await ports.onRecall(query, plan.banks, plan.explicitTarget);
    return outcome.status === "ok" ? { status: "ok", actions: [outcome], failures: [] } : hintOutcome(outcome.hint);
  }

  // Standalone 调用没有协调器：保留旧的单库 HTTP recall，多库联邦请求明确拒绝。
  if (plan.banks.length !== 1) {
    return hintOutcome(
      hintFor(
        "ambiguous_target",
        t("ops.standalone_multi_bank", {
          count: plan.banks.length,
          banks: plan.banks.map((bank) => bank.id).join(", "),
        }),
        t("ops.suggest.recall_bank", {
          bank: plan.banks[0]?.id ?? "<bank>",
          query,
        }),
      ),
    );
  }
  const bank = plan.banks[0] as BankConfig;
  const outcome = await executeAction(
    "recall",
    bank.bankId,
    { query, maxTokens: bank.recall.maxTokens },
    client,
    { resourceBank: bank.id, queue: ports.queue },
  );
  return outcome.status === "ok" ? { status: "ok", actions: [outcome], failures: [] } : hintOutcome(outcome.hint);
}

// ─────────────────────────────────────────────────────────────
// legacy：judge 判定 + 解构 + 槽位
// ─────────────────────────────────────────────────────────────

async function executeLegacy(
  input: LegacyIntentInput,
  config: HindsightConfig,
  client: HindsightHttpClient,
  judgePort: JudgePort,
  env: ExecutionEnv,
  ports: ToolPorts,
  policy: ToolPlanningPolicy,
): Promise<ToolOutcome> {
  const gate = inputAsStep(input);
  const limits: JudgeLimits = { ambiguousConfidence: config.judgeAmbiguousConfidence };
  const cardinality = await decideCardinality(gate, config.banks, env, judgePort, ports.judgeOverrides, limits);
  const steps = cardinality.composite ? await decomposeInput(input, ports.decompose) : [gate];

  // 显式授权只来自原始调用方的 target；分类器/解构器给出的 target 不构成 autoTarget 的显式同意。
  const callerTarget = input.target ?? null;
  const callerBank = callerTarget === null ? null : bankKeyOf(callerTarget, config.banks);

  const actions: ActionSuccess[] = [];
  const failures: StepFailure[] = [];
  for (const [index, step] of steps.entries()) {
    const label = t("ops.step_label", { index: index + 1, command: step.command });
    const fail = (guidance: HeuristicHint): void => {
      failures.push({
        index: index + 1,
        label,
        diagnosis: guidance.diagnosis,
        suggestedAction: guidance.suggestedAction,
        scenario: guidance.scenario,
      });
    };

    const decision = await decideAction(step, config.banks, env, judgePort, ports.judgeOverrides, limits);
    if (decision.status === "unresolved") {
      fail(
        hintFor(
          decision.reason,
          t("ops.step_diagnosis", {
            label,
            reason: describeUnresolved(decision.reason, config.banks),
          }),
        ),
      );
      continue;
    }
    if (env.isReadonly && isWriteAction(decision.action)) {
      fail(
        hintFor(
          "readonly_subagent_guard",
          t("ops.step_readonly_write", { label, action: decision.action }),
        ),
      );
      continue;
    }

    const bank = decision.bank === null ? undefined : config.banks.find((candidate) => candidate.id === decision.bank);
    if (decision.bank !== null && bank === undefined) {
      fail(hintFor("ambiguous_bank", t("ops.step_unknown_bank", { label, bank: decision.bank })));
      continue;
    }
    const explicitTarget = bank !== undefined && callerBank !== null && callerBank === bank.id;
    if (bank !== undefined) {
      const bankGate = writeGate(decision.action, bank, explicitTarget, env.isReadonly);
      if (bankGate !== null) {
        fail(bankGate);
        continue;
      }
    }

    let assembly: SlotAssembly = await assembleSlots(
      decision.action,
      step,
      ports.extractSlots,
      bank,
      ports.nameLookup,
      ports.loadPayload,
    );
    if (assembly.status === "incomplete" && decision.action === "operation.cancel") {
      // 取消任务的门牌常常只有一个裸 UUID：槽位提取器没接上时也要能认出它。
      const operationId = operationIdFromStep(step);
      if (operationId !== null) assembly = { status: "ready", params: { operationId } };
    }
    if (assembly.status === "incomplete") {
      fail(
        hintFor(
          "unresolved_intent",
          t("ops.step_missing_slots", {
            label,
            missing: assembly.missing.join(t("ops.list_separator")),
            reason: assembly.reason,
          }),
        ),
      );
      continue;
    }

    const outcome = await runLegacyStep(decision.action, bank, assembly.params, client, ports, policy, explicitTarget);
    if (outcome.status === "hint") {
      fail(outcome.hint);
      continue;
    }
    actions.push(outcome);
  }

  // 一步都没完成时保留旧的 hint 形状：调用方只需要读一条诊断与下一步。
  if (actions.length === 0) {
    const first = failures[0];
    if (first !== undefined) {
      const diagnosis =
        failures.length === 1 ? first.diagnosis : failures.map((failure) => failure.diagnosis).join(" / ");
      return {
        status: "hint",
        hint: { scenario: first.scenario, diagnosis, suggestedAction: first.suggestedAction },
        completed: [],
      };
    }
  }
  return { status: "ok", actions, failures };
}

/**
 * 一步 legacy 动作的执行。召回统一走 `onRecall`：判定出的一步只把被判定的库交出去，
 * 与 direct 的联邦列表区分开。没有端口时保留旧的 HTTP recall。
 */
async function runLegacyStep(
  action: EngineActionId,
  bank: BankConfig | undefined,
  params: ActionParams,
  client: HindsightHttpClient,
  ports: ToolPorts,
  policy: ToolPlanningPolicy,
  explicitTarget: boolean,
): Promise<ActionOutcome> {
  if (action === "recall") {
    if (policy.recallMode === "off") {
      return hinted("recall_disabled", t("ops.legacy_recall_off"));
    }
    const query = recallQueryOf(params);
    if (query === null) return hinted("unresolved_intent", t("ops.legacy_recall_no_query"));
    if (bank === undefined) return hinted("ambiguous_bank", t("ops.legacy_recall_no_bank"));
    if (ports.onRecall !== undefined) return await ports.onRecall(query, [bank], explicitTarget);
  }
  return await executeAction(action, bank?.bankId ?? "", params, client, {
    resourceBank: bank?.id,
    queue: ports.queue,
  });
}

function recallQueryOf(params: ActionParams): string | null {
  if (typeof params !== "object" || params === null || !("query" in params)) return null;
  const query: unknown = params.query;
  return typeof query === "string" && query.trim().length > 0 ? query.trim() : null;
}

/** target 里的库短名：完整门牌取 `:bank` 段，裸短名原样比对配置。 */
function bankKeyOf(target: string, banks: readonly BankConfig[]): string | null {
  const trimmed = target.trim();
  if (trimmed.length === 0) return null;
  const key = matchPath(trimmed)?.bank ?? trimmed;
  return banks.some((bank) => bank.id === key) ? key : null;
}

function hintOutcome(hint: HeuristicHint): ToolOutcome {
  return { status: "hint", hint, completed: [] };
}

// ─────────────────────────────────────────────────────────────
// 回执与提示
// ─────────────────────────────────────────────────────────────

interface SuccessDetail {
  readonly paths?: readonly InternalPath[];
  readonly receipt?: Receipt | null;
  readonly content?: string | null;
}

function ok(action: ToolActionId, bank: string, detail: SuccessDetail = {}): ActionSuccess {
  return {
    status: "ok",
    action,
    bank,
    paths: detail.paths ?? [],
    receipt: detail.receipt ?? null,
    content: detail.content ?? null,
  };
}

function hinted(scenario: HintScenario, diagnosis: string): ActionOutcome {
  return { status: "hint", hint: hintFor(scenario, diagnosis) };
}

function describeUnresolved(reason: UnresolvedReason, banks: readonly BankConfig[]): string {
  if (reason === "ambiguous_bank") {
    const ids = banks.map((bank) => bank.id);
    return ids.length === 0
      ? t("ops.no_banks_configured")
      : t("ops.bank_target_ambiguous", { banks: ids.join(", ") });
  }
  return t("ops.unresolved_intent");
}

// ─────────────────────────────────────────────────────────────
// 参数 → 客户端入参
// ─────────────────────────────────────────────────────────────

function retainItem(params: RetainParams): RetainItem {
  return {
    content: params.content,
    context: params.context ?? undefined,
    documentId: params.documentId ?? undefined,
    tags: [...params.tags],
    observationScopes: params.observationScopes,
  };
}

function patchFor(params: KnowledgePageUpdateParams): KnowledgeNodePatch {
  return {
    ...(params.name === null ? {} : { name: params.name }),
    ...(params.sourceQuery === null ? {} : { sourceQuery: params.sourceQuery }),
    ...(params.parentId === undefined ? {} : { parentId: params.parentId }),
    ...(params.tags === null ? {} : { tags: [...params.tags] }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** 任务门牌优先，其次从指令原文里认出裸 UUID；两者都没有才算缺参数。 */
function operationIdFromStep(step: DecomposedStep): string | null {
  if (step.target !== null) {
    const id = matchPath(step.target)?.params.id;
    if (id !== undefined && id.length > 0) return id;
  }
  return UUID_IN_TEXT.exec(step.command)?.[0] ?? null;
}

function chunkPathsFor(results: readonly { readonly chunk_id?: string | null }[], bank: string): InternalPath[] {
  const seen = new Set<string>();
  const paths: InternalPath[] = [];
  for (const result of results) {
    const chunkId = result.chunk_id;
    if (typeof chunkId !== "string" || chunkId.length === 0 || seen.has(chunkId)) continue;
    seen.add(chunkId);
    paths.push(buildPath(":bank/chunks/:id", { bank, id: chunkId }));
  }
  return paths;
}
