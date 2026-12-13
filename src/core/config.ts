/**
 * 两级配置的解析与校验。
 *
 * 校验规则全部从 `CONFIG_KEYS` 派生：类型、必填、默认值直接取 spec，
 * 取值域从它的 `constraint` 文本解析（例如 `read | read-write`）。
 * 这里不另写一份键表或默认值表，SSOT 改了这里跟着变。
 */

import { JSONC } from "bun";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CONFIG_KEYS, type ConfigKeySpec, type PassiveTrigger } from "../../ssot/spec.ts";
import { isObservationScopes, isRecord, isStringArray } from "./guards.ts";
import { t, withLocale } from "./i18n.ts";
import type {
  BankConfig,
  ConfigProblem,
  HindsightConfig,
  Locale,
  ObservationScopes,
  PathMappingConfig,
} from "./types.ts";

const BANK_PREFIX = "banks[].";
const ROLE_PLACEHOLDER = "${ROLE}";
const LEGACY_CADENCES = ["every-turn", "every-n-turns", "explicit-only"] as const;

export const CONFIG_FILE_CANDIDATES = ["omp-hindsight.json", "omp-hindsight.jsonc", "hindsight-omp.json", "hindsight-omp.jsonc"] as const;

export type FirstPresentConfig =
  | { readonly status: "missing" }
  | { readonly status: "invalid"; readonly path: string; readonly message: string }
  | { readonly status: "ok"; readonly path: string; readonly data: Record<string, unknown> };

/** Read exactly the first present candidate; a malformed winner is an error, never a fallback. */
export async function readFirstConfigCandidate(paths: readonly string[]): Promise<FirstPresentConfig> {
  for (const path of paths) {
    let text: string;
    try { text = await readFile(path, "utf8"); }
    catch (error) {
      if (isRecord(error) && error.code === "ENOENT") continue;
      throw error;
    }
    try {
      const data = JSONC.parse(text) as unknown;
      if (!isRecord(data)) return { status: "invalid", path, message: t("config.root_must_be_object") };
      return { status: "ok", path, data };
    } catch (error) {
      return { status: "invalid", path, message: error instanceof Error ? error.message : String(error) };
    }
  }
  return { status: "missing" };
}

export interface NormalizedLayer {
  readonly raw: Record<string, unknown>;
  readonly problems: readonly ConfigProblem[];
  readonly warnings: readonly ConfigProblem[];
}

// ─────────────────────────────────────────────────────────────
// 从 CONFIG_KEYS 建出三棵键树
// ─────────────────────────────────────────────────────────────

interface ConfigNode {
  /** 叶子节点才有：该键在 SSOT 里的登记项。 */
  spec?: ConfigKeySpec;
  readonly children: Map<string, ConfigNode>;
}

function buildTree(prefix: string | null): Map<string, ConfigNode> {
  const roots = new Map<string, ConfigNode>();
  for (const [key, spec] of Object.entries(CONFIG_KEYS)) {
    let path: readonly string[];
    if (prefix === null) {
      if (key.includes(".") || key.includes("[]")) continue;
      path = [key];
    } else {
      if (!key.startsWith(prefix)) continue;
      path = key.slice(prefix.length).split(".");
    }
    let level = roots;
    for (let index = 0; index < path.length; index += 1) {
      const name = path[index] as string;
      let node = level.get(name);
      if (node === undefined) {
        node = { children: new Map() };
        level.set(name, node);
      }
      if (index === path.length - 1) node.spec = spec;
      level = node.children;
    }
  }
  return roots;
}

const GLOBAL_NODES = buildTree(null);
const BANK_NODES = buildTree(BANK_PREFIX);

// ─────────────────────────────────────────────────────────────
// 取值域：只有全由标识符构成的 constraint 才当作枚举
// ─────────────────────────────────────────────────────────────

const ENUM_CONSTRAINT = /^[a-z][a-z0-9_-]*(?:\s*\|\s*[a-z][a-z0-9_-]*)+$/;

