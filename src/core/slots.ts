/**
 * 参数物化：把「动作 + 原子步骤」变成客户端能直接吃的参数。
 *
 * 载荷顺序固定，确定性优先（docs/02 §八）：
 * 1. `file` → 按文件魔数解析成文本、图像或文档块，零 Token、零转义；
 * 2. `payload` → 原样使用（同样解析其中的图片引用）；
 * 3. 只有 `command` → 先由槽位提取器切出内容，切不出来就报缺正文。
 *
 * 缺槽位时返回 `incomplete`，由执行层转成带修复模板的提示，不猜、不补默认值。
 */

import type { ContentBlock } from "@vectorize-io/hindsight-client";
import type { DecomposedStep } from "./decomposer.ts";
import type { EngineActionId } from "./direct.ts";
import { t, type MessageKey } from "./i18n.ts";
import { matchPath } from "./paths.ts";
import { buildRetainPayloadFromStep, buildTypedRetainPayload, isBlankRetainPayload } from "./payload.ts";
import type { BankConfig, HindsightToolInput, ObservationScopes, RetainPayloadKind, ToolActionId } from "./types.ts";

// ─────────────────────────────────────────────────────────────
// 各动作的参数形状（客户端的入参字段）
// ─────────────────────────────────────────────────────────────

export interface RecallParams {
  readonly query: string;
  /** 来自 `banks[].recall.maxTokens`；null 表示用服务端默认。 */
  readonly maxTokens: number | null;
}

export interface ReflectParams {
  readonly query: string;
}

export interface RetainParams {
  readonly content: string | ContentBlock[];
  readonly payloadKind: RetainPayloadKind;
  readonly context: string | null;
  readonly documentId: string | null;
  readonly tags: readonly string[];
  /** INV-10：来自 bank 配置，绝不静默补默认。 */
  readonly observationScopes: ObservationScopes;
}

export interface KnowledgeSearchParams {
  readonly query: string;
}

export interface KnowledgePageParams {
  readonly pageId: string;
}

export interface KnowledgePageCreateParams {
  readonly name: string;
  readonly sourceQuery: string;
  readonly parentId: string | null;
  readonly tags: readonly string[];
}

export interface KnowledgePageUpdateParams {
  readonly nodeId: string;
  /** null 表示这次不改；`parentId: undefined` 同理，`parentId: null` 表示移到根。 */
  readonly name: string | null;
  readonly sourceQuery: string | null;
  readonly parentId: string | null | undefined;
  readonly tags: readonly string[] | null;
  /** true 表示按最新记忆重新构建页面内容；此时只给 nodeId 就是一次合法的刷新。 */
  readonly refresh: boolean;
}

export interface KnowledgeFolderCreateParams {
  readonly name: string;
  readonly parentId: string | null;
}

export interface MentalModelRefParams {
  readonly mentalModelId: string;
}

export interface MentalModelCreateParams {
  readonly name: string;
  readonly sourceQuery: string;
  readonly tags: readonly string[];
}

export interface OperationRefParams {
  readonly operationId: string;
}

export interface DocumentRefParams {
  readonly documentId: string;
}

export interface ReadParams {
  /** 已登记的资源门牌；由适配层的资源视图派发。 */
  readonly target: string;
}

/**
 * 动作 → 参数。键集合必须与 `ToolActionId` 完全一致（下面的编译期检查）：
 * 新增动作先在这里补形状，执行层的 switch 才会跟着要求一个分支。
 */
export interface ActionSlots {
  readonly recall: RecallParams;
  readonly reflect: ReflectParams;
  readonly retain: RetainParams;
  readonly "document.delete": DocumentRefParams;
  readonly "knowledge_base.tree": null;
  readonly "knowledge_base.search": KnowledgeSearchParams;
  readonly "knowledge_base.get": KnowledgePageParams;
  readonly "knowledge_base.page_create": KnowledgePageCreateParams;
  readonly "knowledge_base.page_update": KnowledgePageUpdateParams;
  readonly "knowledge_base.page_delete": KnowledgePageParams;
  readonly "knowledge_base.folder_create": KnowledgeFolderCreateParams;
  readonly "mental_model.list": null;
  readonly "mental_model.get": MentalModelRefParams;
  readonly "mental_model.create": MentalModelCreateParams;
  readonly "mental_model.refresh": MentalModelRefParams;
  readonly "mental_model.delete": MentalModelRefParams;
  readonly "operation.list": null;
  readonly "operation.get": OperationRefParams;
  readonly "operation.cancel": OperationRefParams;
  /** `read` 与 meta/noop 的入口形状：适配层派发，执行层不构造 HTTP 参数。 */
  readonly read: ReadParams;
  readonly "meta.status": null;
  readonly "meta.config": null;
  readonly "meta.banks": null;
  readonly "meta.queue": null;
  readonly "meta.help": null;
  readonly nothing: null;
}

type MissingActionSlots = Exclude<ToolActionId, keyof ActionSlots>;
const SLOTS_ARE_TOTAL: MissingActionSlots extends never ? true : false = true;
void SLOTS_ARE_TOTAL;

export type ActionParams = ActionSlots[ToolActionId];

export type SlotAssembly =
  | { readonly status: "ready"; readonly params: ActionParams }
  | {
      readonly status: "incomplete";
      /** 缺的槽位名，执行层直接写进提示。 */
      readonly missing: readonly string[];
      readonly reason: string;
      /** 直接路径能把「歧义」与「缺参」分开：前者在付出任何副作用之前就该拒绝。 */
      readonly hintScenario?: SlotHintScenario;
    };

export type SlotHintScenario =
  | "unresolved_intent"
  | "ambiguous_bank"
  | "ambiguous_target"
  | "not_found"
  | "readonly_subagent_guard";

// ─────────────────────────────────────────────────────────────
// 槽位提取器（第一阶段：只给字符区间）
// ─────────────────────────────────────────────────────────────

