/**
 * `hindsight` 单工具：omp 宿主边界的入口。
 *
 * 工具只做三件宿主专属的事：
 * 1. 把 13 字段的 wire 输入解码成 `HindsightToolInput`，再用同一份纯规划器给出保守审批；
 * 2. 把调用方作用域的运行时接成 core 的执行端口（`read`/`meta.*` 派发、召回委派）；
 * 3. 把回执渲染成模型能直接照抄下一步的文本。
 *
 * 默认路径不解析 judge、不调用解构模型、不读 judge 提示词：只有计划真的是 `legacy`
 * （`routingMode:"judge"` 或 `hybrid` 下落）时才动态装载 `legacy-judge.ts`。
 */

import { type CustomMessagePayload, type ExtensionAPI, type ExtensionContext, z } from "@oh-my-pi/pi-coding-agent";
import type { ResolveContext } from "@oh-my-pi/pi-coding-agent/internal-urls";
import {
  TOOL_ACTIONS,
  TOOL_PARAMETERS,
  type MetaActionId,
  type RoutingMode,
  type ToolActionId,
} from "../../ssot/spec.ts";
import type { HindsightHttpClient } from "../core/client.ts";
import {
  approvalForPlan,
  hintFor,
  isWriteAction,
  planToolInput,
  planningPolicy,
  type DirectToolPlan,
  type ToolPlan,
  type ToolPlanningPolicy,
} from "../core/direct.ts";
import { isRecord } from "../core/guards.ts";
import { resolveLocale, t, withLocale } from "../core/i18n.ts";
import type { ExecutionEnv, JudgePort } from "../core/judge.ts";
import { executeToolInput, type ToolOutcome, type ToolPorts } from "../core/ops.ts";
import { getBuiltinPromptPack, type PromptPack } from "../core/prompt-pack.ts";
import type { NameLookupPort } from "../core/slots.ts";
import type {
  ActionOutcome,
  BankConfig,
  DelegatedRecallReceipt,
  HindsightConfig,
  HindsightToolInput,
  InternalPath,
  LegacyIntentInput,
  RecallDiagnosticReceipt,
  RecallFact,
  RecallMode,
  RecallReceipt,
  Receipt,
} from "../core/types.ts";
import type { RecallDispatch, RecallService } from "./recall-service.ts";
import { describeDiscovery, getRuntime, loadConfig, runtimeFor, type HindsightPluginRuntime } from "./runtime.ts";
import { readHindsightResource } from "./url.ts";

// ─────────────────────────────────────────────────────────────
// 注册作用域
//   宿主对每个会话（含子代理）各跑一次扩展工厂，因此工具文案与最近一次策略快照
//   都挂在各自的 `pi` 绑定上，不用模块级单例互相覆盖。
// ─────────────────────────────────────────────────────────────

interface ToolSnapshot {
  readonly policy: ToolPlanningPolicy;
  readonly mode: RoutingMode;
}

interface ApprovalRecord {
  readonly key: string;
  readonly generation: string;
}

interface ToolBinding {
  readonly pi: ExtensionAPI;
  readonly recall: RecallService | undefined;
  description: string;
  /** 最近一次通过本绑定真正执行的调用方策略；审批回调拿不到会话，只能用它做保守分类。 */
  snapshot?: ToolSnapshot;
  /** 审批阶段算出的计划代际：执行时若已换代，先返回 policy_changed。 */
  approved?: ApprovalRecord;
}

const bindings = new WeakMap<ExtensionAPI, ToolBinding>();
/** `applyPromptPack(pack)` 的过渡调用点没有 `pi`，落到最近注册的绑定上。 */
let latest: ToolBinding | undefined;

// ─────────────────────────────────────────────────────────────
// provider schema：有限 13 字段，动作适用性由 TOOL_ACTIONS 管
// ─────────────────────────────────────────────────────────────

const ACTION_IDS = Object.keys(TOOL_ACTIONS) as [ToolActionId, ...ToolActionId[]];

const describeParam = (name: keyof typeof TOOL_PARAMETERS): string =>
  TOOL_PARAMETERS[name]?.description ?? String(name);