function enumValues(constraint: string | undefined): readonly string[] | null {
  if (constraint === undefined || !ENUM_CONSTRAINT.test(constraint)) return null;
  return constraint.split("|").map((part) => part.trim());
}

function matchesType(type: ConfigKeySpec["type"], value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "string[]":
      return isStringArray(value);
    case "json":
      return true;
  }
}

function cloneDefault(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneDefault);
  if (isRecord(value)) {
    const copy: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) copy[name] = cloneDefault(item);
    return copy;
  }
  return value;
}

// ─────────────────────────────────────────────────────────────
// 通用解析：按树逐键校验、补默认值、报未登记键
// ─────────────────────────────────────────────────────────────

function resolveObject(
  input: Record<string, unknown>,
  nodes: ReadonlyMap<string, ConfigNode>,
  label: string,
  problems: ConfigProblem[],
): Record<string, unknown> {
  const path = (name: string): string => (label.length === 0 ? name : `${label}.${name}`);
  const resolved: Record<string, unknown> = {};

  for (const name of Object.keys(input)) {
    if (!nodes.has(name)) {
      problems.push({
        key: path(name),
        message: t("config.unknown_key"),
      });
    }
  }

  for (const [name, node] of nodes) {
    const raw = input[name];
    const key = path(name);
    if (node.children.size > 0) {
      if (raw === undefined || raw === null) {
        resolved[name] = resolveObject({}, node.children, key, problems);
        continue;
      }
      if (!isRecord(raw)) {
        problems.push({ key, message: t("config.must_be_object") });
        continue;
      }
      resolved[name] = resolveObject(raw, node.children, key, problems);
      continue;
    }
    const spec = node.spec;
    if (spec === undefined) continue;
    const outcome = resolveLeaf(spec, raw, key, problems);
    if (outcome.present) resolved[name] = outcome.value;
  }

  return resolved;
}

interface LeafOutcome {
  readonly present: boolean;
  readonly value?: unknown;
}

function validateLeaf(spec: ConfigKeySpec, raw: unknown): string | null {
  if (!matchesType(spec.type, raw)) return t("config.must_be_type", { type: spec.type });
  if (typeof raw === "string") {
    if (spec.nonempty === true && raw.trim().length === 0) return t("config.nonempty");
    if (spec.pattern !== undefined && !new RegExp(spec.pattern).test(raw)) {
      return t("config.must_match_pattern", { pattern: spec.pattern });
    }
    const allowed = spec.values ?? enumValues(spec.constraint);
    if (allowed !== null && allowed !== undefined && !allowed.includes(raw)) {
      return t("config.must_be_one_of", { values: allowed.join(" | ") });
    }
    if (spec.excluded?.includes(raw) === true) return t("config.value_excluded", { value: raw });
  }
  if (typeof raw === "number") {
    if (spec.integer === true && !Number.isInteger(raw)) return t("config.must_be_integer");
    if (spec.min !== undefined && raw < spec.min) return t("config.min", { min: spec.min });
    if (spec.max !== undefined && raw > spec.max) return t("config.max", { max: spec.max });
  }
  const itemValues = spec.itemValues ?? (spec.type === "string[]" ? spec.values : undefined);
  if (Array.isArray(raw) && itemValues !== undefined) {
    const allowed = new Set(itemValues);
    const invalid = raw.find((item) => typeof item !== "string" || !allowed.has(item));
    if (invalid !== undefined) {
      return t("config.array_items_must_be_one_of", { values: itemValues.join(" | ") });
    }
  }
  return null;
}

function resolveLeaf(
  spec: ConfigKeySpec,
  raw: unknown,
  key: string,
  problems: ConfigProblem[],
): LeafOutcome {
  if (raw === undefined || raw === null) {
    if (spec.default !== undefined) return { present: true, value: cloneDefault(spec.default) };
    if (spec.required === true) problems.push({ key, message: t("config.required_missing") });
    return { present: false };
  }
  const invalid = validateLeaf(spec, raw);
  if (invalid !== null) {
    problems.push({ key, message: invalid });
    return { present: false };
  }
  return { present: true, value: raw };
}

