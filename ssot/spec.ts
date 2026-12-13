/**
 * omp-hindsight 的唯一事实源（Single Source of Truth）。
 *
 * 规则：本文件里每个常量的**取值**都在全仓唯一。代码、配置校验、judge 题目、
 * 文档表格、测试断言一律从这里派生，不得各自复述一份。要改行为，先改这里，
 * 让 `ssot/check.ts` 把不一致的地方指出来。
 *
 * 派生关系见 `ssot/README.md`。不变量见本文件 INVARIANTS。
 */

export const SPEC_VERSION = "3.0.0";

// ─────────────────────────────────────────────────────────────
// 1. 工具参数与操作目录
// ─────────────────────────────────────────────────────────────

export interface ToolParamSpec {
  readonly type: "string" | "number" | "boolean" | "string[]" | "string|null";
  /** Required on the legacy branch, or on every explicit action when true. */
  readonly required: boolean;
  readonly description: string;
}

/** The finite provider wire shape. Action-specific applicability lives in TOOL_ACTIONS. */
export const TOOL_PARAMETERS: Readonly<Record<string, ToolParamSpec>> = {
  action: {
    type: "string",
    required: false,
    description: "Canonical explicit action ID. When supplied, it takes precedence over intent.",
  },
  intent: {
    type: "string",
    required: false,
    description: "Legacy natural-language intent; required only when action is omitted.",
  },
  content: {
    type: "string",
    required: false,
    description: "Optional large text body; isolated from legacy classification.",
  },
  file: {
    type: "string",
    required: false,
    description: "Optional local file path read directly by the plugin.",
  },
  target: {
    type: "string",
    required: false,
    description: "Optional bank short name or registered hindsight:// target.",
  },
  query: { type: "string", required: false, description: "Nonblank retrieval or synthesis query." },
  id: { type: "string", required: false, description: "Document, node, model, or operation ID." },
  lookupName: { type: "string", required: false, description: "Exact current node name within the selected bank." },
  name: { type: "string", required: false, description: "New page, folder, or mental-model name." },
  sourceQuery: { type: "string", required: false, description: "Source query used to create or refresh an entity." },
  parentId: { type: "string|null", required: false, description: "Parent node ID; null moves a page to root. Omission leaves it unchanged." },
  tags: { type: "string[]", required: false, description: "Tags; an explicit empty array clears tags." },
  refresh: { type: "boolean", required: false, description: "Refresh the backing model after patching a knowledge page." },
} as const;

// ─────────────────────────────────────────────────────────────
// 1.1 操作目录
//    模型能通过 `hindsight` 工具或资源树触达的每一种动作。
//    judge 的选项集合、工具的参数校验、返回路径、审批级别都从这里生成。
// ─────────────────────────────────────────────────────────────

export const OPERATION_IDS = [
  "recall",
  "reflect",
  "read",
  "retain",
  "document",
  "document.delete",
  "entities",
  "knowledge_base",
  "mental_model",
  "bank",
  "attachment",
  "nothing",
] as const;

export type OperationId = (typeof OPERATION_IDS)[number];

// ─────────────────────────────────────────────────────────────
// 1.2 Executable actions: the single identity for routing and execution
// ─────────────────────────────────────────────────────────────

export type ToolDisposition = "http" | "recall" | "meta" | "url" | "noop";

export interface ToolFieldSpec {
  readonly type: ToolParamSpec["type"];
  readonly required?: boolean;
  readonly description?: string;
}

export interface ToolActionSpec {
  readonly effect: "read" | "write";
  readonly disposition: ToolDisposition;
  readonly target: "bank" | "plugin" | "none";
  readonly fields: Readonly<Record<string, ToolFieldSpec>>;
  /** Every group requires at least one member; retain's alternatives are XOR. */
  readonly requiredAlternatives?: readonly (readonly string[])[];
  readonly returns: readonly string[];
  readonly summary: string;
}

const TOOL_ACTIONS_LITERAL = {
  recall: {
    effect: "read", disposition: "recall", target: "bank",
    fields: { query: { type: "string", required: true } },
    returns: [":bank/facts/:id", ":bank/chunks/:id"], summary: "Federated evidence retrieval.",
  },
  reflect: {
    effect: "read", disposition: "http", target: "bank",
    fields: { query: { type: "string", required: true } },
    returns: [":bank/facts/:id"], summary: "Synthesize an answer with fact links.",
  },
  "knowledge_base.search": {
    effect: "read", disposition: "http", target: "bank",
    fields: { query: { type: "string", required: true } },
    returns: [":bank/knowledge-base/pages/:id"], summary: "Search knowledge-base pages.",
  },
  retain: {
    effect: "write", disposition: "http", target: "bank",
    fields: { content: { type: "string" }, file: { type: "string" }, id: { type: "string" }, tags: { type: "string[]" } },
    requiredAlternatives: [["content", "file"]],
    returns: [":bank/documents/:doc", ":bank/operations/:id"], summary: "Retain exactly one typed payload source.",
  },
  "document.delete": {
    effect: "write", disposition: "http", target: "bank",
    fields: { id: { type: "string" } }, requiredAlternatives: [["id", "target"]],
    returns: [":bank/documents"], summary: "Delete a document by ID or document leaf.",
  },
  "knowledge_base.tree": {
    effect: "read", disposition: "http", target: "bank", fields: {},
    returns: [":bank/knowledge-base"], summary: "Read a bank's knowledge-base tree.",
  },
  "mental_model.list": {
    effect: "read", disposition: "http", target: "bank", fields: {},
    returns: [":bank/mental-models"], summary: "List user-visible mental models.",
  },
  "operation.list": {
    effect: "read", disposition: "http", target: "bank", fields: {},
    returns: [":bank/operations"], summary: "List bank operations.",
  },
  "knowledge_base.get": {
    effect: "read", disposition: "http", target: "bank",
    fields: { id: { type: "string" }, lookupName: { type: "string" } },
    requiredAlternatives: [["id", "lookupName", "target"]],
    returns: [":bank/knowledge-base/pages/:id"], summary: "Read a knowledge page.",
  },
  "knowledge_base.page_delete": {
    effect: "write", disposition: "http", target: "bank",
    fields: { id: { type: "string" }, lookupName: { type: "string" } },
    requiredAlternatives: [["id", "lookupName", "target"]],
    returns: [":bank/knowledge-base"], summary: "Delete a knowledge page.",
  },
  "knowledge_base.page_create": {
    effect: "write", disposition: "http", target: "bank",
    fields: { name: { type: "string", required: true }, sourceQuery: { type: "string", required: true }, parentId: { type: "string|null" }, tags: { type: "string[]" } },
    returns: [":bank/knowledge-base/pages/:id", ":bank/operations/:id"], summary: "Create a knowledge page and optional build operation.",
  },
  "knowledge_base.folder_create": {
    effect: "write", disposition: "http", target: "bank",
    fields: { name: { type: "string", required: true }, parentId: { type: "string|null" } },
    returns: [":bank/knowledge-base"], summary: "Create a knowledge-base folder.",
  },
  "knowledge_base.page_update": {
    effect: "write", disposition: "http", target: "bank",
    fields: { id: { type: "string" }, lookupName: { type: "string" }, name: { type: "string" }, sourceQuery: { type: "string" }, parentId: { type: "string|null" }, tags: { type: "string[]" }, refresh: { type: "boolean" } },
    requiredAlternatives: [["id", "lookupName", "target"], ["name", "sourceQuery", "parentId", "tags", "refresh"]],
    returns: [":bank/knowledge-base/pages/:id", ":bank/operations/:id"], summary: "Patch an existing page; refresh-only is valid.",
  },
  "mental_model.get": {
    effect: "read", disposition: "http", target: "bank",
    fields: { id: { type: "string" }, lookupName: { type: "string" } },
    requiredAlternatives: [["id", "lookupName", "target"]],
    returns: [":bank/mental-models/:id"], summary: "Read a mental model.",
  },
  "mental_model.refresh": {
    effect: "write", disposition: "http", target: "bank",
    fields: { id: { type: "string" }, lookupName: { type: "string" } },
    requiredAlternatives: [["id", "lookupName", "target"]],
    returns: [":bank/mental-models/:id", ":bank/operations/:id"], summary: "Refresh a mental model.",
  },
  "mental_model.delete": {
    effect: "write", disposition: "http", target: "bank",
    fields: { id: { type: "string" }, lookupName: { type: "string" } },
    requiredAlternatives: [["id", "lookupName", "target"]],
    returns: [":bank/mental-models"], summary: "Delete a mental model.",
  },
  "mental_model.create": {
    effect: "write", disposition: "http", target: "bank",
    fields: { name: { type: "string", required: true }, sourceQuery: { type: "string", required: true }, tags: { type: "string[]" } },
    returns: [":bank/mental-models/:id", ":bank/operations/:id"], summary: "Create a mental model.",
  },
  "operation.get": {
    effect: "read", disposition: "http", target: "bank",
    fields: { id: { type: "string" } }, requiredAlternatives: [["id", "target"]],
    returns: [":bank/operations/:id"], summary: "Read an operation.",
  },
  "operation.cancel": {
    effect: "write", disposition: "http", target: "bank",
    fields: { id: { type: "string" } }, requiredAlternatives: [["id", "target"]],
    returns: [":bank/operations/:id", ":bank/documents"], summary: "Cancel an operation, including completed-retain rollback semantics.",
  },
  read: {
    effect: "read", disposition: "url", target: "bank",
    fields: { target: { type: "string", required: true } }, requiredAlternatives: [["target"]], returns: [":bank"],
    summary: "Read any registered hindsight:// resource as the caller.",
  },
  "meta.status": { effect: "read", disposition: "meta", target: "plugin", fields: {}, returns: ["plugin/status.json"], summary: "Cached runtime status; no HTTP." },
  "meta.config": { effect: "read", disposition: "meta", target: "plugin", fields: {}, returns: ["plugin/config"], summary: "Masked configuration; no HTTP." },
  "meta.banks": { effect: "read", disposition: "meta", target: "plugin", fields: {}, returns: [""], summary: "Configured accessible bank inventory." },
  "meta.queue": { effect: "read", disposition: "meta", target: "plugin", fields: {}, returns: ["queue"], summary: "Local retry queue." },
  "meta.help": { effect: "read", disposition: "meta", target: "plugin", fields: {}, returns: ["plugin/operations"], summary: "Generated usage guidance." },
  nothing: { effect: "read", disposition: "noop", target: "none", fields: {}, returns: [], summary: "Explicit no-op." },
} as const satisfies Record<string, ToolActionSpec>;