export interface SlotExtraction {
  /** 槽位名 → `[start, end)` 字符区间，作用在指令原文上。 */
  readonly spans: Readonly<Record<string, readonly [number, number]>>;
  /** 实在无法用区间表达的槽位（例如标签数组）。 */
  readonly values?: Readonly<Record<string, unknown>>;
}

export type SlotExtractionPort = (
  command: string,
  schema: Readonly<Record<string, string>>,
) => Promise<SlotExtraction>;

// ─────────────────────────────────────────────────────────────
// retain 载荷
// ─────────────────────────────────────────────────────────────

export type PayloadLoad =
  | {
      readonly status: "ok";
      readonly content: string | ContentBlock[];
      readonly payloadKind: RetainPayloadKind;
    }
  | {
      readonly status: "incomplete";
      readonly missing: readonly string[];
      readonly reason: string;
      readonly hintScenario?: SlotHintScenario;
    };

/**
 * 载荷加载端口：默认实现按魔数解析 file/payload，测试与微调可整体替换。
 *
 * 带上 bank 是因为图注引用要写成 `hindsight://<bank>/attachments/<id>.png`：图注
 * 只能靠正文保住，而门牌必须落在写入的那个库里。
 */
export type PayloadLoader = (step: DecomposedStep, bank: BankConfig) => Promise<PayloadLoad>;

/** 只有 command、既没有 file 也没有 content 时返回空载荷，由 `retainSlots` 决定是否回退到提取器。 */
const EMPTY_PAYLOAD: PayloadLoad = { status: "ok", content: "", payloadKind: "inline" };

const loadPayload: PayloadLoader = async (step, bank) => {
  try {
    const payload = await buildRetainPayloadFromStep(step, bank.id);
    if (payload === null) return EMPTY_PAYLOAD;
    return { status: "ok", content: payload.content, payloadKind: payload.payloadKind };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: "incomplete", missing: ["content"], reason: message };
  }
};

/**
 * 只有一句操作话术、没有真内容时不得提交：服务端会把这句话当成正文抽出 0 单元文档，
 * 库里留下一条只有指令残句的脏记录。判定方式是把这句里所有非内容成分剥掉，看还剩什么。
 */
const RETAIN_SCAFFOLD_VERB =
  /^\s*(?:please\s+|请\s*|帮我\s*|帮忙\s*)*(?:retain|remember|save|store|keep|记一下|记住|记下|记录一下|保存一下|保存|存一下|收录|沉淀一下|沉淀|入库)/i;
const RETAIN_SCAFFOLD_NAME = /(?:names?|名字|名为|叫做?|叫|called|named)\s*[:：=]?\s*[^\s,，。;；]+/gi;
const RETAIN_SCAFFOLD_FILLER =
  /(?:\b(?:to|into|the|a|an|bank|vault|memory|knowledge|base|this|that|my|paper|document|article|report|file)\b|到|进|入|这份|这篇|这个|一下|里面|里去|记忆库|知识库|库里|库中|文档|文件|论文|文章|报告|综述)/gi;

function isRetainScaffold(content: string | ContentBlock[], bank: BankConfig | undefined): boolean {
  if (typeof content !== "string") return false;
  let rest = stripBankTokens(content.toLowerCase(), bank);
  rest = rest
    .replace(RETAIN_SCAFFOLD_NAME, " ")
    .replace(RETAIN_SCAFFOLD_VERB, " ")
    .replace(RETAIN_SCAFFOLD_FILLER, " ")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
  return rest.length === 0;
}