/** 已由 `resolveObject` 校验过的值：这里只把它交回编译期类型。 */
function valueOf<T>(record: Record<string, unknown>, name: string): T {
  return record[name] as T;
}

// ─────────────────────────────────────────────────────────────
// bank 与路径映射：容器语义在这里补
// ─────────────────────────────────────────────────────────────

/**
 * 解析 `banks[].bankId` 里的 `${ROLE}`。
 * 显式传入的 role 优先，其次配置的 defaultRole；两者都没有则返回 null（配置非法）。
 */
export function resolveBankId(
  template: string,
  role: string | null,
  defaultRole: string | null,
): string | null {
  if (!template.includes(ROLE_PLACEHOLDER)) return template;
  const chosen = role ?? defaultRole;
  if (chosen === null || chosen.length === 0) return null;
  return template.split(ROLE_PLACEHOLDER).join(chosen);
}

function resolveBanks(
  raw: unknown,
  role: string | null,
  defaultRole: string | null,
  problems: ConfigProblem[],
): BankConfig[] {
  if (!Array.isArray(raw)) {
    problems.push({ key: "banks", message: t("config.banks_must_be_array") });
    return [];
  }
  if (raw.length === 0) {
    problems.push({ key: "banks", message: t("config.banks_empty") });
    return [];
  }

  const banks: BankConfig[] = [];
  const seen = new Set<string>();

  raw.forEach((entry, index) => {
    const label = `banks[${index}]`;
    if (!isRecord(entry)) {
      problems.push({ key: label, message: t("config.must_be_object") });
      return;
    }
    const problemStart = problems.length;
    const resolved = resolveObject(entry, BANK_NODES, label, problems);

    // Tombstones need only a valid shape and identity; they have no active bank payload.
    if (entry.enabled === false) {
      for (let index = problems.length - 1; index >= problemStart; index -= 1) {
        if (problems[index]?.message === t("config.required_missing")) problems.splice(index, 1);
      }
      if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
        problems.push({ key: `${label}.id`, message: t("config.disabled_bank_needs_id") });
      }
      return;
    }

    // enabled:false 的条目在合并层用来「禁掉继承自全局的库」，这里直接不加载它：
    // 不建、不查、不写，资源树与 judge 选项都看不到。
    if (resolved.enabled === false) return;

    const id = resolved.id;
    if (typeof id === "string") {
      if (seen.has(id)) problems.push({ key: `${label}.id`, message: t("config.bank_id_duplicate", { id }) });
      seen.add(id);
    }

    const template = resolved.bankId;
    let bankId: string | null = null;
    if (typeof template === "string") {
      bankId = resolveBankId(template, role, defaultRole);
      if (bankId === null) {
        problems.push({
          key: `${label}.bankId`,
          message: t("config.role_placeholder_unresolved", { placeholder: ROLE_PLACEHOLDER }),
        });
      }
    }

    const recall = isRecord(resolved.recall) ? resolved.recall : {};
    const retain = isRecord(resolved.retain) ? resolved.retain : {};
    const description = resolved.description;
    const scopes = retain.scopes;
    if (scopes !== undefined && !isObservationScopes(scopes)) {
      problems.push({
        key: `${label}.retain.scopes`,
        message: t("config.invalid_observation_scopes"),
      });
    }

    banks.push({
      id: valueOf<string>(resolved, "id"),
      bankId: bankId ?? "",
      description:
        typeof description === "string" && description.trim().length > 0 ? description.trim() : null,
      access: valueOf(resolved, "access"),
      recall: {
        enabled: valueOf(recall, "enabled"),
        maxTokens: valueOf(recall, "maxTokens"),
        coldStart: valueOf(recall, "coldStart"),
        tags: valueOf(recall, "tags"),
        tagsMatch: valueOf(recall, "tagsMatch"),
      },
      retain: {
        mode: valueOf(retain, "mode"),
        scopes: valueOf<ObservationScopes>(retain, "scopes"),
        constantTags: valueOf(retain, "constantTags"),
        autoTarget: valueOf(retain, "autoTarget"),
      },
    });
  });

  return banks;
}