export const TOOL_ACTIONS: Readonly<Record<string, ToolActionSpec>> = TOOL_ACTIONS_LITERAL;
export type ToolActionId = keyof typeof TOOL_ACTIONS_LITERAL;
export type HttpActionId = { [K in ToolActionId]: (typeof TOOL_ACTIONS_LITERAL)[K]["disposition"] extends "http" ? K : never }[ToolActionId];
export type RecallActionId = { [K in ToolActionId]: (typeof TOOL_ACTIONS_LITERAL)[K]["disposition"] extends "recall" ? K : never }[ToolActionId];
export type MetaActionId = { [K in ToolActionId]: (typeof TOOL_ACTIONS_LITERAL)[K]["disposition"] extends "meta" ? K : never }[ToolActionId];
export type UrlActionId = { [K in ToolActionId]: (typeof TOOL_ACTIONS_LITERAL)[K]["disposition"] extends "url" ? K : never }[ToolActionId];
export type NoopActionId = { [K in ToolActionId]: (typeof TOOL_ACTIONS_LITERAL)[K]["disposition"] extends "noop" ? K : never }[ToolActionId];
export type WriteActionId = { [K in ToolActionId]: (typeof TOOL_ACTIONS_LITERAL)[K]["effect"] extends "write" ? K : never }[ToolActionId];

/** Strict field types, including required source XOR and at-least-one update patches. */
type ActionSpec<K extends ToolActionId> = (typeof TOOL_ACTIONS_LITERAL)[K];
type ActionFields<K extends ToolActionId> = ActionSpec<K>["fields"];
export type ActionInputFields = {
  readonly [K in ToolActionId]: {
    readonly [F in keyof ActionFields<K>]?: ToolFieldValue<ActionFields<K>[F]>;
  } & RequiredGroupsFor<K>;
};
type RequiredGroupsFor<K extends ToolActionId> = ActionSpec<K> extends { readonly requiredAlternatives: infer G extends readonly (readonly string[])[] } ? RequiredGroups<G> : unknown;
export type ToolFieldValue<T> = T extends { readonly type: "string[]" } ? readonly string[]
  : T extends { readonly type: "string|null" } ? string | null
  : T extends { readonly type: "string" } ? string
  : T extends { readonly type: "boolean" } ? boolean : number;
type RequiredGroups<G extends readonly (readonly string[])[]> = G extends readonly [infer H extends readonly string[], ...infer T extends readonly (readonly string[])[]]
  ? RequiredOne<H> & RequiredGroups<T> : unknown;
type RequiredOne<A extends readonly string[]> = { readonly [K in A[number]]: unknown }[A[number]];

export interface OperationSpec {
  /** 写操作，需要 exec 审批，且子代理一律拒绝。 */
  readonly write: boolean;
  /** 目标作用域：bank 内的操作要选 bank；plugin 级不需要；none 表示不做任何事。 */
  readonly target: "bank" | "plugin" | "none";
  /** 成功后必须返回的路径模板（摘要之外的持久门牌）。 */
  readonly returns: readonly string[];
  /** judge 判据的文本键，正文在提示词资源包 `packs/` 里，结构在这里。 */
  readonly judgeKey: string;
  /** 有对应 slash 子命令时列出，方便人和模型都找到同一能力。 */
  readonly command?: readonly string[];
}

const OPERATIONS_LITERAL = {
  recall: {
    write: false,
    target: "bank",
    returns: ["hindsight://{bank}/facts/{id}"],
    judgeKey: "op.recall",
    command: ["recall"],
  },
  reflect: {
    write: false,
    target: "bank",
    returns: ["hindsight://{bank}/facts/{id}"],
    judgeKey: "op.reflect",
    command: ["reflect"],
  },
  read: {
    write: false,
    target: "bank",
    returns: [],
    judgeKey: "op.read",
  },
  retain: {
    write: true,
    target: "bank",
    returns: ["hindsight://{bank}/documents/{id}", "hindsight://{bank}/operations/{id}"],
    judgeKey: "op.retain",
    command: ["retain"],
  },
  document: {
    write: false,
    target: "bank",
    returns: ["hindsight://{bank}/documents/{id}"],
    judgeKey: "op.document",
    command: ["document"],
  },
  "document.delete": {
    write: true,
    target: "bank",
    returns: ["hindsight://{bank}/documents"],
    judgeKey: "op.document.delete",
  },
  entities: {
    write: false,
    target: "bank",
    returns: ["hindsight://{bank}/entities?q="],
    judgeKey: "op.entities",
    command: ["entities"],
  },
  knowledge_base: {
    write: true,
    target: "bank",
    returns: ["hindsight://{bank}/knowledge-base/pages/{id}"],
    judgeKey: "op.knowledge_base",
    command: ["knowledge-base"],
  },
  mental_model: {
    write: true,
    target: "bank",
    returns: ["hindsight://{bank}/mental-models/{id}"],
    judgeKey: "op.mental_model",
    command: ["mental-models"],
  },
  bank: {
    write: true,
    target: "bank",
    returns: ["hindsight://{bank}/stats"],
    judgeKey: "op.bank",
    command: ["status"],
  },
  attachment: {
    write: false,
    target: "bank",
    returns: ["hindsight://{bank}/attachments/{id}"],
    judgeKey: "op.attachment",
    command: ["attachment"],
  },
  nothing: {
    write: false,
    target: "none",
    returns: [],
    judgeKey: "op.nothing",
  },
} as const satisfies Record<OperationId, OperationSpec>;

