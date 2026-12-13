/**
 * 从 `spec.ts` 生成文档表格。这是形式化框架的第三层（生成物）：
 * 文档里的表格不手写，`--check` 模式比对仓库现状，不一致即失败。
 *
 * 运行：
 *   bun ssot/gen.ts           写 docs/generated/*.md
 *   bun ssot/gen.ts --check   只比对，不写；有差异则非零退出
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONFIG_KEYS,
  CONFIG_SECTIONS,
  CONTEXT_PROJECTIONS,
  FAILURE_MODES,
  HINT_TEMPLATES,
  INVARIANTS,
  JUDGE_QUESTIONS,
  MODULES,
  OPERATIONS,
  PATH_PREFIX_ALIASES,
  PATH_ROUTES,
  QUEUE_STATES,
  QUEUE_TRANSITIONS,
  RECALL_FENCE,
  RECALL_LAYERS,
  RECEIPT_TEMPLATES,
  SPEC_VERSION,
  TOOL_ACTIONS,
  TOOL_PARAMETERS,
  DYNAMIC_JUDGE_QUESTIONS,
} from "./spec.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "..", "docs", "generated");
const SCHEMA_PATH = join(HERE, "..", "hindsight.schema.json");

const checkMode = process.argv.includes("--check");

const header = (title: string, source: string): string =>
  `# ${title}\n\n> 由 \`ssot/gen.ts\` 从 \`ssot/spec.ts\`（SPEC_VERSION ${SPEC_VERSION}）生成，不要手改。\n> 源切片：${source}\n`;

/** 单元格转义：竖线与换行会破坏表格。 */
const cell = (value: unknown): string => {
  if (value === undefined) return "—";
  if (Array.isArray(value)) return value.length === 0 ? "—" : value.map((v) => `\`${String(v)}\``).join("<br>");
  const text = String(value);
  return text.length === 0 ? "—" : text.replace(/\|/g, "\\|").replace(/\n/g, " ");
};