const PARAMETERS = z
  .object({
    action: z.enum(ACTION_IDS).optional().describe(describeParam("action")),
    intent: z.string().min(1).optional().describe(describeParam("intent")),
    target: z.string().optional().describe(describeParam("target")),
    content: z.string().optional().describe(describeParam("content")),
    file: z.string().optional().describe(describeParam("file")),
    query: z.string().min(1).optional().describe(describeParam("query")),
    id: z.string().optional().describe(describeParam("id")),
    lookupName: z.string().optional().describe(describeParam("lookupName")),
    name: z.string().optional().describe(describeParam("name")),
    sourceQuery: z.string().optional().describe(describeParam("sourceQuery")),
    parentId: z.string().nullable().optional().describe(describeParam("parentId")),
    tags: z.array(z.string()).optional().describe(describeParam("tags")),
    refresh: z.boolean().optional().describe(describeParam("refresh")),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === undefined && (value.intent ?? "").trim().length === 0) {
      ctx.addIssue({ message: t("tool.provide_action") });
    }
  });

const LEGACY_KEYS = new Set<string>(["intent", "content", "file", "target"]);

/**
 * wire → typed 输入。action 分支优先；未知 action 由 provider schema 拒绝，绝不回落 intent。
 * legacy 分支只接受 intent/content/file/target，其余已知字段都属于显式动作。
 */
function decodeHindsightInput(raw: unknown): HindsightToolInput | null {
  const parsed = PARAMETERS.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;

  if (data.action !== undefined) return data as unknown as HindsightToolInput;

  const intent = data.intent ?? "";
  if (intent.trim().length === 0) return null;
  for (const key of Object.keys(data)) if (!LEGACY_KEYS.has(key)) return null;

  const legacy: LegacyIntentInput = {
    intent,
    ...(data.content === undefined ? {} : { content: data.content }),
    ...(data.file === undefined ? {} : { file: data.file }),
    ...(data.target === undefined ? {} : { target: data.target }),
  };
  return legacy;
}

function inputKey(input: HindsightToolInput): string {
  return JSON.stringify(input);
}

// ─────────────────────────────────────────────────────────────
// 审批：同步、纯、保守
// ─────────────────────────────────────────────────────────────

/**
 * 没有调用方策略快照时只能按动作 effect 保守分类：写与召回（可能外派原生任务）exec，
 * 其余确定性读 read。真正执行仍用调用方自己的运行时重新规划。
 */
function conservativeTier(input: HindsightToolInput): "read" | "exec" {
  if (!("action" in input) || typeof input.action !== "string") return "exec";
  const spec = TOOL_ACTIONS[input.action as ToolActionId];
  if (spec === undefined) return "exec";
  if (spec.effect === "write") return "exec";
  if (input.action === "recall") return "exec";
  return "read";
}

function activeSnapshot(): ToolSnapshot | undefined {
  const runtime = getRuntime();
  if (runtime === undefined) return undefined;
  return {
    policy: planningPolicy(runtime.config, runtime.readOnly, runtime.generation),
    mode: runtime.config.routingMode,
  };
}

function approveForBinding(binding: ToolBinding, raw: unknown): "read" | "exec" {
  const input = decodeHindsightInput(raw);
  if (input === null) return "exec";

  const snapshot = binding.snapshot ?? activeSnapshot();
  if (snapshot === undefined) {
    binding.approved = undefined;
    return conservativeTier(input);
  }

  try {
    const plan = planToolInput(input, snapshot.mode, snapshot.policy);
    binding.approved = { key: inputKey(input), generation: snapshot.policy.generation };
    return approvalForPlan(plan);
  } catch {
    binding.approved = undefined;
    return "exec";
  }
}

// ─────────────────────────────────────────────────────────────
// 工具注册
// ─────────────────────────────────────────────────────────────