/** 对外的统一形状：字面量只用于编译期校验，消费方拿到的每个成员都有完整可选字段。 */
export const OPERATIONS: Readonly<Record<OperationId, OperationSpec>> = OPERATIONS_LITERAL;

// ─────────────────────────────────────────────────────────────
// 2. 资源树路由
//    每个能通过工具交互的信息都必须在这里有一条路由（设计方法论）。
//    路由表是 handler 的唯一路由来源，也是文档路径表的唯一来源。
// ─────────────────────────────────────────────────────────────

export const PATH_BACKINGS = ["dir", "leaf"] as const;
export type PathBacking = (typeof PATH_BACKINGS)[number];

export interface PathRoute {
  /** 相对 `hindsight://` 的模式；`:name` 是参数段，整段 URL-encode。 */
  readonly pattern: string;
  /**
   * 允许吃掉多段的参数名。默认每个参数段只占一段；文档 id 是唯一允许带目录的
   * 例外（`2026-03/remd.md`），不声明它的路由也就能把多段路径判成不存在。
   */
  readonly greedy?: readonly string[];
  readonly backing: PathBacking;
  /** 库内数据不可变；运维视图可变。 */
  readonly immutable: boolean;
  /** 支撑这条路由的 Hindsight 端点，null 表示纯本地（队列、judge 日志、配置）。 */
  readonly endpoint: string | null;
  /** 谁能看到：main 会话专属的运维视图标 main。 */
  readonly scope: "all" | "main";
  readonly special?: boolean;
  readonly availability?: "available" | "alias" | "guidance" | "gap";
  readonly querySpellings?: readonly string[];
  readonly aliases?: readonly string[];
}

const PATH_ROUTES_LITERAL = [
  { pattern: "plugin/queue", backing: "dir", immutable: false, endpoint: null, scope: "main", special: true, availability: "alias", aliases: ["queue"] },
  { pattern: "plugin/queue/:id", backing: "leaf", immutable: false, endpoint: null, scope: "main", special: true, availability: "alias", aliases: ["queue/:id"] },
  { pattern: "plugin/status.json", backing: "leaf", immutable: false, endpoint: null, scope: "main", special: true },
  { pattern: ":bank/attachments", backing: "dir", immutable: false, endpoint: null, scope: "all", availability: "guidance" },
  { pattern: ":bank/kb", backing: "dir", immutable: false, endpoint: "/banks/:bank/knowledge-base/tree", scope: "all", availability: "alias", aliases: [":bank/knowledge-base"] },
  { pattern: ":bank/recall", backing: "dir", immutable: false, endpoint: "/banks/:bank/memories/recall", scope: "all", availability: "alias", querySpellings: ["q", "query"], aliases: [":bank/facts?q="] },
  { pattern: "",                          backing: "dir",  immutable: false, endpoint: "/banks",                        scope: "all" },
  { pattern: ":bank",                     backing: "dir",  immutable: false, endpoint: null,                           scope: "all" },
  { pattern: ":bank/documents",           backing: "dir",  immutable: false, endpoint: "/banks/:bank/documents",         scope: "all" },
  { pattern: ":bank/documents/:doc",      backing: "leaf", immutable: true,  endpoint: "/banks/:bank/documents/:doc",    scope: "all", greedy: ["doc"] },
  { pattern: ":bank/documents/:doc/chunks", backing: "dir", immutable: true, endpoint: "/banks/:bank/documents/:doc/chunks", scope: "all", greedy: ["doc"] },
  { pattern: ":bank/documents/:doc/chunks/:n", backing: "leaf", immutable: true, endpoint: "/banks/:bank/documents/:doc/chunks", scope: "all", greedy: ["doc"] },
  { pattern: ":bank/chunks/:id",          backing: "leaf", immutable: true,  endpoint: "/chunks/:id",                    scope: "all" },
  { pattern: ":bank/facts",               backing: "dir",  immutable: false, endpoint: "/banks/:bank/memories/list",     scope: "all" },
  { pattern: ":bank/facts/:id",           backing: "leaf", immutable: false, endpoint: "/banks/:bank/memories/:id",      scope: "all" },
  { pattern: ":bank/observations",        backing: "dir",  immutable: false, endpoint: "/banks/:bank/memories/recall",   scope: "all" },
  { pattern: ":bank/observations/scopes", backing: "leaf", immutable: true,  endpoint: "/banks/:bank/observations/scopes", scope: "all" },
  { pattern: ":bank/entities",            backing: "dir",  immutable: false, endpoint: "/banks/:bank/entities",          scope: "all" },
  { pattern: ":bank/entities/graph",      backing: "leaf", immutable: true,  endpoint: "/banks/:bank/graph",             scope: "all" },
  { pattern: ":bank/knowledge-base",      backing: "dir",  immutable: false, endpoint: "/banks/:bank/knowledge-base/tree", scope: "all" },
  { pattern: ":bank/knowledge-base/pages/:id", backing: "leaf", immutable: false, endpoint: "/banks/:bank/knowledge-base/pages/:id", scope: "all" },
  { pattern: ":bank/mental-models",       backing: "dir",  immutable: false, endpoint: "/banks/:bank/mental-models",     scope: "all" },
  { pattern: ":bank/mental-models/:id",   backing: "leaf", immutable: false, endpoint: "/banks/:bank/mental-models/:id", scope: "all" },
  { pattern: ":bank/tags",                backing: "leaf", immutable: false, endpoint: "/banks/:bank/tags",              scope: "all" },
  { pattern: ":bank/operations",          backing: "dir",  immutable: false, endpoint: "/banks/:bank/operations",        scope: "all" },
  { pattern: ":bank/operations/:id",      backing: "leaf", immutable: false, endpoint: "/banks/:bank/operations/:id",    scope: "all" },
  { pattern: ":bank/attachments/:id",     backing: "leaf", immutable: true,  endpoint: "/banks/:bank/attachments/:id",   scope: "all" },
  { pattern: ":bank/directives",          backing: "dir",  immutable: false, endpoint: "/banks/:bank/directives",         scope: "all" },
  { pattern: ":bank/directives/:id",      backing: "leaf", immutable: false, endpoint: "/banks/:bank/directives/:id",     scope: "all" },
  { pattern: ":bank/llm-requests",        backing: "leaf", immutable: false, endpoint: "/banks/:bank/llm-requests",       scope: "all" },
  { pattern: ":bank/stats",               backing: "leaf", immutable: false, endpoint: "/banks/:bank/stats",              scope: "all" },
  { pattern: "queue",                     backing: "dir",  immutable: false, endpoint: null,                           scope: "main" },
  { pattern: "queue/:id",                 backing: "leaf", immutable: false, endpoint: null,                           scope: "main" },
  { pattern: "plugin/operations",         backing: "dir",  immutable: false, endpoint: null,                           scope: "main" },
  { pattern: "plugin/operations/:seq",    backing: "leaf", immutable: true,  endpoint: null,                           scope: "main" },
  { pattern: "plugin/config",             backing: "leaf", immutable: false, endpoint: null,                           scope: "main" },
  { pattern: ":bank/mental-models/index", backing: "leaf", immutable: false, endpoint: null, scope: "all", availability: "gap" },
] as const satisfies readonly PathRoute[];

export const PATH_ROUTES: readonly PathRoute[] = PATH_ROUTES_LITERAL;

/** Documented addresses with no working backing endpoint; never invent server routes. */
export const KNOWN_GAPS = [":bank/mental-models/index"] as const;