const table = (columns: readonly string[], rows: readonly (readonly unknown[])[]): string =>
  [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");

function renderOperations(): string {
  const actionRows = Object.entries(TOOL_ACTIONS).map(([id, action]) => [
    `\`${id}\``,
    action.effect,
    action.disposition,
    action.target,
    Object.keys(action.fields).length === 0 ? "—" : Object.keys(action.fields).map((field) => `\`${field}\``).join("<br>"),
    action.requiredAlternatives?.map((group) => group.map((field) => `\`${field}\``).join(" | ")).join("<br>") ?? "—",
    action.returns.length === 0 ? "—" : action.returns.map((r) => `\`${r}\``).join("<br>"),
    action.summary,
  ]);
  const rows = Object.entries(OPERATIONS).map(([id, op]) => [
    `\`${id}\``,
    op.write ? "写" : "读",
    op.target,
    op.returns.length === 0 ? "—" : op.returns.map((r) => `\`${r}\``).join("<br>"),
    `\`${op.judgeKey}\``,
    "command" in op && op.command ? op.command.map((c) => `\`/${c}\``).join("<br>") : "—",
  ]);
  return `${header("操作目录", "`TOOL_ACTIONS` (executable) and historical `OPERATIONS`")}\n\n## Executable TOOL_ACTIONS\n\n${table(
    ["操作", "effect", "disposition", "目标", "字段", "required alternatives", "成功返回的路径", "说明"],
    actionRows,
  )}\n\n## Historical OPERATIONS\n\n${table(
    ["操作", "读写", "目标", "成功返回的路径", "judge 判据键", "命令别名"],
    rows,
  )}\n`;
}

function renderPaths(): string {
  const rows = PATH_ROUTES.map((r) => [
    `\`hindsight://${r.pattern}\``,
    r.backing === "dir" ? "目录" : "叶",
    r.immutable ? "不可变" : "可变",
    r.endpoint ? `\`${r.endpoint}\`` : "本地状态",
    r.scope === "main" ? "主会话" : "全部",
    r.availability ?? "available",
    r.querySpellings ? r.querySpellings.map((q) => `\`${q}\``).join("<br>") : "—",
    r.aliases ? r.aliases.map((a) => `\`${a}\``).join("<br>") : "—",
    r.special === true ? "是" : "—",
  ]);
  const aliasRows = PATH_PREFIX_ALIASES.map((prefix) => [
    `\`hindsight://${prefix}\``,
    `\`hindsight://${prefix}/<bank>/...\` → \`hindsight://<bank>/...\``,
  ]);
  const aliasNote =
    "别名前缀只吞第一段：后跟 bank 短名时整段等价于 `hindsight://<bank>/...`；只写前缀（可带结尾斜杠与查询串）时等价于根。单数 `vault` 不是别名，它可能是配置里的真实 bank 短名，按原样解析。";
  return `${header("资源树路由", "`PATH_ROUTES`、`PATH_PREFIX_ALIASES`")}\n\n  ${table(
    ["模式", "形态", "可变性", "支撑端点", "可见范围", "availability", "query spellings", "aliases", "special"],
    rows,
  )}\n\n## 前缀别名\n\n${aliasNote}\n\n${table(["别名前缀", "带 bank 的写法"], aliasRows)}\n`;
}

/** 取值列：允许值始终可见，除非约束文案已逐字包含完整枚举。 */
function constraintCell(spec: (typeof CONFIG_KEYS)[string]): string | undefined {
  const allowed = spec.values ?? spec.itemValues;
  if (allowed === undefined) return spec.constraint;
  const listed = allowed.join(" | ");
  if (spec.constraint === undefined) return listed;
  return spec.constraint.includes(listed) ? spec.constraint : `${spec.constraint}<br>${listed}`;
}

function renderConfig(): string {
  const titles: Record<(typeof CONFIG_SECTIONS)[number], string> = {
    core: "核心配置",
    bank: "Bank 配置",
    recall: "Recall 子代理",
    advanced: "高级配置",
    legacy: "旧版兼容配置",
  };
  const sections = CONFIG_SECTIONS.map((section) => {
    const rows = Object.entries(CONFIG_KEYS).filter(([, spec]) => spec.section === section).map(([key, spec]) => [
      `\`${key}\``,
      spec.scope,
      spec.type,
      spec.required === true ? "必填" : "可选",
      spec.default !== undefined ? cell(spec.default) : "—",
      constraintCell(spec) ?? "—",
      spec.appliesTo ?? "—",
      spec.deprecated === true ? "是" : "—",
      spec.migration ?? "—",
    ]);
    return `## ${titles[section]}\n\n${table(["键", "作用域", "类型", "必填", "默认值", "取值约束", "appliesTo", "deprecated", "migration"], rows)}`;
  });
  return `${header("配置键", "`CONFIG_KEYS`")}\n\n日常配置只需看「核心配置」与「Bank 配置」；其余均可选，旧版键仅在显式切回 legacy 模式时生效。\n\n## Precedence\n\nNormalize each layer independently, canonical key wins within a layer, project normalized explicit values win over global, merge keyed banks and objects, replace ordinary arrays, then apply defaults once to the merged result.\n\n${sections.join("\n\n")}\n`;
}

type JsonSchema = Record<string, unknown>;

function schemaForSpec(key: string, spec: (typeof CONFIG_KEYS)[string]): JsonSchema {
  let schema: JsonSchema;
  switch (spec.type) {
    case "string":
      schema = { type: "string" };
      if (spec.nonempty === true) schema.minLength = 1;
      break;
    case "number":
      schema = { type: "number" };
      if (spec.integer === true) schema.type = "integer";
      if (spec.min !== undefined) schema.minimum = spec.min;
      if (spec.max !== undefined) schema.maximum = spec.max;
      break;
    case "boolean": schema = { type: "boolean" }; break;
    case "string[]": schema = { type: "array", items: { type: "string" } }; break;
    case "json": schema = {}; break;
  }
  if (spec.default !== undefined) schema.default = spec.default;
  const allowed = spec.values ?? spec.itemValues;
  if (allowed !== undefined) {
    if (spec.type === "string[]") schema.items = { type: "string", enum: [...allowed] };
    else schema.enum = [...allowed];
  }
  if (spec.constraint !== undefined) schema.description = spec.constraint;
  if (spec.deprecated === true) schema.deprecated = true;
  if (key === "banks") schema = { type: "array", items: renderBankSchema() };
  if (key === "banks[].retain.scopes") {
    schema = {
      description: spec.constraint,
      oneOf: [
        { type: "string", enum: ["per_tag", "combined", "all_tags", "all_tags_strict"] },
        { type: "array", minItems: 1, items: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } } },
      ],
    };
  }
  return schema;
}