function toolDefinition(binding: ToolBinding) {
  return {
    name: "hindsight",
    label: "Hindsight",
    description: binding.description,
    parameters: PARAMETERS,
    // 审批回调拿不到会话：用当前单例的语言，没有单例时按环境检测。
    approval: (raw: unknown): "read" | "exec" =>
      withLocale(getRuntime()?.locale ?? resolveLocale("auto"), () => approveForBinding(binding, raw)),
    strict: true,
    loadMode: "essential" as const,
    execute: async (
      _toolCallId: string,
      raw: unknown,
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ) => {
      const runtime = runtimeFor(ctx);
      // 工具执行期间生成的所有 core/plugin 文案都跟随会话语言，而不是进程默认语言。
      return withLocale(runtime?.locale ?? resolveLocale("auto"), async () => {
        if (runtime === undefined) {
          return reply(describeDiscovery(await loadConfig(ctx.cwd, ctx.agent.name), ctx.cwd), null);
        }

        const input = decodeHindsightInput(raw);
        if (input === null) return reply(t("tool.invalid_arguments"), null);

        const snapshot: ToolSnapshot = {
          policy: planningPolicy(runtime.config, runtime.readOnly, runtime.generation),
          mode: runtime.config.routingMode,
        };
        binding.snapshot = snapshot;

        const approved = binding.approved;
        binding.approved = undefined;
        if (approved !== undefined && approved.key === inputKey(input) && approved.generation !== snapshot.policy.generation) {
          const stale: ToolOutcome = {
            status: "hint",
            hint: hintFor(
              "policy_changed",
              t("tool.policy_changed", {
                approved: approved.generation,
                current: snapshot.policy.generation,
              }),
              '{"action":"meta.status"}',
            ),
            completed: [],
          };
          recordOutcome(binding.pi, runtime, stale, ctx);
          return reply(renderOutcome(stale), stale);
        }

        const plan = planToolInput(input, snapshot.mode, snapshot.policy);
        const env: ExecutionEnv = { role: ctx.agent.name ?? null, isReadonly: ctx.agent.kind === "sub" };

        // 只读子代理 + legacy 载荷：在装载任何 legacy 宿主能力之前就拒绝。
        if (plan.kind === "legacy" && env.isReadonly && (plan.input.content !== undefined || plan.input.file !== undefined)) {
          const guard = readonlyGuard();
          recordOutcome(binding.pi, runtime, guard, ctx);
          return reply(renderOutcome(guard), guard);
        }

        type MutablePorts = { -readonly [K in keyof ToolPorts]: ToolPorts[K] };
        const ports: MutablePorts = {
          nameLookup: createNameLookupPort(runtime.client),
          queue: runtime.queue,
          judgeOverrides: runtime.promptPack.judge,
          policy: snapshot.policy,
          routingMode: snapshot.mode,
          plan,
          dispatch: (direct: DirectToolPlan) => dispatchAdapter(direct, ctx),
          ...(binding.recall === undefined
            ? {}
            : {
                onRecall: (query: string, banks: readonly BankConfig[], explicitTarget: boolean) =>
                  dispatchRecall(binding.recall!, ctx, runtime, query, banks, explicitTarget, signal),
              }),
        };

        let judgePort: JudgePort | undefined;
        if (plan.kind === "legacy") {
          const loaded = await loadLegacyPorts(binding.pi, ctx, runtime.config, runtime.promptPack);
          if (loaded.kind === "hint") {
            recordOutcome(binding.pi, runtime, loaded.outcome, ctx);
            return reply(renderOutcome(loaded.outcome), loaded.outcome);
          }
          judgePort = loaded.judge;
          ports.decompose = loaded.decompose;
        }

        let outcome: ToolOutcome;
        try {
          outcome = await executeToolInput(input, runtime.config, runtime.client, judgePort, env, ports);
        } catch (error) {
          // legacy 通道依赖宿主模型能力，任何未预料的失败都要收敛成可照抄的提示。
          if (plan.kind !== "legacy") throw error;
          outcome = {
            status: "hint",
            hint: hintFor(
              "unresolved_intent",
              t("tool.legacy_failed", { error: messageOf(error) }),
              t("tool.legacy_use_action"),
            ),
            completed: [],
          };
        }
        recordOutcome(binding.pi, runtime, outcome, ctx);
        return reply(renderOutcome(outcome), outcome);
      });
    },
  };
}

function registerBinding(binding: ToolBinding): void {
  binding.pi.registerTool(toolDefinition(binding));
}

export function registerHindsightTool(pi: ExtensionAPI, recall?: RecallService): void {
  const binding: ToolBinding = {
    pi,
    recall,
    description: getBuiltinPromptPack().guidance.toolDescription,
  };
  bindings.set(pi, binding);
  latest = binding;
  registerBinding(binding);
}

/**
 * 会话装配读到生效提示词包后切换工具描述：文案来自提示词包。传 `pi` 时只更新那一个
 * 注册；过渡调用点没传 `pi`，落到最近注册的绑定。描述没变就不重复注册。
 */