// ─────────────────────────────────────────────────────────────
// 入口
// ─────────────────────────────────────────────────────────────

/** Normalize one raw layer without defaults or required-presence validation. */
export function normalizeConfigLayer(raw: Record<string, unknown>): NormalizedLayer {
  const normalized: Record<string, unknown> = { ...raw };
  const problems: ConfigProblem[] = [];
  const warnings: ConfigProblem[] = [];
  const explicitTriggers = Object.hasOwn(raw, "passiveTriggers") || Object.hasOwn(raw, "recallTriggers");
  if (typeof raw.recallMode === "string") {
    const legacy = LEGACY_CADENCES.find((value) => value === raw.recallMode);
    if (legacy !== undefined) {
      delete normalized.recallMode;
      warnings.push({ key: "recallMode", message: t("config.legacy_recall_mode", { value: legacy }) });
      if (!Object.hasOwn(raw, "passiveCadence")) normalized.passiveCadence = legacy === "every-n-turns" ? "every-n-turns" : "every-turn";
      if (!explicitTriggers) normalized.passiveTriggers = legacy === "explicit-only" ? [] : ["context"];
    }
  }
  if (!Object.hasOwn(raw, "passiveTriggers") && Object.hasOwn(raw, "recallTriggers")) {
    if (!Array.isArray(raw.recallTriggers)) problems.push({ key: "recallTriggers", message: t("config.must_be_string_array") });
    else {
      const mapped = new Set<PassiveTrigger>();
      for (const value of raw.recallTriggers) {
        if (value === "context" || value === "prompt") mapped.add("context");
        else if (value === "turn-end" || value === "interval") mapped.add("turn-end");
        else warnings.push({ key: "recallTriggers", message: t("config.legacy_trigger_ignored", { value: String(value) }) });
      }
      normalized.passiveTriggers = [...mapped];
      warnings.push({ key: "recallTriggers", message: t("config.legacy_triggers_migrated") });
    }
  }
  for (const [key, spec] of Object.entries(CONFIG_KEYS)) {
    if (spec.deprecated === true && Object.hasOwn(raw, key)) {
      warnings.push({ key, message: spec.migration ?? t("config.deprecated_key", { key }) });
    }
  }
  validateLayerObject(normalized, GLOBAL_NODES, "", problems);
  return { raw: normalized, problems, warnings };
}

function validateLayerObject(input: Record<string, unknown>, nodes: ReadonlyMap<string, ConfigNode>, label: string, problems: ConfigProblem[]): void {
  const path = (name: string): string => label.length === 0 ? name : `${label}.${name}`;
  for (const name of Object.keys(input)) if (!nodes.has(name)) problems.push({ key: path(name), message: t("config.unknown_key") });
  for (const [name, node] of nodes) {
    if (!Object.hasOwn(input, name)) continue;
    const raw = input[name];
    const key = path(name);
    if (node.children.size > 0) {
      if (!isRecord(raw)) { problems.push({ key, message: t("config.must_be_object") }); delete input[name]; }
      else validateLayerObject(raw, node.children, key, problems);
      continue;
    }
    if (node.spec === undefined || raw === undefined || raw === null) continue;
    const invalid = validateLeaf(node.spec, raw);
    if (invalid !== null) { problems.push({ key, message: invalid }); delete input[name]; }
  }
  if (Array.isArray(input.banks)) {
    input.banks.forEach((bank, index) => {
      if (!isRecord(bank)) { problems.push({ key: `banks[${index}]`, message: t("config.must_be_object") }); return; }
      validateLayerObject(bank, BANK_NODES, `banks[${index}]`, problems);
    });
  }
}

export interface ParseConfigOptions {
  /** 当前会话的角色名，用于解析 `banks[].bankId` 的 `${ROLE}`。 */
  readonly role?: string | null;
  /** 当前会话的显式语言；未给出时按 `locale` 配置与环境变量解析。 */
  readonly locale?: Locale;
}