export const RESOURCE_CAPABILITIES = [
  { name: "document", route: ":bank/documents/:doc" },
  { name: "entities", route: ":bank/entities" },
  { name: "bank", route: ":bank" },
  { name: "attachment", route: ":bank/attachments/:id" },
] as const;

/**
 * `hindsight://banks/<bank>/...` 与 `hindsight://vaults/<bank>/...` 解析时等价于
 * `hindsight://<bank>/...`；只写前缀（可带结尾斜杠与查询串）时等价于根。
 * 单数 `vault` 不在别名表里：它可能是配置里的真实 bank 短名，必须按原样解析。
 */
export const PATH_PREFIX_ALIASES = ["banks", "vaults"] as const;

// ─────────────────────────────────────────────────────────────
// 3. 配置键
//    加载器的校验、文档的配置表、`hindsight://plugin/config` 的渲染全部来自这里。
// ─────────────────────────────────────────────────────────────

export const CONFIG_SCOPES = ["global", "bank", "pathMapping"] as const;
export type ConfigScope = (typeof CONFIG_SCOPES)[number];

export const CONFIG_SECTIONS = ["core", "recall", "bank", "advanced", "legacy"] as const;
export type ConfigSection = (typeof CONFIG_SECTIONS)[number];

export interface ConfigKeySpec {
  readonly scope: ConfigScope;
  readonly section: ConfigSection;
  readonly type: "string" | "number" | "boolean" | "string[]" | "json";
  readonly default?: unknown;
  readonly required?: boolean;
  readonly values?: readonly string[];
  readonly itemValues?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  readonly nonempty?: boolean;
  readonly pattern?: string;
  readonly excluded?: readonly string[];
  readonly constraint?: string;
  readonly appliesTo?: string;
  readonly deprecated?: boolean;
  readonly aliases?: readonly string[];
  readonly migration?: string;
  readonly secret?: boolean;
}

export type RoutingMode = "direct" | "hybrid" | "judge";
export type RecallMode = "subagent" | "programmatic" | "judge" | "off";
export type PassiveTrigger = "post-compaction" | "context" | "turn-end";
export type RecallAgentEffort = "lo" | "med" | "hi";