export function applyPromptPack(pack: PromptPack, pi?: ExtensionAPI): void {
  const binding = pi === undefined ? latest : bindings.get(pi);
  if (binding === undefined || binding.description === pack.guidance.toolDescription) return;
  binding.description = pack.guidance.toolDescription;
  registerBinding(binding);
}

// ─────────────────────────────────────────────────────────────
// legacy 装载：只有计划真的是 legacy 才会走到这里
// ─────────────────────────────────────────────────────────────

type LegacyLoad =
  | { readonly kind: "ready"; readonly judge: JudgePort; readonly decompose: ToolPorts["decompose"] }
  | { readonly kind: "hint"; readonly outcome: ToolOutcome };

async function loadLegacyPorts(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  config: HindsightConfig,
  pack: PromptPack,
): Promise<LegacyLoad> {
  try {
    // 静态 import 会让默认路径顺带求值 judge/completeSimple 宿主绑定；legacy 是运行时
    // 才决定要不要走的通道，只能动态装载。
    const legacy = await import("./legacy-judge.ts");
    const loaded = await legacy.loadLegacyPorts({ pi, ctx, config, pack });
    if (loaded.status === "unavailable") {
      return { kind: "hint", outcome: { status: "hint", hint: loaded.hint, completed: [] } };
    }
    return { kind: "ready", judge: loaded.judge, decompose: loaded.decompose };
  } catch (error) {
    return {
      kind: "hint",
      outcome: {
        status: "hint",
        hint: hintFor(
          "unresolved_intent",
          t("tool.legacy_unavailable", { error: messageOf(error) }),
          t("tool.legacy_use_action"),
        ),
        completed: [],
      },
    };
  }
}

/** 过渡兼容：Wave 3 生命周期仍从这里取判定端口；模块求值推迟到第一次真正判定。 */
export type JudgeHost = Pick<ExtensionContext, "cwd" | "modelRegistry" | "model" | "sessionManager">;

export function createJudgePort(ctx: JudgeHost): JudgePort {
  return async (state, questions) => {
    const legacy = await import("./legacy-judge.ts");
    return legacy.createLegacyJudgePort(ctx)(state, questions);
  };
}

// ─────────────────────────────────────────────────────────────
// 适配层派发：read 与 meta.*（零 SystemOne、零 HTTP 判定）
// ─────────────────────────────────────────────────────────────

const META_ADDRESS: Readonly<Record<MetaActionId, string>> = {
  "meta.status": "hindsight://plugin/status.json",
  "meta.config": "hindsight://plugin/config",
  "meta.banks": "hindsight://",
  "meta.queue": "hindsight://queue",
  "meta.help": "hindsight://plugin/operations",
};

async function dispatchAdapter(plan: DirectToolPlan, ctx: ExtensionContext): Promise<ActionOutcome> {
  if (plan.action === "meta.help") return helpOutcome();

  const address = plan.action === "read" ? (plan.target ?? undefined) : META_ADDRESS[plan.action as MetaActionId];
  if (address === undefined) {
    return {
      status: "hint",
      hint: hintFor("unresolved_intent", t("tool.dispatch.no_target", { action: plan.action })),
    };
  }

  try {
    const resource = await readHindsightResource(address, ctx as unknown as ResolveContext);
    const path = resource.url.startsWith("hindsight://") ? (resource.url as InternalPath) : undefined;
    return {
      status: "ok",
      action: plan.action,
      bank: plan.bank?.id ?? "",
      paths: path === undefined ? [] : [path],
      receipt: null,
      content: resource.content,
    };
  } catch (error) {
    return {
      status: "hint",
      hint: hintFor(
        "not_found",
        t("tool.dispatch.read_failed", { address, error: messageOf(error) }),
        `read ${address}`,
      ),
    };
  }
}

function helpOutcome(): ActionOutcome {
  return { status: "ok", action: "meta.help", bank: "", paths: [], receipt: null, content: renderUsageGuide() };
}