export type ConfigParseResult =
  | { readonly ok: true; readonly config: HindsightConfig }
  | { readonly ok: false; readonly problems: readonly ConfigProblem[] };

export function parseConfig(raw: unknown, options: ParseConfigOptions = {}): ConfigParseResult {
  const activeLocale =
    options.locale ??
    (isRecord(raw) && (raw.locale === "en" || raw.locale === "zh") ? raw.locale : undefined);
  if (activeLocale === undefined) return parseConfigInLocale(raw, options);
  return withLocale(activeLocale, () => parseConfigInLocale(raw, options));
}

function parseConfigInLocale(raw: unknown, options: ParseConfigOptions): ConfigParseResult {
  if (!isRecord(raw)) {
    return { ok: false, problems: [{ key: "", message: t("config.root_must_be_object") }] };
  }

  const normalized = normalizeConfigLayer(raw);
  const problems = [...normalized.problems];
  const seenProblems = new Set<string>();
  // pathMapping 已废弃（INV-14）：同步由 Agent 管理，插件不做异步异构双向同步。
  // 它仍按未登记键的正常路径报错，由 resolveObject 统一拒绝。
  const global = resolveObject(normalized.raw, GLOBAL_NODES, "", problems);
  const uniqueProblems = problems.filter((problem) => {
    const identity = `${problem.key}\u0000${problem.message}`;
    if (seenProblems.has(identity)) return false;
    seenProblems.add(identity);
    return true;
  });
  problems.splice(0, problems.length, ...uniqueProblems);

  const defaultRoleRaw = global.defaultRole;
  const defaultRole = typeof defaultRoleRaw === "string" ? defaultRoleRaw : null;
  const role = options.role ?? null;
  const banks = resolveBanks(global.banks, role, defaultRole, problems);

  if (problems.length > 0) return { ok: false, problems };

  const config: HindsightConfig = {
    routingMode: valueOf(global, "routingMode"),
    recallMode: valueOf(global, "recallMode"),
    passiveTriggers: valueOf(global, "passiveTriggers"),
    passiveCadence: valueOf(global, "passiveCadence"),
    retainNudge: valueOf(global, "retainNudge"),
    recallModelRole: valueOf(global, "recallModelRole"),
    recallEffort: global.recallEffort === undefined ? undefined : valueOf(global, "recallEffort"),
    recallSearchHints: valueOf(global, "recallSearchHints"),
    recallFallback: valueOf(global, "recallFallback"),
    warnings: normalized.warnings,
    baseUrl: valueOf(global, "baseUrl"),
    apiKeyEnvVar: valueOf(global, "apiKeyEnvVar"),
    timeoutMs: valueOf(global, "timeoutMs"),
    enabled: valueOf(global, "enabled"),
    promptPack: valueOf(global, "promptPack"),
    banks,
    pathMapping: [],
    retainContent: valueOf(global, "retainContent") ?? null,
    toolFilter: valueOf(global, "toolFilter") ?? null,
    strip: valueOf(global, "strip") ?? null,
    recallBudget: valueOf(global, "recallBudget"),
    recallTriggers: valueOf<string[]>(global, "passiveTriggers"),
    recallInSubagents: valueOf(global, "recallInSubagents"),
    recallContextTurns: valueOf(global, "recallContextTurns"),
    recallContextRoles: valueOf(global, "recallContextRoles"),
    recallContextStrategy: valueOf(global, "recallContextStrategy"),
    recallDebounceTurns: valueOf(global, "recallDebounceTurns"),
    recallMaxQueryChars: valueOf(global, "recallMaxQueryChars"),
    recallIntentMaxChars: valueOf(global, "recallIntentMaxChars"),
    recallSignatureMaxChars: valueOf(global, "recallSignatureMaxChars"),
    recallTurnSampleChars: valueOf(global, "recallTurnSampleChars"),
    recallTopK: valueOf(global, "recallTopK"),
    recallRerankCandidateLimit: valueOf(global, "recallRerankCandidateLimit"),
    recallAntiPatternLimit: valueOf(global, "recallAntiPatternLimit"),
    recallPreviewChars: valueOf(global, "recallPreviewChars"),
    recallTimeoutMs: valueOf(global, "recallTimeoutMs"),
    recallEveryNTurns: valueOf(global, "recallEveryNTurns"),
    recallMinIntervalMs: valueOf(global, "recallMinIntervalMs"),
    injectTimeoutMs: valueOf(global, "injectTimeoutMs"),
    autoRecallTypes: valueOf(global, "autoRecallTypes"),
    recallPreferObservations: valueOf(global, "recallPreferObservations"),
    recallQueryPreamble: valueOf(global, "recallQueryPreamble"),
    recallAntiPatternGuard: valueOf(global, "recallAntiPatternGuard"),
    recallRerankJudge: valueOf(global, "recallRerankJudge"),
    recallInjectJudge: valueOf(global, "recallInjectJudge"),
    recallProgrammaticMinSharedTerms: valueOf(global, "recallProgrammaticMinSharedTerms"),
    recallInjectMinConfidence: valueOf(global, "recallInjectMinConfidence"),
    recallInjectPosition: valueOf(global, "recallInjectPosition"),
    persistDisplay: valueOf(global, "persistDisplay"),
    judgeAmbiguousConfidence: valueOf(global, "judgeAmbiguousConfidence"),
    retryQueueMaxAttempts: valueOf(global, "retryQueueMaxAttempts"),
    decomposerRole: valueOf(global, "decomposerRole"),
    defaultRole,
    logLevel: valueOf(global, "logLevel"),
    locale: valueOf(global, "locale"),
  };
  return { ok: true, config };
}