const CONFIG_KEYS_LITERAL = {
  // 连接
  $schema:                    { scope: "global", section: "core", type: "string", required: false, appliesTo: "editor", constraint: "可选 JSON Schema 路径或 URL，供编辑器与 Agent 补全校验" },
  baseUrl:                    { scope: "global", section: "core", type: "string", required: true, appliesTo: "connection" },
  apiKeyEnvVar:               { scope: "global", section: "core", type: "string", default: "HINDSIGHT_API_KEY", appliesTo: "connection" },
  // 客户端行为（对齐 pi-hindsight 的成熟参数设计）
  timeoutMs:                  { scope: "global", section: "advanced", type: "number", default: 30000, appliesTo: "client", constraint: "毫秒，HTTP 单次请求上限；0 为无限等" },
  enabled:                    { scope: "global", section: "core", type: "boolean", default: true, appliesTo: "plugin", constraint: "false 时插件静止，不注册工具与路由" },
  routingMode:               { scope: "global", section: "core", type: "string", default: "direct", values: ["direct", "hybrid", "judge"], appliesTo: "legacy-intent", constraint: "Typed actions always bypass classification." },
  recallMode:                { scope: "global", section: "core", type: "string", default: "subagent", values: ["subagent", "programmatic", "judge", "off"], appliesTo: "recall-engine", migration: "Legacy cadence values migrate to passiveCadence/passiveTriggers and never become normalized engines." },
  passiveTriggers:           { scope: "global", section: "core", type: "string[]", default: ["post-compaction"], values: ["post-compaction", "context", "turn-end"], appliesTo: "passive", constraint: "Empty means explicit-only." },
  passiveCadence:            { scope: "global", section: "core", type: "string", default: "every-turn", values: ["every-turn", "every-n-turns"], appliesTo: "context/turn-end" },
  retainNudge:               { scope: "global", section: "core", type: "boolean", default: false, appliesTo: "main-only-reminder" },
  recallModelRole:           { scope: "global", section: "recall", type: "string", required: false, default: "memory", appliesTo: "subagent", nonempty: true, constraint: "omp modelRoles 角色名（默认 memory → smol → 继承当前模型）、\"inherit\"，或精确 provider/model-id" },
  recallEffort:              { scope: "global", section: "recall", type: "string", required: false, values: ["lo", "med", "hi"], appliesTo: "subagent", constraint: "lo | med | hi；宿主开启 task.enableEffort 时透传" },
  recallSearchHints:        { scope: "global", section: "recall", type: "string[]", required: false, default: [], appliesTo: "subagent", constraint: "可选检索提示词，随任务说明传给寻记忆子代理" },
  recallFallback:            { scope: "global", section: "recall", type: "string", required: false, default: "programmatic", values: ["programmatic", "diagnostic"], appliesTo: "subagent", constraint: "原生子代理不可用时的回退策略（绝不回落到 judge）" },
  // 提示词：名称到全局覆盖根找同名目录，路径按 cwd 解析；内置包始终是底座
  promptPack:                 { scope: "global", section: "advanced", type: "string", default: "default", appliesTo: "prompt-pack", constraint: "提示词资源包名称或本地相对/绝对路径" },
  // bank 列表
  banks:                      { scope: "global", section: "bank", type: "json", required: true, appliesTo: "bank-list" },
  "banks[].id":               { scope: "bank", section: "bank", type: "string", required: true, appliesTo: "bank", constraint: "唯一短名，资源树与 judge 选项都用它" },
  "banks[].enabled":          { scope: "bank", section: "bank", type: "boolean", default: true, appliesTo: "bank", constraint: "false 时该库完全不被加载：不建、不查、不写，资源树里也看不到" },
  "banks[].bankId":           { scope: "bank", section: "bank", type: "string", required: true, appliesTo: "bank", constraint: "支持 ${ROLE} 占位符" },
  "banks[].description":      { scope: "bank", section: "bank", type: "string", appliesTo: "bank", constraint: "业务职责描述，供主代理与检索子代理选库时作为证据" },
  "banks[].access":           { scope: "bank", section: "bank", type: "string", default: "read-write", appliesTo: "bank", constraint: "read | read-write" },
  "banks[].recall.enabled":   { scope: "bank", section: "bank", type: "boolean", default: true, appliesTo: "bank" },
  "banks[].recall.maxTokens": { scope: "bank", section: "bank", type: "number", default: 1200, appliesTo: "bank" },
  "banks[].recall.coldStart": { scope: "bank", section: "bank", type: "string", default: "recall", appliesTo: "bank", constraint: "mental-models | recall | off" },
  "banks[].recall.tags":      { scope: "bank", section: "bank", type: "string[]", default: [], appliesTo: "bank" },
  "banks[].recall.tagsMatch": { scope: "bank", section: "bank", type: "string", default: "any_strict", appliesTo: "bank", constraint: "any | any_strict | all | all_strict | exact" },
  "banks[].retain.mode":      { scope: "bank", section: "bank", type: "string", default: "manual", appliesTo: "bank", constraint: "manual | decision | auto | off" },
  "banks[].retain.scopes":    { scope: "bank", section: "bank", type: "json", required: true, appliesTo: "bank", constraint: "observationScopes，不允许留空：常用 \"per_tag\" | \"combined\" | \"all_tags\" | \"all_tags_strict\"，或非空标签组列表 string[][]" },
  "banks[].retain.constantTags": { scope: "bank", section: "bank", type: "string[]", default: ["harness:omp"], appliesTo: "bank" },
  "banks[].retain.autoTarget": { scope: "bank", section: "bank", type: "boolean", default: true, appliesTo: "bank", constraint: "false 时该库不作为写操作的自动选库候选，仅在显式给出 target 时允许写入" },
  // Content-shaping knobs remain accepted compatibility inputs, but are reserved/inert.
  retainContent:              { scope: "global", section: "legacy", type: "json", appliesTo: "reserved-inert", constraint: "Reserved; accepted without implementing content shaping." },
  toolFilter:                 { scope: "global", section: "legacy", type: "json", appliesTo: "reserved-inert", constraint: "Reserved; accepted without implementing content shaping." },
  strip:                      { scope: "global", section: "legacy", type: "json", appliesTo: "reserved-inert", constraint: "Reserved; accepted without implementing content shaping." },
  // recall 行为
  recallBudget:               { scope: "global", section: "recall", type: "string", default: "mid", appliesTo: "recall", constraint: "low | mid | high" },
  recallTriggers:             { scope: "global", section: "legacy", type: "string[]", deprecated: true, appliesTo: "deprecated", constraint: "Legacy trigger spellings migrate to passiveTriggers." },
  recallInSubagents:          { scope: "global", section: "legacy", type: "boolean", default: false, appliesTo: "legacy-inline", constraint: "Only legacy context/turn-end inline programmatic retrieval in ordinary children; never seeker injection, child compaction, or spawning." },
  recallContextTurns:         { scope: "global", section: "legacy", type: "number", default: 4, appliesTo: "legacy-inline", constraint: "取样最近几轮对话作为任务上下文；每轮每种已配置角色各取最新一条" },
  recallContextRoles:         { scope: "global", section: "legacy", type: "string[]", default: ["user", "assistant", "tool"], appliesTo: "legacy-inline", constraint: "任务上下文取样哪些角色：user | assistant | tool | toolResult" },
  recallContextStrategy:      { scope: "global", section: "legacy", type: "string", default: "adaptive", appliesTo: "legacy-inline", constraint: "adaptive | user_only" },
  recallDebounceTurns:        { scope: "global", section: "legacy", type: "number", default: 3, appliesTo: "legacy-inline", constraint: "连续无焦点位移跳过刷库的轮数，0为不防抖" },
  recallMaxQueryChars:        { scope: "global", section: "legacy", type: "number", default: 2000, appliesTo: "legacy-inline" },
  recallIntentMaxChars:       { scope: "global", section: "legacy", type: "number", default: 800, appliesTo: "legacy-inline", constraint: "意图句进查询前的截断长度" },
  recallSignatureMaxChars:    { scope: "global", section: "legacy", type: "number", default: 600, appliesTo: "legacy-inline", constraint: "报错指纹进查询前的截断长度" },
  recallTurnSampleChars:     { scope: "global", section: "legacy", type: "number", default: 12000, appliesTo: "legacy-inline", constraint: "每轮消息取样尾段字符数" },
  recallTopK:                 { scope: "global", section: "legacy", type: "number", default: 8, appliesTo: "legacy-inline", constraint: "每轮最多召回条数" },
  recallRerankCandidateLimit: { scope: "global", section: "legacy", type: "number", default: 20, appliesTo: "legacy-judge", constraint: "送进 judge 重排的候选上限；判定答案空间随候选数线性变大" },
  recallAntiPatternLimit:     { scope: "global", section: "legacy", type: "number", default: 5, appliesTo: "legacy-inline", constraint: "反向踩坑通道最多注入条数" },
  recallPreviewChars:         { scope: "global", section: "legacy", type: "number", default: 600, appliesTo: "legacy-inline", constraint: "候选与命中事实的摘要长度" },
  recallTimeoutMs:            { scope: "global", section: "legacy", type: "number", default: 10000, appliesTo: "legacy-inline", constraint: "自动召回单次检索超时毫秒；0 为无限等" },
  recallEveryNTurns:          { scope: "global", section: "legacy", type: "number", default: 5, appliesTo: "context/turn-end", constraint: "passiveCadence=every-n-turns 时生效" },
  recallMinIntervalMs:        { scope: "global", section: "legacy", type: "number", default: 10000, appliesTo: "context/turn-end", constraint: "两次 recall 的最小间隔毫秒" },
  injectTimeoutMs:            { scope: "global", section: "legacy", type: "number", default: 15000, appliesTo: "context/turn-end", constraint: "异步 recall 路径的总超时毫秒，超时放弃本轮注入；0 为无限等" },
  autoRecallTypes:            { scope: "global", section: "advanced", type: "string[]", default: ["world", "experience", "observation"], appliesTo: "recall", constraint: "自动召回的事实类型清单：world | experience | observation" },
  recallPreferObservations:   { scope: "global", section: "advanced", type: "boolean", default: true, appliesTo: "recall" },
  recallQueryPreamble:        { scope: "global", section: "advanced", type: "string", default: "omp coding task memory lookup.", appliesTo: "recall" },
  recallAntiPatternGuard:     { scope: "global", section: "legacy", type: "boolean", default: true, appliesTo: "legacy-inline", constraint: "true 时启用反向踩坑熔断通道" },
  recallRerankJudge:          { scope: "global", section: "legacy", type: "boolean", default: true, appliesTo: "legacy-judge", constraint: "候选重排时使用 judge 打分；关掉则直接按各库检索得分取前 K 条" },
  recallInjectJudge:          { scope: "global", section: "legacy", type: "boolean", default: true, appliesTo: "legacy-judge", constraint: "注入前先判一次 inject_decision；关掉即任何非空召回都注入" },
  recallProgrammaticMinSharedTerms: { scope: "global", section: "legacy", type: "number", default: 0, appliesTo: "legacy-inline", constraint: "无 judge 注入审查时，候选必须与查询共享的实词锚点个数；0 为不过滤" },
  recallInjectMinConfidence:  { scope: "global", section: "legacy", type: "number", default: 0.55, appliesTo: "legacy-judge", constraint: "judge 认为该注入的置信度下限；低于它不是改判跳过，而是回落按重排分数决定" },
  recallInjectPosition:       { scope: "global", section: "legacy", type: "string", default: "append", appliesTo: "legacy-inline", constraint: "append | prepend；注入消息在待发送序列里的位置" },
  persistDisplay:             { scope: "global", section: "legacy", type: "boolean", default: true, appliesTo: "legacy-inline", constraint: "prompt 触发的召回是否作为持久消息留在会话里；false 则只进模型上下文" },
  judgeAmbiguousConfidence:   { scope: "global", section: "legacy", type: "number", default: 0.35, appliesTo: "legacy-judge", constraint: "判定答案低于此置信度视为歧义，按 FAILURE_MODES 降级而不是硬猜" },
  // 全量会话回写已废弃（INV-14：聊天流水账严禁入库）；flush 仅保留队列重试触发
  retryQueueMaxAttempts:      { scope: "global", section: "advanced", type: "number", default: 5, appliesTo: "retry-queue", constraint: "离线重试上限，超限移入 failed" },
  // 运行
  decomposerRole:             { scope: "global", section: "legacy", type: "string", default: "smol", appliesTo: "legacy-judge", constraint: "用于入口长意图解构与切分的 omp 模型角色" },
  defaultRole:                { scope: "global", section: "advanced", type: "string", appliesTo: "bank-template" },
  logLevel:                   { scope: "global", section: "advanced", type: "string", default: "info", appliesTo: "diagnostics", constraint: "debug | info | warn | error" },
  locale:                     { scope: "global", section: "advanced", type: "string", required: false, default: "auto", values: ["auto", "en", "zh"], appliesTo: "i18n", constraint: "UI 与运行时提示语言（auto 按 OMP_HINDSIGHT_LOCALE / LC_ALL / LC_MESSAGES / LANG 自动检测，默认英文）" },
} as const satisfies Record<string, ConfigKeySpec>;

export const CONFIG_KEYS: Readonly<Record<string, ConfigKeySpec>> = CONFIG_KEYS_LITERAL;