/** 用法指引只从 SSOT 生成，避免动作/字段说明各写一份。 */
function renderUsageGuide(): string {
  const actions = Object.entries(TOOL_ACTIONS).map(([id, spec]) =>
    t("tool.usage.action_line", { id, summary: spec.summary }),
  );
  const fields = Object.entries(TOOL_PARAMETERS).map(([name, spec]) =>
    t("tool.usage.field_line", {
      name,
      type: spec.type,
      required: spec.required ? t("tool.usage.required") : "",
      description: spec.description,
    }),
  );
  return [
    t("tool.usage.title"),
    "",
    t("tool.usage.intro"),
    "",
    t("tool.usage.actions_heading"),
    ...actions,
    "",
    t("tool.usage.fields_heading"),
    ...fields,
    "",
    t("tool.usage.recall_heading"),
    t("tool.usage.recall_body"),
    "",
    t("tool.usage.explore_heading"),
    t("tool.usage.explore_body"),
  ].join("\n");
}

// ─────────────────────────────────────────────────────────────
// 召回委派：RecallDispatch → core 回执
// ─────────────────────────────────────────────────────────────

function leafIdOf(ctx: ExtensionContext): string | null {
  try {
    return ctx.sessionManager.getLeafId();
  } catch {
    return null;
  }
}

async function dispatchRecall(
  recall: RecallService,
  ctx: ExtensionContext,
  runtime: HindsightPluginRuntime,
  query: string,
  banks: readonly BankConfig[],
  _explicitTarget: boolean,
  signal: AbortSignal | undefined,
): Promise<ActionOutcome> {
  const dispatch = await recall.request(ctx, runtime, {
    trigger: "explicit",
    query,
    banks,
    anchorId: leafIdOf(ctx),
    ...(signal === undefined ? {} : { signal }),
  });
  return mapRecallDispatch(dispatch, banks, runtime.config.recallMode);
}

function mapRecallDispatch(
  dispatch: RecallDispatch,
  banks: readonly BankConfig[],
  mode: RecallMode,
): ActionOutcome {
  const bank = banks.length === 1 ? banks[0]!.id : "";

  switch (dispatch.kind) {
    case "agent": {
      const receipt: DelegatedRecallReceipt = {
        kind: "delegated_recall",
        requestId: dispatch.requestId,
        agentId: dispatch.agentId,
        ...(dispatch.jobId === undefined ? {} : { jobId: dispatch.jobId }),
        disposition: dispatch.disposition,
      };
      return {
        status: "ok",
        action: "recall",
        bank,
        paths: [],
        receipt,
        content: delegationText(dispatch),
      };
    }

    case "inline": {
      const receipt = inlineReceipt(dispatch, bank);
      return {
        status: "ok",
        action: "recall",
        bank,
        paths: [...receipt.facts.map((fact) => fact.path), ...receipt.chunkPaths],
        receipt,
        content: inlineContent(dispatch.message),
      };
    }

    case "skipped":
    case "error": {
      return {
        status: "ok",
        action: "recall",
        bank,
        paths: [],
        receipt: diagnosticReceipt(dispatch, mode),
        content: diagnosticText(dispatch),
      };
    }
  }
}

function delegationText(dispatch: Extract<RecallDispatch, { kind: "agent" }>): string {
  const job = dispatch.jobId === undefined ? "" : t("tool.delegation.job", { jobId: dispatch.jobId });
  return [
    t("tool.delegation.started", {
      agentId: dispatch.agentId,
      job,
      requestId: dispatch.requestId,
    }),
    t("tool.delegation.body"),
    t("tool.delegation.steer", { agentId: dispatch.agentId }),
  ].join("\n");
}

function inlineContent(message: CustomMessagePayload | undefined): string | null {
  if (message === undefined) return null;
  if (typeof message === "string") return message;
  return typeof message.content === "string" ? message.content : null;
}

function inlineDetails(message: CustomMessagePayload | undefined): unknown {
  return message === undefined || typeof message === "string" ? undefined : message.details;
}