/** Merge normalized layers. Banks merge by id; ordinary arrays replace. */
export function mergeConfigLayers(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const previous = merged[key];
    if (key === "banks" && Array.isArray(previous) && Array.isArray(value)) {
      const banks = [...previous];
      const byId = new Map<string, number>();
      banks.forEach((bank, index) => { if (isRecord(bank) && typeof bank.id === "string") byId.set(bank.id, index); });
      for (const bank of value) {
        const id = isRecord(bank) && typeof bank.id === "string" ? bank.id : undefined;
        const index = id === undefined ? undefined : byId.get(id);
        if (index === undefined) { if (id !== undefined) byId.set(id, banks.length); banks.push(bank); }
        else banks[index] = isRecord(banks[index]) && isRecord(bank) ? mergeConfigLayers(banks[index] as Record<string, unknown>, bank) : bank;
      }
      merged[key] = banks;
    } else merged[key] = isRecord(previous) && isRecord(value) ? mergeConfigLayers(previous, value) : value;
  }
  return merged;
}

/** Atomically write only a project patch seeded from the active project's raw object. */
export async function saveProjectPatch(path: string, activeProjectRaw: Readonly<Record<string, unknown>>, patch: Readonly<Record<string, unknown>>): Promise<void> {
  const next = mergeConfigLayers({ ...activeProjectRaw }, patch);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  try { await rename(temporary, path); } finally { await rm(temporary, { force: true }); }
}

// ─────────────────────────────────────────────────────────────
// 密钥：只从环境变量取，绝不进配置对象、绝不进日志
// ─────────────────────────────────────────────────────────────

/**
 * 读取 `apiKeyEnvVar` 指向的环境变量。
 *
 * 明文只作为 `HindsightHttpClient` 的构造参数存在一瞬间；`HindsightConfig`
 * 里只有变量名，所以任何把配置直接序列化进日志的路径都不会带出密钥。
 */
export function readApiKey(
  config: Pick<HindsightConfig, "apiKeyEnvVar">,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env[config.apiKeyEnvVar];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 密钥派生值的唯一允许显示形式；不要把原值拼进任何字符串。 */
export function maskSecret(secret: string | null): string {
  return secret === null ? t("config.secret_unset") : "***";
}