// ─────────────────────────────────────────────────────────────
// 4. judge 决策点
//    题目结构在这里；选项来源指向 SSOT 的其他切片，正文在提示词资源包 `packs/` 里。
// ─────────────────────────────────────────────────────────────

export interface JudgeQuestionSpec {
  readonly id: string;
  /** 选项从哪来：操作目录 / 配置的 bank 列表 / 静态枚举。 */
  readonly optionsFrom: "OPERATIONS" | "CONFIG_BANKS" | readonly string[];
  /** 只在上一问取到某些答案时才问。 */
  readonly when?: { readonly question: string; readonly in: readonly string[] };
}
export type JudgeQuestionId = "intent_cardinality" | "action_family" | "retrieval_depth" | "retain_source" | "knowledge_base_action" | "mental_model_action" | "operation_action" | "target_bank" | "inject_decision" | "candidate_rerank";

/** Static pack-required questions are separate from dynamic candidate criteria. */
export const PACK_REQUIRED_QUESTIONS: readonly JudgeQuestionSpec["id"][] = [
  "intent_cardinality", "action_family", "retrieval_depth", "retain_source",
  "knowledge_base_action", "mental_model_action", "operation_action", "target_bank", "inject_decision",
];
export const DYNAMIC_JUDGE_QUESTIONS = ["candidate_rerank"] as const;

const JUDGE_QUESTIONS_LITERAL = [
  // ── 门禁层：意图复合度与解构判定（由本地 System One 毫秒级判决，零规则脆弱性）──
  // intent_cardinality：判定输入是一句单一聚焦的原子命令，还是包含多步串联操作/内嵌了大段代码正文需要调用解构器。
  {
    id: "intent_cardinality",
    optionsFrom: ["atomic", "composite"],
  },

  // ── 第一级：意图大类与副作用（按业务领域同类聚类）──
  // action_family：将意图归入明确的功能族系。由 omp 原生 judge（System One 模型）进行单步高质量分类。
  {
    id: "action_family",
    optionsFrom: ["memory_query", "memory_retain", "knowledge_base", "mental_model", "operation_view", "none"],
  },

  // ── 第二级：同类动作特化（在锁定的族系内部做细化对比）──
  // 记忆检索族细化：快速召回事实（recall）还是多文档综合推理（reflect）
  {
    id: "retrieval_depth",
    optionsFrom: ["recall", "reflect"],
    when: { question: "action_family", in: ["memory_query"] },
  },
  // 记忆保存来源：沉淀内容的来源形态（直接内联、外部引用或会话记录）
  {
    id: "retain_source",
    optionsFrom: ["inline", "reference", "session"],
    when: { question: "action_family", in: ["memory_retain"] },
  },
  // 知识库管理族细化：面向知识页与目录的增删改查
  {
    id: "knowledge_base_action",
    optionsFrom: ["tree", "search", "get", "page_create", "page_update", "page_delete", "folder_create"],
    when: { question: "action_family", in: ["knowledge_base"] },
  },
  // 心智模型维护族细化：高阶认知模型的生命周期管理
  {
    id: "mental_model_action",
    optionsFrom: ["list", "get", "create", "refresh", "delete"],
    when: { question: "action_family", in: ["mental_model"] },
  },
  // 运行与运维族细化：异步任务与队列状态管理
  {
    id: "operation_action",
    optionsFrom: ["list", "get", "cancel", "delete_document"],
    when: { question: "action_family", in: ["operation_view"] },
  },

  // ── 第三级：目标消歧 ──
  // target_bank：该操作作用于当前配置的哪个 Bank（选项来自启用的 bank 列表）
  {
    id: "target_bank",
    optionsFrom: "CONFIG_BANKS",
    when: { question: "action_family", in: ["memory_query", "memory_retain", "knowledge_base", "mental_model", "operation_view"] },
  },

  // ── recall 层：召回结果要不要占用这一轮上下文 ──
  // inject_decision：唯一同时看得到「候选内容」与「当前在做什么」的环节，所以
  // 「关键词撞车」「模型已在用同一条」「与当前动作无关」这些失效模式归它判，
  // 而不是靠相似度分数或注入次数硬阈值。
  {
    id: "inject_decision",
    optionsFrom: ["inject", "skip"],
  },
] as const satisfies readonly JudgeQuestionSpec[];

export const JUDGE_QUESTIONS: readonly JudgeQuestionSpec[] = JUDGE_QUESTIONS_LITERAL;

// ─────────────────────────────────────────────────────────────
// 4.1 上下文组合与隔离矩阵（Context Composition Matrix）
//     对齐 omp-onlyne 规范：黄金三段式布局，明确注入字段与绝对禁止字段。
// ─────────────────────────────────────────────────────────────

export interface ContextProjectionSpec {
  readonly questionId: string;
  readonly stage: "gatekeeper" | "tier1" | "tier2" | "tier3" | "recall";
  readonly focus: readonly string[];
  readonly groundTruth: readonly string[];
  readonly forbidden: readonly string[];
}

export const CONTEXT_PROJECTIONS: readonly ContextProjectionSpec[] = [
  {
    questionId: "intent_cardinality",
    stage: "gatekeeper",
    focus: ["intent", "has_file_or_content"],
    groundTruth: [],
    forbidden: ["full_history", "bank_contents", "detailed_schemas"],
  },
  {
    questionId: "action_family",
    stage: "tier1",
    focus: ["command", "has_payload", "explicit_target"],
    groundTruth: ["available_banks", "environment"],
    forbidden: ["payload_text", "full_history", "detailed_schemas"],
  },
  {
    questionId: "retrieval_depth",
    stage: "tier2",
    focus: ["command"],
    groundTruth: ["confirmed_family:memory_query"],
    forbidden: ["write_options", "bank_secrets", "payload_text"],
  },
  {
    questionId: "retain_source",
    stage: "tier2",
    focus: ["command", "has_payload", "has_file"],
    groundTruth: ["confirmed_family:memory_retain"],
    forbidden: ["query_options", "payload_text"],
  },
  {
    questionId: "knowledge_base_action",
    stage: "tier2",
    focus: ["command", "explicit_target"],
    groundTruth: ["confirmed_family:knowledge_base"],
    forbidden: ["memory_query_options", "full_history"],
  },
  {
    questionId: "mental_model_action",
    stage: "tier2",
    focus: ["command"],
    groundTruth: ["confirmed_family:mental_model"],
    forbidden: ["knowledge_base_options", "memory_query_options"],
  },
  {
    questionId: "operation_action",
    stage: "tier2",
    focus: ["command"],
    groundTruth: ["confirmed_family:operation_view"],
    forbidden: ["content_options", "payload_text"],
  },
  {
    questionId: "target_bank",
    stage: "tier3",
    focus: ["command", "action"],
    groundTruth: ["available_banks"],
    forbidden: ["read_options", "payload_text"],
  },
  {
    questionId: "candidate_rerank",
    stage: "tier3",
    // task_context 是最近几轮对话的取样：没有它，重排只能在「一句查询 + 若干摘要」上瞎猜，
    // 长任务里提示第一句早已不是当前焦点。它属于投影白名单内的结构化摘要，不是原始正文。
    focus: ["query", "task_context"],
    groundTruth: ["candidates:index,bank,summary"],
    forbidden: ["full_document_text", "unretrieved_banks"],
  },
  {
    questionId: "inject_decision",
    stage: "recall",
    // 这一问是「要不要占用上下文」的最后一道关：候选内容、触发点、任务上下文三者同时可见，
    // 才有资格判断命中的是知识还是同名词撞车。
    focus: ["trigger", "query", "task_context", "injected_this_session"],
    groundTruth: ["candidates", "candidate_scores"],
    forbidden: ["full_document_text", "full_chat_transcript", "unretrieved_banks"],
  },
] as const;