function inlineReceipt(
  dispatch: Extract<RecallDispatch, { kind: "inline" }>,
  bank: string,
): RecallReceipt {
  const details = inlineDetails(dispatch.message);
  const rawFacts = isRecord(details) && Array.isArray(details.facts) ? details.facts : [];
  const facts: RecallFact[] = [];
  const chunkPaths: InternalPath[] = [];
  for (const entry of rawFacts) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id : "";
    const path = typeof entry.path === "string" && entry.path.startsWith("hindsight://") ? entry.path : "";
    if (id.length === 0 || path.length === 0) continue;
    facts.push({
      id,
      text: typeof entry.text === "string" ? entry.text : "",
      type: typeof entry.type === "string" ? entry.type : null,
      path: path as InternalPath,
    });
    if (typeof entry.chunkPath === "string" && entry.chunkPath.startsWith("hindsight://")) {
      chunkPaths.push(entry.chunkPath as InternalPath);
    }
  }
  return {
    kind: "recall",
    bank,
    matchCount: facts.length,
    facts,
    chunkPaths,
    reached: dispatch.reached,
    failed: dispatch.failed,
    engine: dispatch.engine,
    ...(dispatch.reason === undefined || dispatch.reason.length === 0 ? {} : { reason: dispatch.reason }),
  };
}

function diagnosticReceipt(
  dispatch: Extract<RecallDispatch, { kind: "skipped" | "error" }>,
  mode: RecallMode,
): RecallDiagnosticReceipt {
  const kind: RecallDiagnosticReceipt["kind"] =
    dispatch.kind === "error"
      ? "recall_unavailable"
      : dispatch.code === "recall_disabled"
        ? "recall_disabled"
        : "recall_dispatch";
  return {
    kind,
    code: dispatch.code,
    reason: dispatch.reason,
    engine: mode,
    trigger: "explicit",
    ...(dispatch.kind === "error" ? { fallback: "diagnostic" as const } : {}),
  };
}

function diagnosticText(dispatch: Extract<RecallDispatch, { kind: "skipped" | "error" }>): string {
  const repair =
    dispatch.code === "recall_disabled"
      ? t("tool.diagnostic.repair_recall_disabled")
      : dispatch.code === "recursion_guard"
        ? t("tool.diagnostic.repair_recursion_guard")
        : t("tool.diagnostic.repair_generic");
  const lead =
    dispatch.kind === "skipped"
      ? t("tool.diagnostic.skipped", { code: dispatch.code, reason: dispatch.reason })
      : t("tool.diagnostic.failed", { code: dispatch.code, reason: dispatch.reason });
  return `${lead} ${repair}`;
}

// ─────────────────────────────────────────────────────────────
// 随手记提醒：严格 opt-in（retainNudge === true），每会话一次
// ─────────────────────────────────────────────────────────────

const RETAIN_NUDGE_TYPE = "hindsight.retain-nudge";

/** 有可写落点才提醒：全部库只读或 retain.mode=off 时，提醒只会把模型引向必被拒绝的调用。 */
function canRetainAnywhere(config: HindsightConfig): boolean {
  return config.banks.some((bank) => bank.access === "read-write" && bank.retain.mode !== "off");
}

function sessionKey(ctx: ExtensionContext): string {
  return ctx.sessionManager.getSessionId() ?? ctx.sessionManager.getSessionFile() ?? "anonymous";
}

/**
 * 会话笔记写完后的「该记就记」提醒。只在 `retainNudge: true` 时存在；默认配置下
 * 监听器直接返回，不发消息、不读提示词包。提醒按会话计一次：压缩把早先的提醒挤出
 * 上下文后，这次提醒才算「没提醒过」。
 */
export function registerRetainNudge(pi: ExtensionAPI): void {
  const nudged = new Set<string>();

  pi.on("session_start", (_event, ctx) => {
    if (ctx.agent.kind !== "sub") nudged.delete(sessionKey(ctx));
  });
  pi.on("session_compact", (_event, ctx) => {
    if (ctx.agent.kind !== "sub") nudged.delete(sessionKey(ctx));
  });

  pi.on("tool_execution_end", (event, ctx) => {
    if (event.toolName !== "context_notes") return;
    // 子代理只读（INV-6），提示它去 retain 等于提示一次必然失败的调用。
    if (ctx.agent.kind === "sub") return;
    const runtime = runtimeFor(ctx);
    if (runtime === undefined || runtime.config.retainNudge !== true) return;
    if (!canRetainAnywhere(runtime.config)) return;
    const key = sessionKey(ctx);
    if (nudged.has(key)) return;
    nudged.add(key);
    try {
      pi.sendMessage(
        {
          customType: RETAIN_NUDGE_TYPE,
          content: runtime.promptPack.guidance.retainNudgeText,
          display: false,
          details: { trigger: event.toolCallId },
          attribution: "agent",
        },
        { deliverAs: "aside" },
      );
    } catch (error) {
      // 提醒是加分项：注入失败只记一条，绝不把异常抛回宿主的工具事件。
      pi.logger.warn("hindsight.nudge.failed", { error: messageOf(error) });
    }
  });
}