function renderBankSchema(): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  const recallRequired: string[] = [];
  const retainRequired: string[] = [];
  for (const [key, spec] of Object.entries(CONFIG_KEYS)) {
    if (!key.startsWith("banks[].")) continue;
    const parts = key.slice("banks[].".length).split(".");
    let target = properties;
    for (const part of parts.slice(0, -1)) {
      const nested = target[part] ?? { type: "object", properties: {} };
      target[part] = nested;
      target = nested.properties as Record<string, JsonSchema>;
    }
    target[parts[parts.length - 1] as string] = schemaForSpec(key, spec);
    if (spec.required !== true) continue;
    if (parts.length === 1) required.push(parts[0] as string);
    else if (parts[0] === "recall") recallRequired.push(parts[1] as string);
    else if (parts[0] === "retain") retainRequired.push(parts[1] as string);
  }
  properties.recall = { ...properties.recall, additionalProperties: false };
  properties.retain = { ...properties.retain, additionalProperties: false };
  return {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties,
    if: { properties: { enabled: { const: false } }, required: ["enabled"] },
    then: { required: ["id"] },
    else: { required, properties: { recall: { required: recallRequired }, retain: { required: retainRequired } } },
  };
}

function renderSchema(): string {
  const properties: Record<string, JsonSchema> = {};
  for (const [key, spec] of Object.entries(CONFIG_KEYS)) {
    if (key.startsWith("banks[].")) continue;
    properties[key] = schemaForSpec(key, spec);
  }
  // No top-level `required`: project override files may patch a subset of keys and are merged
  // over the global config, where `baseUrl` and `banks` must both be present.
  return `${JSON.stringify({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://raw.githubusercontent.com/dbydd/omp-hindsight/main/hindsight.schema.json",
    title: "omp-hindsight configuration",
    description: `Generated from ssot/spec.ts (SPEC_VERSION ${SPEC_VERSION}); do not edit. \`baseUrl\` and \`banks\` are required in the merged global + project configuration; a project override file may set any subset of keys.`,
    type: "object",
    additionalProperties: false,
    properties,
  }, null, 2)}\n`;
}

function renderInvariants(): string {
  const rows = INVARIANTS.map((inv) => [`${inv.id}`, inv.statement, inv.check]);
  return `${header("不变量", "`INVARIANTS`")}\n\n${table(["编号", "约束", "检查方式"], rows)}\n`;
}

function renderRuntime(): string {
  const layers = RECALL_LAYERS.map((l) => [
    l.id,
    l.name,
    `\`${l.source}\``,
    `\`${l.trigger}\``,
    l.cost,
    `\`${l.budgetKey}\``,
  ]);
  const transitions = QUEUE_TRANSITIONS.map((t) => [`\`${t.from}\``, `\`${t.on}\``, `\`${t.to}\``]);
  const failures = FAILURE_MODES.map((f) => [`\`${f.scenario}\``, f.behavior, f.surface]);
  const dynamicQuestions = DYNAMIC_JUDGE_QUESTIONS.map((id) => [`\`${id}\``, "dynamic candidate criteria", "recall judge lane only"]);
  const questions = JUDGE_QUESTIONS.map((q) => [
    `\`${q.id}\``,
    q.optionsFrom === "OPERATIONS" ? "操作目录" : q.optionsFrom === "CONFIG_BANKS" ? "配置的 bank 列表" : cell(q.optionsFrom),
    q.when ? `\`${q.when.question}\` ∈ {${q.when.in.join(", ")}}` : "总是提问",
  ]);
  const modules = MODULES.map((m) => [`\`${m.name}\``, m.layer, m.responsibility]);
  const toolParams = Object.entries(TOOL_PARAMETERS).map(([name, p]) => [
    `\`${name}\``,
    p.type,
    p.required ? "**是**" : "否",
    p.description,
  ]);
  const projections = CONTEXT_PROJECTIONS.map((p) => [
    `\`${p.questionId}\``,
    p.stage,
    cell(p.focus),
    cell(p.groundTruth),
    cell(p.forbidden),
  ]);
  const receipts = RECEIPT_TEMPLATES.map((r) => [`\`${r.kind}\``, r.summary, cell(r.requiredFields)]);
  const hints = HINT_TEMPLATES.map((h) => [`\`${h.scenario}\``, h.diagnosis, h.suggestedAction]);

  return [
    header(
      "运行时机制",
      "`RECALL_LAYERS`、`QUEUE_*`、`JUDGE_QUESTIONS`、`CONTEXT_PROJECTIONS`、`TOOL_PARAMETERS`、`MODULES`",
    ),
    "",
    "## 工具参数（TOOL_PARAMETERS）",
    "",
    table(["参数名", "类型", "必填", "说明"], toolParams),
    "",
    "## recall 分层",
    "",
    table(["层", "名称", "来源", "触发", "成本", "执行预算"], layers),
    "",
    "## 注入围栏",
    "",
    `- 角色：\`${RECALL_FENCE.role}\``,
    `- 围栏：\`${RECALL_FENCE.open}\` … \`${RECALL_FENCE.close}\``,
    `- 前言键：\`${RECALL_FENCE.preambleKey}\``,
    "",
    "## 队列",
    "",
    `状态：${QUEUE_STATES.map((s) => `\`${s}\``).join("、")}`,
    "",
    table(["起点", "事件", "终点"], transitions),
    "",
    "## judge 决策点",
    "",
    "Static questions below are pack-required. `candidate_rerank` is dynamic and separate.",
    "",
    table(["问题", "选项来源", "提问条件"], questions),
    "",
    table(["问题", "选项来源", "提问条件"], dynamicQuestions),
    "",
    "## 上下文组合与隔离矩阵（CONTEXT_PROJECTIONS）",
    "",
    table(["决策点", "阶段", "焦点 (Focus)", "事实 (Ground Truth)", "严禁包含 (Forbidden)"], projections),
    "",
    "## 标准化回执规范（RECEIPT_TEMPLATES）",
    "",
    table(["类型", "摘要说明", "必需字段"], receipts),
    "",
    "## 启发式引导规范（HINT_TEMPLATES）",
    "",
    table(["异常场景", "诊断原因", "建议引导动作"], hints),
    "",
    "## 失败模式",
    "",
    table(["场景", "行为", "可见位置"], failures),
    "",
    "## 模块",
    "",
    table(["模块", "层", "职责"], modules),
    "",
  ].join("\n");
}

const targets: ReadonlyArray<readonly [string, string]> = [
  [join(OUT_DIR, "operations.md"), renderOperations()],
  [join(OUT_DIR, "paths.md"), renderPaths()],
  [join(OUT_DIR, "config.md"), renderConfig()],
  [join(OUT_DIR, "invariants.md"), renderInvariants()],
  [join(OUT_DIR, "runtime.md"), renderRuntime()],
  [SCHEMA_PATH, renderSchema()],
];

if (checkMode) {
  const problems: string[] = [];
  let existing: string[] = [];
  try {
    existing = await readdir(OUT_DIR);
  } catch {
    problems.push(`生成目录不存在：${OUT_DIR}`);
  }
  for (const [path, expected] of targets) {
    const name = path.startsWith(`${OUT_DIR}/`) ? path.slice(OUT_DIR.length + 1) : path;
    let actual: string | null = null;
    try {
      actual = await readFile(path, "utf8");
    } catch {
      actual = null;
    }
    if (actual === null) problems.push(`${name} 缺失`);
    else if (actual !== expected) problems.push(`${name} 与 SSOT 不一致`);
  }
  const expectedNames = new Set(targets.map(([path]) => path.startsWith(`${OUT_DIR}/`) ? path.slice(OUT_DIR.length + 1) : path));
  for (const name of existing) {
    if (!expectedNames.has(name) && name.endsWith(".md")) problems.push(`${name} 是多余生成物`);
  }
  if (problems.length === 0) {
    console.log(`生成物一致：5 份文档与 hindsight.schema.json 均与 SSOT 同步（SPEC_VERSION ${SPEC_VERSION}）。`);
    process.exit(0);
  }
  console.error(`生成物检查失败 ${problems.length} 项：`);
  for (const p of problems) console.error(`  ${p}`);
  console.error("运行 `bun ssot/gen.ts` 重新生成后提交。");
  process.exit(1);
}

await mkdir(OUT_DIR, { recursive: true });
for (const [path, content] of targets) {
  await writeFile(path, content, "utf8");
}
console.log(`已写入 5 份文档到 docs/generated/ 与 hindsight.schema.json（SPEC_VERSION ${SPEC_VERSION}）。`);