// ─────────────────────────────────────────────────────────────
// 4.2 标准化回执与启发式引导规范
// ─────────────────────────────────────────────────────────────

export interface ReceiptSpec {
  readonly kind: string;
  readonly summary: string;
  readonly requiredFields: readonly string[];
}

export const RECEIPT_TEMPLATES: readonly ReceiptSpec[] = [
  {
    kind: "retain",
    summary: "Asynchronously submitted decision or fact for retention",
    requiredFields: ["bank", "payloadKind", "operationId", "resourcePath"],
  },
  {
    kind: "recall",
    summary: "Recalled relevant facts and evidence chunks",
    requiredFields: ["matchCount", "facts", "chunkPaths"],
  },
  {
    kind: "knowledge_page",
    summary: "Knowledge page created or refreshed",
    requiredFields: ["pagePath", "sourceQuery", "tags", "operationId"],
  },
  { kind: "delegated_recall", summary: "Native seeker started, joined, or reused", requiredFields: ["requestId", "agentId", "jobId", "disposition"] },
  { kind: "recall_dispatch", summary: "Selected engine and trigger, or a precise skip reason", requiredFields: ["engine", "trigger", "code", "reason"] },
  { kind: "recall_unavailable", summary: "Delegation unavailable before launch; denial and abort never fall back", requiredFields: ["reason", "fallback"] },
  { kind: "recall_disabled", summary: "Recall disabled by config or missing configuration", requiredFields: ["code", "reason"] },
  { kind: "ambiguous_target", summary: "Bank or leaf target is ambiguous or conflicting", requiredFields: ["target", "reason"] },
  { kind: "partial_outcome", summary: "Some requested banks or operations failed", requiredFields: ["reached", "failed", "reason"] },
] as const;

export interface HintSpec {
  readonly scenario: string;
  readonly diagnosis: string;
  readonly suggestedAction: string;
}

export const HINT_TEMPLATES: readonly HintSpec[] = [
  {
    scenario: "unresolved_intent",
    diagnosis: "Missing required action verb or ambiguous intent.",
    suggestedAction: "Provide an explicit intent with browse/search/create/retain keywords.",
  },
  {
    scenario: "ambiguous_bank",
    diagnosis: "Multiple banks configured but write operation did not specify target bank.",
    suggestedAction: "Specify target bank using `target: '<bank>'`.",
  },
  {
    scenario: "not_found",
    diagnosis: "Target resource or operation was not found.",
    suggestedAction: "Check existing resources with directory read or verify the resource ID.",
  },
  {
    scenario: "readonly_subagent_guard",
    diagnosis: "Write operation blocked in readonly subagent environment.",
    suggestedAction: "Pass content or findings back to main session to execute the write.",
  },
  {
    scenario: "offline_queued",
    diagnosis: "Remote Hindsight instance temporarily offline; payload saved to local retry queue.",
    suggestedAction: "Payload is queued in local filesystem and will automatically retry in background.",
  },
  { scenario: "recall_disabled", diagnosis: "Recall is disabled; no engine or fallback may run.", suggestedAction: "Enable recall in config or explicitly reflect instead." },
  { scenario: "agent_unavailable", diagnosis: "Native seeker delegation is unavailable before launch.", suggestedAction: "Inspect role discovery/job-manager diagnostics; use the configured programmatic fallback only when permitted." },
  { scenario: "policy_denied", diagnosis: "Host policy denied recall or task admission.", suggestedAction: "Ask the operator to grant the required task policy; do not retry through another engine." },
  { scenario: "ambiguous_target", diagnosis: "The target does not identify exactly one eligible bank and leaf.", suggestedAction: "Supply a canonical bank short name and exact leaf or ID." },
  { scenario: "partial_outcome", diagnosis: "Some banks or operations did not complete.", suggestedAction: "Inspect reached/failed banks and retry only the failed scope." },
  { scenario: "recursion_guard", diagnosis: "A Hindsight seeker cannot spawn children.", suggestedAction: "Return evidence to the owning main session instead." },
  { scenario: "policy_changed", diagnosis: "The configuration or caller scope changed after planning.", suggestedAction: "Issue a fresh hindsight call under the current policy." },
] as const;

// ─────────────────────────────────────────────────────────────
// 5. 队列
//    pending marker（会话类，只标记要重解析）与 tool entry（自包含）两类条目，
//    同一套状态机。claim 用原子 rename，恢复按 PID 存活与超时。
// ─────────────────────────────────────────────────────────────