// ─────────────────────────────────────────────────────────────
// 名称兜底端口：指令里只写了资产名时换成远端 id
// ─────────────────────────────────────────────────────────────

const CJK_NAME = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 中文名按原样比，拉丁名忽略大小写；空白先修剪，避免尾随空格把命中变成零。 */
function sameAssetName(candidate: string, name: string): boolean {
  const wanted = name.trim();
  if (wanted.length === 0) return false;
  const actual = candidate.trim();
  return CJK_NAME.test(wanted) ? actual === wanted : actual.toLowerCase() === wanted.toLowerCase();
}

/** 同名候选的 id；0 个和多个都返回空数组，调用方据此拒绝猜测。 */
function idsNamed<T>(
  candidates: readonly T[],
  name: string,
  nameOf: (candidate: T) => string,
  idOf: (candidate: T) => string | null | undefined,
): string[] {
  const ids: string[] = [];
  for (const candidate of candidates) {
    if (!sameAssetName(nameOf(candidate), name)) continue;
    const id = idOf(candidate);
    if (typeof id === "string" && id.length > 0) ids.push(id);
  }
  return ids;
}

function exactlyOne(ids: readonly string[]): string | null {
  return ids.length === 1 ? ids[0]! : null;
}

interface NamedTreeNode {
  readonly id: string;
  readonly name: string;
  readonly kind?: string;
  readonly children?: readonly NamedTreeNode[];
}

function pagesIn(nodes: readonly NamedTreeNode[]): NamedTreeNode[] {
  const pages: NamedTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === "page") pages.push(node);
    else pages.push(...pagesIn(node.children ?? []));
  }
  return pages;
}

/**
 * 名称 → 远端 id 的兜底查询。
 *
 * legacy 判定拿到的目标常常只是资产名（「刷新心智模型「项目路线」」）；这里用真实列表
 * 端点把它换成 id。同名多份时返回 null：猜一个 id 会把写入送到错误的资产上。
 */