function stripBankTokens(text: string, bank: BankConfig | undefined): string {
  if (bank === undefined) return text;
  let rest = text;
  for (const token of [bank.id, bank.bankId]) {
    const normalized = token.trim().toLowerCase();
    if (normalized.length < 2) continue;
    rest = /^[a-z0-9._-]+$/i.test(normalized)
      ? rest.replace(new RegExp(`\\b${normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), " ")
      : rest.split(normalized).join(" ");
  }
  return rest;
}

// ─────────────────────────────────────────────────────────────
// 动作参数装配
// ─────────────────────────────────────────────────────────────

export async function assembleSlots(
  action: EngineActionId,
  step: DecomposedStep,
  extractionPort?: SlotExtractionPort,
  bank?: BankConfig,
  nameLookup?: NameLookupPort,
  payloadLoader: PayloadLoader = loadPayload,
): Promise<SlotAssembly> {
  const target = readTarget(step.target);

  switch (action) {
    case "nothing":
    case "knowledge_base.tree":
    case "mental_model.list":
    case "operation.list":
      return ready(null);

    case "recall": {
      const query = recallQuery(step.command);
      if (query === null) {
        return incomplete(
          ["query"],
          t("slots.recall_missing_query"),
        );
      }
      return ready({ query, maxTokens: bank?.recall.maxTokens ?? null });
    }

    case "reflect":
    case "knowledge_base.search":
      return ready({ query: step.command });

    case "retain":
      return await retainSlots(step, target, extractionPort, bank, payloadLoader);

    case "document.delete": {
      const document = await documentIdFor(step, target, extractionPort);
      return document.status === "incomplete" ? document : ready({ documentId: document.id });
    }

    case "knowledge_base.get":
    case "knowledge_base.page_delete": {
      const page = await entityIdFor(step, target, extractionPort, PAGE_ENTITY, bank, nameLookup);
      return page.status === "incomplete" ? page : ready({ pageId: page.id });
    }

    case "knowledge_base.page_create":
      return await pageCreateSlots(step, target, extractionPort);

    case "knowledge_base.page_update":
      return await pageUpdateSlots(step, target, extractionPort, bank, nameLookup);

    case "knowledge_base.folder_create":
      return await folderCreateSlots(step, extractionPort);

    case "mental_model.get":
    case "mental_model.refresh":
    case "mental_model.delete": {
      const model = await entityIdFor(step, target, extractionPort, MODEL_ENTITY, bank, nameLookup);
      return model.status === "incomplete" ? model : ready({ mentalModelId: model.id });
    }

    case "mental_model.create":
      return await mentalModelCreateSlots(step, target, extractionPort);

    case "operation.get":
    case "operation.cancel": {
      const operation = await idFromTargetOrCommand(target?.params.id, extractionPort, step.command, {
        operation_id: t("slots.schema.operation_id"),
      }, "operation_id");
      return operation.status === "incomplete" ? operation : ready({ operationId: operation.id });
    }

    default: {
      // 适配层动作（read/meta）没有 HTTP 槽位；走到这里说明调用方排错了派发层。
      const unhandled: never = action;
      throw new Error(t("slots.unhandled_adapter_action", { action: String(unhandled) }));
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 显式动作的参数物化
//   字段就是调用方点名给出的槽位：不做名称/正文抽取，也不做任何猜测。唯一允许的
//   兜底是「已存在实体的名称 → id」；解析不到或与 id 冲突时在副作用之前拒绝。
// ─────────────────────────────────────────────────────────────

/** 显式动作可用的字段；每个动作只读自己那几项，其余为 undefined。 */
export interface DirectSlotFields {
  readonly query?: string;
  readonly id?: string;
  readonly lookupName?: string;
  readonly name?: string;
  readonly sourceQuery?: string;
  readonly parentId?: string | null;
  readonly tags?: readonly string[];
  readonly refresh?: boolean;
  readonly content?: string;
  readonly file?: string;
}

export interface DirectSlotOptions {
  readonly target: string | null;
  readonly nameLookup?: NameLookupPort;
  /** 测试与微调可整体替换载荷读取；缺省按文件魔数/文本解析。 */
  readonly payloadLoader?: PayloadLoader;
}

/**
 * Wire 字段的一次性读取：显式动作的字段在联合类型里分布在不同成员上，这里按运行时
 * 值取出，非法类型一律当成「没给」，随后由各动作的物化函数报缺参。
 */
export function directSlotFields(input: HindsightToolInput): DirectSlotFields {
  const record: Readonly<Record<string, unknown>> = input as unknown as Readonly<Record<string, unknown>>;
  const parentId = record.parentId;
  return {
    ...(typeof record.query === "string" ? { query: record.query } : {}),
    ...(typeof record.id === "string" ? { id: record.id } : {}),
    ...(typeof record.lookupName === "string" ? { lookupName: record.lookupName } : {}),
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    ...(typeof record.sourceQuery === "string" ? { sourceQuery: record.sourceQuery } : {}),
    ...(parentId === null
      ? { parentId: null }
      : typeof parentId === "string"
        ? { parentId: parentId.trim().length === 0 ? null : parentId }
        : {}),
    ...(Array.isArray(record.tags) ? { tags: record.tags.filter((tag): tag is string => typeof tag === "string") } : {}),
    ...(typeof record.refresh === "boolean" ? { refresh: record.refresh } : {}),
    ...(typeof record.content === "string" ? { content: record.content } : {}),
    ...(typeof record.file === "string" ? { file: record.file } : {}),
  };
}

export async function assembleDirectSlots(
  action: ToolActionId,
  fields: DirectSlotFields,
  bank: BankConfig | null,
  options: DirectSlotOptions,
): Promise<SlotAssembly> {
  const target = readTarget(options.target);

  switch (action) {
    case "nothing":
    case "knowledge_base.tree":
    case "mental_model.list":
    case "operation.list":
      return ready(null);

    case "recall": {
      const query = readString(fields.query);
      if (query === null) {
        return incomplete(["query"], t("slots.direct.recall_query"), "unresolved_intent");
      }
      return ready({ query, maxTokens: bank?.recall.maxTokens ?? null });
    }

    case "reflect":
    case "knowledge_base.search": {
      const query = readString(fields.query);
      return query === null
        ? incomplete(["query"], t("slots.direct.search_query", { action }), "unresolved_intent")
        : ready({ query });
    }

    case "retain":
      return await directRetainSlots(fields, target, bank, options.payloadLoader);

    case "document.delete": {
      const documentId = readString(fields.id) ?? readString(target?.params.doc);
      return documentId === null
        ? incomplete(["document_id"], t("slots.direct.delete_document_id"), "ambiguous_target")
        : ready({ documentId });
    }

    case "knowledge_base.get":
    case "knowledge_base.page_delete": {
      const page = await directEntityId(fields, target, bank, options.nameLookup, PAGE_ENTITY);
      return page.status === "incomplete" ? page : ready({ pageId: page.id });
    }

    case "knowledge_base.page_create": {
      if (bank === null) return incomplete(["bank"], t("slots.direct.no_bank"), "ambiguous_bank");
      const name = readString(fields.name);
      const sourceQuery = readString(fields.sourceQuery);
      if (name === null || sourceQuery === null) {
        return incomplete(
          ["name", "sourceQuery"],
          t("slots.direct.page_create_fields"),
          "unresolved_intent",
        );
      }
      return ready({
        name,
        sourceQuery,
        parentId: fields.parentId === undefined ? null : fields.parentId,
        tags: fields.tags === undefined ? [] : [...fields.tags],
      });
    }

    case "knowledge_base.page_update": {
      const node = await directEntityId(fields, target, bank, options.nameLookup, UPDATE_NODE_ENTITY);
      if (node.status === "incomplete") return node;
      return ready({
        nodeId: node.id,
        name: readString(fields.name),
        sourceQuery: readString(fields.sourceQuery),
        // 省略与 null 是两种语义：省略不改归属，null 移到根。
        parentId: fields.parentId,
        tags: fields.tags === undefined ? null : [...fields.tags],
        refresh: fields.refresh === true,
      });
    }

    case "knowledge_base.folder_create": {
      const name = readString(fields.name);
      return name === null
        ? incomplete(["name"], t("slots.direct.folder_name"), "unresolved_intent")
        : ready({ name, parentId: fields.parentId === undefined ? null : fields.parentId });
    }

    case "mental_model.get":
    case "mental_model.refresh":
    case "mental_model.delete": {
      const model = await directEntityId(fields, target, bank, options.nameLookup, MODEL_ENTITY);
      return model.status === "incomplete" ? model : ready({ mentalModelId: model.id });
    }

    case "mental_model.create": {
      if (bank === null) return incomplete(["bank"], t("slots.direct.no_bank"), "ambiguous_bank");
      const name = readString(fields.name);
      const sourceQuery = readString(fields.sourceQuery);
      if (name === null || sourceQuery === null) {
        return incomplete(
          ["name", "sourceQuery"],
          t("slots.direct.model_create_fields"),
          "unresolved_intent",
        );
      }
      return ready({ name, sourceQuery, tags: fields.tags === undefined ? [] : [...fields.tags] });
    }

    case "operation.get":
    case "operation.cancel": {
      const operationId = readString(fields.id) ?? readString(target?.params.id);
      return operationId === null
        ? incomplete(["operation_id"], t("slots.direct.operation_id", { action }), "ambiguous_target")
        : ready({ operationId });
    }

    case "read": {
      const raw = options.target === null ? null : readString(options.target);
      return raw === null
        ? incomplete(["target"], t("slots.direct.read_target"), "ambiguous_target")
        : ready({ target: raw });
    }

    case "meta.status":
    case "meta.config":
    case "meta.banks":
    case "meta.queue":
    case "meta.help":
      return ready(null);
  }
}

async function directRetainSlots(
  fields: DirectSlotFields,
  target: TargetView | null,
  bank: BankConfig | null,
  payloadLoader: PayloadLoader | undefined,
): Promise<SlotAssembly> {
  if (bank === null) return incomplete(["bank"], t("slots.retain.no_bank"), "ambiguous_bank");
  const hasContent = fields.content !== undefined;
  const hasFile = fields.file !== undefined;
  if (hasContent === hasFile) {
    return incomplete(["content"], t("slots.retain.xor"), "unresolved_intent");
  }

  const step: DecomposedStep = {
    command: "",
    payload: fields.content ?? null,
    file: fields.file ?? null,
    target: null,
  };
  const payload: PayloadLoad =
    payloadLoader === undefined
      ? await loadTypedPayload(fields, bank)
      : await payloadLoader(step, bank);
  if (payload.status === "incomplete") return payload;
  if (isBlankRetainPayload(payload.content)) {
    return incomplete(["content"], t("slots.retain.blank"), "unresolved_intent");
  }
  if (isRetainScaffold(payload.content, bank)) {
    return incomplete(["content"], t("slots.retain.scaffold"), "unresolved_intent");
  }

  let tags = [...bank.retain.constantTags];
  if (typeof payload.content === "string") tags = extractTagsFromFrontmatter(payload.content, tags);
  for (const tag of fields.tags ?? []) {
    if (!tags.includes(tag)) tags.push(tag);
  }

  return ready({
    content: payload.content,
    payloadKind: payload.payloadKind,
    context: null,
    documentId: readString(fields.id) ?? readString(target?.params.doc),
    tags,
    observationScopes: bank.retain.scopes,
  });
}

async function loadTypedPayload(fields: DirectSlotFields, bank: BankConfig): Promise<PayloadLoad> {
  try {
    const payload = await buildTypedRetainPayload({ content: fields.content, file: fields.file }, bank.id);
    if (payload === null) {
      return {
        status: "incomplete",
        missing: ["content"],
        reason: t("slots.no_payload_source"),
        hintScenario: "unresolved_intent",
      };
    }
    return { status: "ok", content: payload.content, payloadKind: payload.payloadKind };
  } catch (error) {
    return {
      status: "incomplete",
      missing: ["content"],
      reason: error instanceof Error ? error.message : String(error),
      hintScenario: "unresolved_intent",
    };
  }
}

/**
 * 已存在实体的 id 解析：`id` → target 叶子 → `lookupName`。
 * 同时给 id 与 lookupName 时，名称必须解析到同一个 id，否则是冲突而不是猜测。
 */
async function directEntityId(
  fields: DirectSlotFields,
  target: TargetView | null,
  bank: BankConfig | null,
  nameLookup: NameLookupPort | undefined,
  spec: EntitySpec,
): Promise<IdResolution> {
  const fromId = readString(fields.id);
  const fromTarget = readString(target?.params.id);
  const lookup = readString(fields.lookupName);

  if (fromId !== null && lookup !== null) {
    const resolved = await resolveLookup(lookup, spec, bank, nameLookup);
    if (resolved.status === "ok" && resolved.id !== fromId) {
      return {
        status: "incomplete",
        missing: ["id", "lookupName"],
        reason: t("slots.entity.id_conflict", {
          id: fromId,
          name: lookup,
          resolved: resolved.id,
          label: t(spec.label),
        }),
        hintScenario: "ambiguous_target",
      };
    }
    if (resolved.status === "incomplete" && resolved.hintScenario === "not_found") return resolved;
  }

  if (fromId !== null) return { status: "ok", id: fromId };
  if (fromTarget !== null) return { status: "ok", id: fromTarget };
  if (lookup !== null) return await resolveLookup(lookup, spec, bank, nameLookup);

  return {
    status: "incomplete",
    missing: [spec.slot],
    reason: t("slots.entity.missing_id", { label: t(spec.label) }),
    hintScenario: "ambiguous_target",
  };
}

async function resolveLookup(
  lookup: string,
  spec: EntitySpec,
  bank: BankConfig | null,
  nameLookup: NameLookupPort | undefined,
): Promise<IdResolution> {
  if (bank === null || nameLookup === undefined) {
    return {
      status: "incomplete",
      missing: [spec.slot],
      reason: t("slots.entity.no_lookup", {
        label: t(spec.label),
        name: lookup,
        slot: spec.slot,
      }),
      hintScenario: "unresolved_intent",
    };
  }
  const id =
    spec.kind === "page"
      ? await nameLookup.resolveKnowledgePageId(bank.bankId, lookup)
      : await nameLookup.resolveMentalModelId(bank.bankId, lookup);
  if (id === null) {
    return {
      status: "incomplete",
      missing: [spec.slot],
      reason: t("slots.entity.not_found", { name: lookup, label: t(spec.label) }),
      hintScenario: "not_found",
    };
  }
  return { status: "ok", id };
}

function ready(params: ActionParams): SlotAssembly {
  return { status: "ready", params };
}

function incomplete(missing: readonly string[], reason: string, hintScenario?: SlotHintScenario): SlotAssembly {
  return { status: "incomplete", missing, reason, ...(hintScenario === undefined ? {} : { hintScenario }) };
}

// ─────────────────────────────────────────────────────────────
// 各动作
// ─────────────────────────────────────────────────────────────

/** 从指令原文中提取显式的 kind:* 或 project:* 标签，让调用方在 intent 里直接表达分类。 */
const EXPLICIT_TAG_PATTERN = /\b(kind|project|status|source|topic):([a-zA-Z0-9_\-]+)/g;

function extractTagsFromIntent(command: string, existing: readonly string[]): string[] {
  const tags = new Set(existing);
  for (const match of command.matchAll(EXPLICIT_TAG_PATTERN)) {
    if (match[1] !== undefined && match[2] !== undefined) {
      tags.add(`${match[1]}:${match[2]}`);
    }
  }
  return [...tags];
}

/** 从 markdown frontmatter 中提取 type/kind/tags 字段，扩展 retain tags。 */
function extractTagsFromFrontmatter(payload: string, existing: readonly string[]): string[] {
  const tags = new Set(existing);
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(payload);
  if (match === null || match[1] === undefined) return [...tags];
  const frontmatter = match[1];

  const typeMatch = /^(?:type|kind):\s*(\S+)\s*$/m.exec(frontmatter);
  const rawType = typeMatch?.[1];
  if (rawType !== undefined) {
    tags.add(`kind:${rawType}`);
  }

  const tagsInlineMatch = /^tags:\s*\[([^\]]*)\]\s*$/m.exec(frontmatter);
  const rawTags = tagsInlineMatch?.[1];
  if (rawTags !== undefined) {
    for (const raw of rawTags.split(",")) {
      const tag = raw.trim().replace(/^["']|["']$/g, "");
      if (tag.length > 0) tags.add(tag);
    }
  }

  const tagsBlock = /^tags:\s*$/m.exec(frontmatter);
  if (tagsBlock !== null) {
    const after = frontmatter.slice((tagsBlock.index ?? 0) + tagsBlock[0].length);
    for (const line of after.split(/\r?\n/)) {
      const item = /^[\s-]+([^\s#].*?)\s*$/.exec(line);
      if (item === null || item[1] === undefined) break;
      tags.add(item[1].trim().replace(/^["']|["']$/g, ""));
    }
  }

  return [...tags];
}

async function retainSlots(
  step: DecomposedStep,
  target: TargetView | null,
  extractionPort: SlotExtractionPort | undefined,
  bank: BankConfig | undefined,
  payloadLoader: PayloadLoader,
): Promise<SlotAssembly> {
  if (bank === undefined) return incomplete(["bank"], t("slots.retain.no_bank_config"));

  const payload = await payloadLoader(step, bank);
  if (payload.status === "incomplete") return payload;

  const content = await retainedContent(payload, step, extractionPort, bank);
  if (content === null) {
    return incomplete(["content"], t("slots.retain.no_content"));
  }

  // 标签聚合：constantTags 为底座，frontmatter 与指令里显式写出的 kind:* / project:* 逐层并入
  let tags = [...bank.retain.constantTags];
  tags = extractTagsFromIntent(step.command, tags);
  if (typeof content.content === "string") {
    tags = extractTagsFromFrontmatter(content.content, tags);
  }

  return ready({
    content: content.content,
    payloadKind: content.payloadKind,
    // 指令原文写进 context 会被服务端抽成「用户要求保留…」这类元事实，污染领域知识。
    context: null,
    documentId: target?.params.doc ?? null,
    tags,
    observationScopes: bank.retain.scopes,
  });
}

async function retainedContent(
  payload: Extract<PayloadLoad, { status: "ok" }>,
  step: DecomposedStep,
  extractionPort: SlotExtractionPort | undefined,
  bank: BankConfig,
): Promise<{ readonly content: string | ContentBlock[]; readonly payloadKind: RetainPayloadKind } | null> {
  const empty = typeof payload.content === "string" ? payload.content.trim().length === 0 : payload.content.length === 0;
  if (!empty) {
    return isRetainScaffold(payload.content, bank)
      ? null
      : { content: payload.content, payloadKind: payload.payloadKind };
  }
  // 空载荷且确实没有文件或正文：最后让提取器从指令里切一段结论，切不出来就报缺正文。
  if (step.file !== null || step.payload !== null) return null;
  const extracted = await extract(extractionPort, step.command, {
    content: t("slots.schema.content"),
  });
  const fallback = readString(extracted.content);
  if (fallback === null || isRetainScaffold(fallback, bank)) return null;
  return { content: fallback, payloadKind: "inline" };
}

// ─────────────────────────────────────────────────────────────
// 名称兜底
//   槽位提取器没给出 id/名称时，用中文与英文里最常见的几种命名句式直接切原文：
//   模型漏抽一次名称不该让整条请求变成一句「缺少 id」。
// ─────────────────────────────────────────────────────────────

const KNOWLEDGE_PAGE_NAME_PATTERNS: readonly RegExp[] = [
  /(?:名为|叫(?:做)?)[「“"']?([^」”"'\s,，。]+)[」”"']?(?:的)?/,
  /(?:页名|页面|标题)(?:[为是][:：]?|[:：])[「“"']?([^」”"'\s,，。]+)[」”"']?/,
  /(?:知识页)[:：]\s*[「“"']?([^」”"'\s,，。]+)[」”"']?/,
  /(?:知识页|页面)\s*[「“"']([^」”"']{2,40})[」”"']/,
  /(?:创建|新建|建)(?:一[页篇张个])?\s*[「“"']([^」”"']{2,40})[」”"']/,
];

const MENTAL_MODEL_NAME_PATTERNS: readonly RegExp[] = [
  /(?:名为|叫(?:做)?)[「“"']?([^」”"'\s,，。]+)[」”"']?(?:的)?/,
  /(?:名称|名字)[为是][:：]?[「“"']?([^」”"'\s,，。]+)[」”"']?/,
  /(?:心智模型|模型)[:：]\s*[「“"']?([^」”"'\s,，。]+)[」”"']?/,
  /[「“"']([^」”"']{2,40})[」”"'](?:的新?心智模型)/,
  /(?:心智模型|模型)\s*[「“"']([^」”"']{2,40})[」”"']/,
];

/** 跨实体的保守命名句式：只在点名实体名、而不是点名某个 id 时才算数。 */
const COMMON_NAME_PATTERNS: readonly RegExp[] = [
  /(?:名为|名字(?:叫|是)|叫做?)\s*[「“"'《]?([^」”"'》\s,，。；;:：]{1,60})[」”"'》]?/,
  /\bnamed\s+["“'「]?([^"”'」\s,.;:]{1,60})/i,
  /\bnames?\s*(?:is|[:=])\s*["“'「]?([^"”'」\s,.;]{1,60})/i,
];

const PAGE_NAME_PATTERNS: readonly RegExp[] = [...KNOWLEDGE_PAGE_NAME_PATTERNS, ...COMMON_NAME_PATTERNS];
const MODEL_NAME_PATTERNS: readonly RegExp[] = [...MENTAL_MODEL_NAME_PATTERNS, ...COMMON_NAME_PATTERNS];

function nameFromCommand(command: string, patterns: readonly RegExp[]): string | null {
  for (const pattern of patterns) {
    const captured = pattern.exec(command)?.[1]?.trim();
    if (captured !== undefined && captured.length > 0) return captured;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// 名称 → id
//   读/改/删一个已存在的页面或模型时，用户给名字是常态；id 只是其中一种写法。
// ─────────────────────────────────────────────────────────────

export interface NameLookupPort {
  resolveMentalModelId(bankId: string, name: string): Promise<string | null>;
  resolveKnowledgePageId(bankId: string, name: string): Promise<string | null>;
}

interface EntitySpec {
  readonly kind: "page" | "model";
  /** 提取器里的 id 槽位名。 */
  readonly slot: string;
  readonly label: MessageKey;
  readonly idHint: MessageKey;
  readonly patterns: readonly RegExp[];
}

const PAGE_ENTITY: EntitySpec = {
  kind: "page",
  slot: "page_id",
  label: "slots.entity.page_label",
  idHint: "slots.entity.page_id_hint",
  patterns: PAGE_NAME_PATTERNS,
};

const UPDATE_NODE_ENTITY: EntitySpec = {
  kind: "page",
  slot: "node_id",
  label: "slots.entity.page_label",
  idHint: "slots.entity.update_node_id_hint",
  patterns: PAGE_NAME_PATTERNS,
};

const MODEL_ENTITY: EntitySpec = {
  kind: "model",
  slot: "mental_model_id",
  label: "slots.entity.model_label",
  idHint: "slots.entity.model_id_hint",
  patterns: MODEL_NAME_PATTERNS,
};

async function entityIdFor(
  step: DecomposedStep,
  target: TargetView | null,
  extractionPort: SlotExtractionPort | undefined,
  spec: EntitySpec,
  bank: BankConfig | undefined,
  nameLookup: NameLookupPort | undefined,
): Promise<IdResolution> {
  const extracted = await extract(extractionPort, step.command, {
    [spec.slot]: t(spec.idHint),
    name: t("slots.schema.entity_name", { label: t(spec.label) }),
  });
  return await resolveEntityId(step, target, spec, extracted, bank, nameLookup);
}

async function resolveEntityId(
  step: DecomposedStep,
  target: TargetView | null,
  spec: EntitySpec,
  extracted: Readonly<Record<string, unknown>>,
  bank: BankConfig | undefined,
  nameLookup: NameLookupPort | undefined,
): Promise<IdResolution> {
  const fromTarget = target?.params.id;
  if (fromTarget !== undefined && fromTarget.length > 0) return { status: "ok", id: fromTarget };

  const extractedId = readString(extracted[spec.slot]);
  if (extractedId !== null) return { status: "ok", id: extractedId };

  const name = readString(extracted.name) ?? nameFromCommand(step.command, spec.patterns);
  if (name === null) {
    return {
      status: "incomplete",
      missing: [spec.slot],
      reason: t("slots.entity.missing_id_name", { label: t(spec.label) }),
    };
  }
  return await resolveByName(name, spec, bank, nameLookup);
}

async function resolveByName(
  name: string,
  spec: EntitySpec,
  bank: BankConfig | undefined,
  nameLookup: NameLookupPort | undefined,
): Promise<IdResolution> {
  if (nameLookup === undefined || bank === undefined) {
    return {
      status: "incomplete",
      missing: [spec.slot],
      reason: t("slots.entity.no_lookup_target", {
        label: t(spec.label),
        name,
        slot: spec.slot,
      }),
    };
  }
  const id =
    spec.kind === "page"
      ? await nameLookup.resolveKnowledgePageId(bank.bankId, name)
      : await nameLookup.resolveMentalModelId(bank.bankId, name);
  if (id === null) {
    return {
      status: "incomplete",
      missing: [spec.slot],
      reason: t("slots.entity.not_found_target", {
        name,
        label: t(spec.label),
        slot: spec.slot,
      }),
    };
  }
  return { status: "ok", id };
}

// ─────────────────────────────────────────────────────────────
// 文档 id
//   文档的门牌就是 `:bank/documents/:doc`，id 本身可以是带目录的相对路径，
//   所以只能在指令里认「文档 / document 后面紧跟的那一段」或一个裸 UUID，不猜。
// ─────────────────────────────────────────────────────────────

const DOCUMENT_ID_AFTER_NOUN = /(?:document|doc|文档)\s*(?:id\s*)?[:=#]?\s*([0-9A-Za-z][0-9A-Za-z._/-]{3,})/i;
const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function documentIdFromCommand(command: string): string | null {
  const named = DOCUMENT_ID_AFTER_NOUN.exec(command)?.[1]?.replace(/[.,;:)\]]+$/, "");
  if (named !== undefined && named.length > 0) return named;
  return UUID_ANYWHERE.exec(command)?.[0] ?? null;
}

async function documentIdFor(
  step: DecomposedStep,
  target: TargetView | null,
  extractionPort: SlotExtractionPort | undefined,
): Promise<IdResolution> {
  const fromTarget = target?.params.doc;
  if (fromTarget !== undefined && fromTarget.length > 0) return { status: "ok", id: fromTarget };

  const extracted = await extract(extractionPort, step.command, {
    document_id: t("slots.schema.document_id"),
  });
  const fromExtraction = readString(extracted.document_id);
  if (fromExtraction !== null) return { status: "ok", id: fromExtraction };

  const fromCommand = documentIdFromCommand(step.command);
  if (fromCommand !== null) return { status: "ok", id: fromCommand };

  return {
    status: "incomplete",
    missing: ["document_id"],
    reason: t("slots.document.missing"),
  };
}

// ─────────────────────────────────────────────────────────────
// 创建：target 里的 id 段只有像名字时才能当名称
// ─────────────────────────────────────────────────────────────

/** 服务端生成的 id 段：拿它当页面/模型名称只会得到一串机器编号。 */
const GENERATED_ID_SEGMENT = /^(?:kp|mm|op|doc)-/i;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function seedNameFromTarget(id: string | null): string | null {
  if (id === null) return null;
  const segment = lastNameSegment(id);
  if (segment.length === 0 || GENERATED_ID_SEGMENT.test(segment) || UUID_SEGMENT.test(segment)) return null;
  return segment;
}

async function pageCreateSlots(
  step: DecomposedStep,
  target: TargetView | null,
  extractionPort: SlotExtractionPort | undefined,
): Promise<SlotAssembly> {
  const pageId = target?.params.id ?? null;
  let name = seedNameFromTarget(pageId);
  let sourceQuery = step.command;
  let parentId: string | null = null;
  let tags: readonly string[] = [];

  if (name === null) {
    const extracted = await extract(extractionPort, step.command, {
      name: t("slots.schema.page_name"),
      source_query: t("slots.schema.page_source_query"),
      parent_id: t("slots.schema.parent_id"),
      tags: t("slots.schema.page_tags"),
    });
    name = readString(extracted.name) ?? nameFromCommand(step.command, KNOWLEDGE_PAGE_NAME_PATTERNS);
    sourceQuery = readString(extracted.source_query) ?? sourceQuery;
    parentId = readString(extracted.parent_id) ?? parentId;
    tags = readStringArray(extracted.tags) ?? tags;
  }

  if (name === null) {
    return incomplete(["name"], t("slots.page_name_missing"));
  }
  return ready({ name, sourceQuery, parentId, tags });
}

// ─────────────────────────────────────────────────────────────
// 页面更新：构建/刷新已存在页面，或改标题、取材问题、归属、标签
// ─────────────────────────────────────────────────────────────

const PAGE_REFRESH = /构建|重建|重新生成|刷新|重新构建|refresh|rebuild|build/i;
const SOURCE_QUERY_UPDATE =
  /(?:取材问题|取材的问?题|source\s*query|source_query|question)\s*(?:改为|改成|换成|更新为|设为|调整成|[:：]|to\s+|->|→)\s*[「“"'《]?([^」”"'》\n]{1,200})[」”"'》]?/i;
const NAME_UPDATE =
  /(?:重命名为|重命名成|改名为|改名成|名字(?:改成|改为|换成)|标题(?:改成|改为|换成)|rename\s+to)\s*[「“"'《]?([^」”"'》\n]{1,80})[」”"'》]?/i;
/** 后半个分句是另一件事（「…，然后刷新」），不该混进取材问题。 */
const TRAILING_CLAUSE = /[，,;；]\s*(?:然后|接着|随后|再|并且|同时|and\s+then|then)[\s\S]*$/i;

function patchValueFromCommand(command: string, pattern: RegExp): string | null {
  const captured = pattern.exec(command)?.[1];
  if (captured === undefined) return null;
  const cleaned = captured.replace(TRAILING_CLAUSE, "").replace(/^[\s,，:：、]+|[\s,，。;；]+$/g, "");
  return cleaned.length === 0 ? null : cleaned;
}

async function pageUpdateSlots(
  step: DecomposedStep,
  target: TargetView | null,
  extractionPort: SlotExtractionPort | undefined,
  bank: BankConfig | undefined,
  nameLookup: NameLookupPort | undefined,
): Promise<SlotAssembly> {
  const refresh = PAGE_REFRESH.test(step.command);

  const extracted = await extract(extractionPort, step.command, {
    node_id: t("slots.schema.update_node_id"),
    name: t("slots.schema.update_page_name"),
    new_name: t("slots.schema.new_name"),
    source_query: t("slots.schema.new_source_query"),
    parent_id: t("slots.schema.new_parent_id"),
    tags: t("slots.schema.new_tags"),
  });

  const node = await resolveEntityId(step, target, UPDATE_NODE_ENTITY, extracted, bank, nameLookup);
  if (node.status === "incomplete") return node;

  const name = readString(extracted.new_name) ?? patchValueFromCommand(step.command, NAME_UPDATE);
  const sourceQuery = readString(extracted.source_query) ?? patchValueFromCommand(step.command, SOURCE_QUERY_UPDATE);
  const extractedParent = readString(extracted.parent_id);
  const parentId: string | null | undefined = extractedParent === null ? undefined : extractedParent;
  const tags = readStringArray(extracted.tags);

  if (name === null && sourceQuery === null && parentId === undefined && tags === null && !refresh) {
    return incomplete(["patch"], t("slots.page_patch_missing"));
  }
  return ready({ nodeId: node.id, name, sourceQuery, parentId, tags, refresh });
}

async function folderCreateSlots(
  step: DecomposedStep,
  extractionPort: SlotExtractionPort | undefined,
): Promise<SlotAssembly> {
  const extracted = await extract(extractionPort, step.command, {
    name: t("slots.schema.folder_name"),
    parent_id: t("slots.schema.parent_id"),
  });
  const name = readString(extracted.name);
  if (name === null) return incomplete(["name"], t("slots.folder_name_missing"));
  return ready({ name, parentId: readString(extracted.parent_id) });
}

async function mentalModelCreateSlots(
  step: DecomposedStep,
  target: TargetView | null,
  extractionPort: SlotExtractionPort | undefined,
): Promise<SlotAssembly> {
  const modelId = target?.params.id ?? null;
  let name = seedNameFromTarget(modelId);
  let sourceQuery = step.command;
  let tags: readonly string[] = [];

  if (name === null) {
    const extracted = await extract(extractionPort, step.command, {
      name: t("slots.schema.model_name"),
      source_query: t("slots.schema.model_source_query"),
      tags: t("slots.schema.model_tags"),
    });
    name = readString(extracted.name) ?? nameFromCommand(step.command, MENTAL_MODEL_NAME_PATTERNS);
    sourceQuery = readString(extracted.source_query) ?? sourceQuery;
    tags = readStringArray(extracted.tags) ?? tags;
  }

  if (name === null) {
    return incomplete(["name"], t("slots.model_name_missing"));
  }
  return ready({ name, sourceQuery, tags });
}

type IdResolution =
  | { readonly status: "ok"; readonly id: string }
  | {
      readonly status: "incomplete";
      readonly missing: readonly string[];
      readonly reason: string;
      readonly hintScenario?: SlotHintScenario;
    };

async function idFromTargetOrCommand(
  fromTarget: string | undefined,
  extractionPort: SlotExtractionPort | undefined,
  command: string,
  schema: Readonly<Record<string, string>>,
  slot: string,
): Promise<IdResolution> {
  if (fromTarget !== undefined && fromTarget.length > 0) return { status: "ok", id: fromTarget };
  if (extractionPort === undefined) {
    return {
      status: "incomplete",
      missing: [slot],
      reason: t("slots.id_missing_with_target", { slot }),
    };
  }
  const extracted = await extract(extractionPort, command, schema);
  const value = readString(extracted[slot]);
  if (value === null) {
    return { status: "incomplete", missing: [slot], reason: t("slots.id_missing", { slot }) };
  }
  return { status: "ok", id: value };
}

// ─────────────────────────────────────────────────────────────
// 召回查询词
// ─────────────────────────────────────────────────────────────

const RECALL_LEAD =
  /^\s*(?:please\s+|请\s*|帮我\s*|帮忙\s*)*(?:recall|search|look\s*up|召回|回忆|查一下|查一查|查查|搜索|搜一下|检索|找一下)\s*(?:一下|下|看看|看下)?\s*[:：,，、\-—]?\s*/i;
const EDGE_PUNCTUATION = /^[\s,，.。、;；:：!！?？\-—]+|[\s,，.。、;；:：\-—]+$/g;

/** 裸 recall 不是一次查询：切掉动词后没有剩余，就该报缺 query 而不是全域宽召回。 */
function recallQuery(command: string): string | null {
  const query = command.replace(RECALL_LEAD, "").replace(EDGE_PUNCTUATION, "").trim();
  return query.length === 0 ? null : query;
}

// ─────────────────────────────────────────────────────────────
// 提取器与取值
// ─────────────────────────────────────────────────────────────

async function extract(
  extractionPort: SlotExtractionPort | undefined,
  command: string,
  schema: Readonly<Record<string, string>>,
): Promise<Record<string, unknown>> {
  if (extractionPort === undefined) return {};
  const extraction = await extractionPort(command, schema);
  const values: Record<string, unknown> = { ...(extraction.values ?? {}) };
  for (const [slot, span] of Object.entries(extraction.spans)) {
    const [start, end] = span;
    // 区间来自模型：越界或倒序一律丢弃，绝不把错误区间切成脏正文。
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    if (start < 0 || end > command.length || start >= end) continue;
    values[slot] = command.slice(start, end);
  }
  return values;
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function readStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const strings = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return strings.length === 0 ? null : strings;
}

// ─────────────────────────────────────────────────────────────
// 目标路径
// ─────────────────────────────────────────────────────────────

interface TargetView {
  readonly bank: string | null;
  readonly params: Readonly<Record<string, string>>;
}

function readTarget(target: string | null): TargetView | null {
  if (target === null) return null;
  const matched = matchPath(target);
  return matched === null ? null : { bank: matched.bank, params: matched.params };
}

function lastNameSegment(id: string): string {
  const segments = id.split("/").filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? id;
}