export const QUEUE_STATES = ["queued", "retrying", "sent", "failed"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

const QUEUE_TRANSITIONS_LITERAL = [
  { from: "queued",   to: "retrying", on: "submit" },
  { from: "retrying", to: "sent",     on: "ack" },
  { from: "retrying", to: "queued",   on: "retry" },
  { from: "retrying", to: "failed",   on: "reject" },
  { from: "failed",   to: "queued",   on: "manual_retry" },
] as const satisfies readonly QueueTransition[];

export interface QueueTransition {
  readonly from: QueueState;
  readonly to: QueueState;
  readonly on: string;
}

export const QUEUE_TRANSITIONS: readonly QueueTransition[] = QUEUE_TRANSITIONS_LITERAL;

export const QUEUE_LAYOUT = {
  root: ".omp/retry-queue",
  pendingDir: "pending",
  failedDir: "failed",
} as const;

// ─────────────────────────────────────────────────────────────
// 6. recall 分层
// ─────────────────────────────────────────────────────────────

const RECALL_LAYERS_LITERAL = [
  { id: "L1", name: "默认被动", source: "native-subagent", trigger: "post-compaction", cost: "native-task", budgetKey: "harness-managed" },
  { id: "L2", name: "可选被动", source: "configured-engine", trigger: "context|turn-end", cost: "configured-engine", budgetKey: "none" },
  { id: "L3", name: "显式", source: "tool-or-command", trigger: "explicit", cost: "configured-engine", budgetKey: "none" },
] as const satisfies readonly RecallLayerSpec[];

export interface RecallLayerSpec {
  readonly id: "L1" | "L2" | "L3";
  readonly name: string;
  readonly source: string;
  readonly trigger: string;
  readonly cost: string;
  readonly budgetKey: string;
}

export const RECALL_LAYERS: readonly RecallLayerSpec[] = RECALL_LAYERS_LITERAL;

export const RECALL_FENCE = {
  open: "<hindsight_memories>",
  close: "</hindsight_memories>",
  preambleKey: "recall.preamble",
  role: "custom",
  customType: "hindsight.recall",
  attribution: "agent",
} as const;

// ─────────────────────────────────────────────────────────────
// 7. 失败模式
//    scenario → 行为 → 用户在哪看到。自动路径永不抛错打断 agent。
// ─────────────────────────────────────────────────────────────

export interface FailureModeSpec {
  readonly scenario: string;
  readonly behavior: string;
  readonly surface: string;
}

const FAILURE_MODES_LITERAL = [
  { scenario: "hindsight-unreachable", behavior: "recall 跳过；retain 只入队", surface: "hindsight://plugin/config + 状态条" },
  { scenario: "reflect-timeout-or-5xx", behavior: "页搜索 → observations recall，共用 injectTimeoutMs", surface: "hindsight://plugin/operations" },
  { scenario: "judge-unavailable", behavior: "工具报错，不降级猜测", surface: "工具返回值" },
  { scenario: "queue-corrupt-entry", behavior: "跳过该条并记失败，不阻塞其他", surface: "hindsight://plugin/queue" },
  { scenario: "retry-timeout", behavior: "离线重试超限移至 failed 目录，不阻塞新任务", surface: "hindsight://plugin/queue" },
  { scenario: "config-invalid", behavior: "插件静止，不注册工具与路由", surface: "状态条 unhealthy" },
  { scenario: "path-mapping-miss", behavior: "叶只渲染库内信息，不报错", surface: "文档叶正文" },
] as const satisfies readonly FailureModeSpec[];

export const FAILURE_MODES: readonly FailureModeSpec[] = FAILURE_MODES_LITERAL;

// ─────────────────────────────────────────────────────────────
// 8. 模块清单与依赖方向
//    依赖只允许单向：core ← adapters ← entry。反向依赖视为设计错误。
// ─────────────────────────────────────────────────────────────

export interface ModuleSpec {
  readonly name: string;
  readonly layer: "core" | "adapter" | "entry";
  readonly responsibility: string;
}

const MODULES_LITERAL = [
  { name: "spec",        layer: "core",     responsibility: "本文件；一切常量的唯一来源" },
  { name: "config",      layer: "core",     responsibility: "两级配置合并、按 CONFIG_KEYS 校验、密钥打码" },
  { name: "client",      layer: "core",     responsibility: "Hindsight HTTP 客户端：超时、重试、取消" },
  { name: "paths",       layer: "core",     responsibility: "PATH_ROUTES 路由匹配、参数解码、pathMapping 反解本地路径" },
  { name: "render",      layer: "core",     responsibility: "各路由的文档渲染（列表分页、叶正文、引用行）" },
  { name: "queue",       layer: "core",     responsibility: "QUEUE_* 状态机、原子 rename claim、恢复" },
  { name: "shaping",    layer: "core",     responsibility: "Reserved content-shaping compatibility knobs; inert" },
  { name: "judge",       layer: "core",     responsibility: "Legacy lazy judgment only; no plugin judge on default routes" },
  { name: "direct",      layer: "core",     responsibility: "Pure typed/intent planning, target provenance, and conservative approval" },
  { name: "ops",         layer: "core",     responsibility: "Execute ToolActionId HTTP dispositions and return typed receipts" },
  { name: "slots",       layer: "core",     responsibility: "Materialize ActionInputFields for typed and legacy requests" },
  { name: "decomposer",  layer: "core",     responsibility: "Legacy-only decomposition behind an explicit port" },
  { name: "payload",     layer: "core",     responsibility: "Exact typed retain payload loading and magic/file semantics" },
  { name: "plugin/runtime", layer: "adapter", responsibility: "Caller-scoped runtime binding, immutable config generation, and journal" },
  { name: "recall-service", layer: "adapter", responsibility: "Async native delegation and owner-scoped dispatch without scheduler state" },
  { name: "recall-host", layer: "adapter", responsibility: "Native task/spawn hooks with true SessionManager.forkFrom conversation forks" },
  { name: "legacy-judge", layer: "adapter", responsibility: "Lazy omp judge/decomposer host bindings for legacy lanes" },
  { name: "retain",      layer: "adapter",  responsibility: "flush 时机表、pending 标记、tool entry 入队" },
  { name: "delivery",    layer: "adapter",  responsibility: "Hindsight HTTP 异步提交端，离线时写入本地 retry-queue 并在后台重试" },
  { name: "tool",        layer: "entry",    responsibility: "单工具注册、审批级别、子代理只读" },
  { name: "url",         layer: "entry",    responsibility: "internal url handler 注册，委托 paths+render" },
  { name: "commands",    layer: "entry",    responsibility: "slash 子命令（人用）" },
  { name: "ui",          layer: "entry",    responsibility: "状态条、recall 展示渲染" },
  { name: "index",       layer: "entry",    responsibility: "扩展入口：装配上述模块（runtime 装配发生在这里）" },
] as const satisfies readonly ModuleSpec[];

export const MODULES: readonly ModuleSpec[] = MODULES_LITERAL;

export const MODULE_LAYERS = ["core", "adapter", "entry"] as const;

// ─────────────────────────────────────────────────────────────
// 9. 不变量
//    形式化框架的可检查部分。实现或文档违反任一条即视为缺陷，
//    `ssot/check.ts` 逐条给出可执行的检查方式。
// ─────────────────────────────────────────────────────────────

export const INVARIANTS = [
  { id: "INV-1", statement: "Every executable action has one typed identity, slots, effect, disposition and return route", check: "TOOL_ACTIONS is total and legacy judge IDs map into it" },
  { id: "INV-2", statement: "Every tool-returned artifact has a registered canonical route", check: "Each TOOL_ACTIONS return normalizes to PATH_ROUTES" },
  { id: "INV-3", statement: "Every write is bound to one explicitly resolved eligible bank and target", check: "Write planner/executor rechecks bank, leaf, access and retain policy before effects" },
  { id: "INV-4", statement: "Legacy judges choose only declared options; default routes invoke no plugin judge", check: "Decision validation uses JUDGE_QUESTIONS; default import/runtime tests forbid judge initialization" },
  { id: "INV-5", statement: "All config keys, enum values, array items, ranges and migrations are registered", check: "Parser derives validation from CONFIG_KEYS and merges normalized layers before defaults" },
  { id: "INV-6", statement: "Every subagent is write-denied and recall children are anti-recursion guarded", check: "Subagent guard precedes payload IO; before_subagent_spawn blocks recall descendants from spawning more recall tasks" },
  { id: "INV-7", statement: "Passive failures are visible diagnostics and never interrupt the main turn; denial/abort never bypass policy", check: "Lifecycle/dispatch journals one precise outcome and does not fall back after denial or cancellation" },
  { id: "INV-8", statement: "Route metadata declares actual visibility and mutability; scheme default is conservatively mutable", check: "Every resolved InternalResource carries PATH_ROUTES immutable/scope; host presentation semantics only" },
  { id: "INV-9", statement: "Dependencies flow entry → adapter → core; core imports no omp host API", check: "MODULES and implementation import graph contain no reverse edge" },
  { id: "INV-10", statement: "Observation scopes are required and never silently defaulted", check: "Merged config validation rejects missing banks[].retain.scopes" },
  { id: "INV-11", statement: "One strict finite wire shape decodes to explicit actions or the four-key legacy form", check: "TOOL_PARAMETERS is finite; ActionInputFields enforces required alternatives and rejects inapplicable fields" },
  { id: "INV-12", statement: "Long payload text, file bytes and chat transcripts never enter legacy judge context", check: "All legacy projections forbid payload_text/full_chat_transcript; direct payloads bypass classification" },
  { id: "INV-13", statement: "Failures provide meaningful diagnosis and a directly usable repair action", check: "Every HINT_TEMPLATES entry has scenario, diagnosis and suggestedAction" },
  { id: "INV-14", statement: "No chat transcript export, history synchronization, or pathMapping revival", check: "Retain never writes intent/transcript/instructions; no file watcher or pathMapping implementation" },
  { id: "INV-15", statement: "Defaults perform zero plugin judge and zero startup memory retrieval", check: "routingMode=direct, recallMode=subagent, passiveTriggers=[post-compaction], retainNudge=false" },
  { id: "INV-16", statement: "Only configured post-compaction is passive by default; optional lanes are explicit opt-ins", check: "No startup/switch/context/turn-end retrieval without matching passiveTriggers" },
  { id: "INV-17", statement: "Reservations are synchronous and idempotent per owner, branch and compaction anchor", check: "Request key includes owner/boundary/generation; compaction key includes exact committed event ID" },
  { id: "INV-18", statement: "Passive recall delivery is custom-attributed to the agent in its owning session", check: "RECALL_FENCE.role=custom; no synthetic user messages or duplicate summaries" },
  { id: "INV-19", statement: "Delegation uses a true conversation fork, including after compaction, and the native omp modelRoles chain", check: "before_subagent_spawn stages SessionManager.forkFrom; recallModelRole resolves memory then smol then inherited model" },
  { id: "INV-20", statement: "recallMode=off, invalid config, disabled banks and policy denial dominate every engine fallback", check: "Recall disabled returns recall_disabled without agent, programmatic or judge execution" },
] as const;

export type InvariantId = (typeof INVARIANTS)[number]["id"];