export function createNameLookupPort(client: HindsightHttpClient): NameLookupPort {
  return {
    async resolveMentalModelId(bankId, name) {
      const response = await client.listMentalModels(bankId, { detail: "metadata", limit: 100 });
      return exactlyOne(
        idsNamed(
          response.items,
          name,
          (item) => item.name,
          (item) => item.id,
        ),
      );
    },

    async resolveKnowledgePageId(bankId, name) {
      const tree = await client.getKnowledgeBaseTree(bankId);
      const fromTree = idsNamed(
        pagesIn(tree.roots),
        name,
        (node) => node.name,
        (node) => node.id,
      );
      // 树上同名多份就是歧义，不再用搜索把问题掩盖成「找到了一篇」。
      if (fromTree.length > 0) return exactlyOne(fromTree);
      const found = await client.searchKnowledgeBase(bankId, name, { limit: 10 });
      return exactlyOne(
        idsNamed(
          found.results,
          name,
          (result) => result.name,
          (result) => result.id,
        ),
      );
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 结果记录与文本渲染
// ─────────────────────────────────────────────────────────────

interface ToolReply {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly details: { readonly outcome: ToolOutcome | null };
}

function reply(text: string, outcome: ToolOutcome | null): ToolReply {
  return { content: [{ type: "text", text }], details: { outcome } };
}

function recordOutcome(
  pi: ExtensionAPI,
  runtime: HindsightPluginRuntime,
  outcome: ToolOutcome,
  ctx: ExtensionContext,
): void {
  const executed = outcome.status === "ok" ? outcome.actions : outcome.completed;
  runtime.recordOperation({
    status: outcome.status,
    actions: executed.map((action) => action.action),
    hint: outcome.status === "hint" ? outcome.hint.scenario : null,
    role: ctx.agent.name ?? null,
  });
  pi.logger.info("hindsight.tool.result", {
    status: outcome.status,
    actions: executed.map((action) => action.action),
    wrote: executed.some((action) => isWriteAction(action.action)),
    failures: outcome.status === "ok" ? outcome.failures.length : undefined,
    hint: outcome.status === "hint" ? outcome.hint.scenario : undefined,
  });
}

function renderOutcome(outcome: ToolOutcome): string {
  if (outcome.status === "hint") {
    const lines: string[] = [];
    lines.push(
      outcome.completed.length === 0
        ? t("tool.render.no_steps")
        : t("tool.render.completed_before_stop", {
            count: outcome.completed.length,
            steps: outcome.completed.map((action) => action.action).join(" → "),
          }),
    );
    lines.push(t("tool.render.diagnostic", { diagnosis: outcome.hint.diagnosis }));
    lines.push(t("tool.render.suggested", { action: outcome.hint.suggestedAction }));
    return lines.join("\n");
  }

  const lines = [t("tool.render.completed", { count: outcome.actions.length })];
  for (const [index, action] of outcome.actions.entries()) {
    const bank = action.bank.length === 0 ? "" : t("tool.render.bank", { bank: action.bank });
    lines.push(`${index + 1}. ${action.action}${bank}${receiptLine(action.receipt)}`);
    if (action.receipt !== null && action.receipt.kind === "recall") {
      for (const fact of action.receipt.facts) {
        lines.push(`   - \`${fact.path}\` (${fact.type ?? t("tool.unknown")}) ${preview(fact.text)}`);
      }
    }
    if (action.paths.length > 0) {
      lines.push(t("tool.render.paths", { paths: action.paths.map((path) => `\`${path}\``).join(", ") }));
    }
    if (action.content !== null) lines.push("", action.content.trim(), "");
  }
  if (outcome.failures.length > 0) {
    lines.push("", t("tool.render.failed_header", { count: outcome.failures.length }));
    for (const failure of outcome.failures) {
      lines.push(t("tool.render.failure", { diagnosis: failure.diagnosis }));
      lines.push(t("tool.render.failure_suggested", { action: failure.suggestedAction }));
    }
  }
  return lines.join("\n");
}

function receiptLine(receipt: Receipt | null): string {
  if (receipt === null) return "";
  switch (receipt.kind) {
    case "retain":
      return receipt.operationId.length === 0
        ? t("tool.receipt.retain_submitted", { kind: receipt.payloadKind })
        : t("tool.receipt.retain_operation", {
            kind: receipt.payloadKind,
            operationId: receipt.operationId,
          });
    case "recall": {
      const reached = receipt.reached?.length
        ? t("tool.receipt.recall_reached", { banks: receipt.reached.join(", ") })
        : "";
      const failed = receipt.failed?.length
        ? t("tool.receipt.recall_failed", { banks: receipt.failed.join(", ") })
        : "";
      const reason = receipt.reason === undefined ? "" : ` · ${receipt.reason}`;
      return t("tool.receipt.recall", {
        count: receipt.matchCount,
        engine: receipt.engine === undefined ? "" : t("tool.receipt.recall_engine", { engine: receipt.engine }),
        reached,
        failed,
        reason,
      });
    }
    case "knowledge_page":
      return t("tool.receipt.knowledge_page", {
        pagePath: receipt.pagePath,
        sourceQuery: receipt.sourceQuery,
      });
    case "delegated_recall": {
      const job = receipt.jobId === undefined ? "" : t("tool.receipt.delegated_job", { jobId: receipt.jobId });
      return t("tool.receipt.delegated", {
        disposition: receipt.disposition,
        agentId: receipt.agentId,
        job,
        requestId: receipt.requestId,
      });
    }
    default:
      return t("tool.receipt.other", {
        kind: receipt.kind,
        code: receipt.code,
        reason: receipt.reason,
      });
  }
}

function preview(text: string): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  return flattened.length > 120 ? `${flattened.slice(0, 120)}…` : flattened;
}

/** 提示分支的形状：调用方要读 `hint`，不能只拿到联合类型。 */
type HintOutcome = Extract<ToolOutcome, { status: "hint" }>;

function readonlyGuard(): HintOutcome {
  return {
    status: "hint",
    hint: {
      scenario: "readonly_subagent_guard",
      diagnosis: t("tool.readonly_guard.diagnosis"),
      suggestedAction: t("tool.readonly_guard.suggested"),
    },
    completed: [],
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
