/**
 * 插件运行时：配置发现、客户端与队列装配、健康探测、运维记录，以及按会话绑定的运行时注册表。
 *
 * 配置两级：全局 `~/.omp/agent/omp-hindsight.json`（同目录下按
 * `omp-hindsight.json`、`omp-hindsight.jsonc`、`hindsight-omp.json`、`hindsight-omp.jsonc`
 * 顺序取第一份存在的文件）与项目 `<cwd>/.omp/omp-hindsight.json`（同上）。
 * 两层各自独立归一化后合并（项目覆盖全局），再交给 core 的 `parseConfig` 校验与补默认值。
 * 两份都不存在不是错误：插件静止，工具与资源树都不注册。
 *
 * 运行时不再以进程级单例作为权威：`bindRuntime` 按精确 session ID / session file 绑定，
 * `runtimeFor(ctx)` 从 `ExtensionContext` 或 `ResolveContext` 解析调用方所属的运行时。
 * `getRuntime` / `setRuntime` / `stopRuntime` 保留到 Wave 3 收口，行为是单例 + 绑定注册。
 */

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { ResolveContext } from "@oh-my-pi/pi-coding-agent/internal-urls";
import {
  HindsightHttpClient,
  httpClientFromConfig,
  type RetainItem,
  type RetainSubmitter,
} from "../core/client.ts";
import {
  CONFIG_FILE_CANDIDATES,
  mergeConfigLayers,
  normalizeConfigLayer,
  parseConfig,
  readFirstConfigCandidate,
  saveProjectPatch,
} from "../core/config.ts";
import { resolveLocale, t, withLocale, type Locale } from "../core/i18n.ts";
import { RetryQueue, type EnqueueOptions, type QueueRunReport, type QueuedRetry } from "../core/queue.ts";
import type { BankConfig, ConfigProblem, HindsightConfig } from "../core/types.ts";
import { getBuiltinPromptPack, type PromptPack } from "../core/prompt-pack.ts";

// ─────────────────────────────────────────────────────────────
// 配置发现
// ─────────────────────────────────────────────────────────────

export interface ConfigPaths {
  readonly global: string;
  readonly project: string;
}

/** Embedding/test seam for supplying an already isolated configuration source. */
export type ConfigLoader = (cwd: string, role: string | null, paths: ConfigPaths) => Promise<ConfigDiscovery>;
let configLoader: ConfigLoader | undefined;
export function setConfigLoader(loader: ConfigLoader | undefined): void {
  configLoader = loader;
}

export type ConfigDiscovery =
  | { readonly status: "missing"; readonly paths: ConfigPaths }
  | { readonly status: "invalid"; readonly paths: ConfigPaths; readonly problems: readonly ConfigProblem[] }
  | {
      readonly status: "ok";
      readonly paths: ConfigPaths;
      readonly config: HindsightConfig;
      /** 实际参与合并的文件，按覆盖顺序（全局在前）。 */
      readonly loaded: readonly string[];
    };

export function defaultConfigPaths(cwd: string): ConfigPaths {
  return {
    global: join(homedir(), ".omp", "agent", "omp-hindsight.json"),
    project: join(cwd, ".omp", "omp-hindsight.json"),
  };
}

/**
 * 单层候选：默认路径按 `CONFIG_FILE_CANDIDATES` 的主名 → JSONC → 旧名顺序探测；
 * 显式传入的 `ConfigPaths` 保持旧行为（主名 → `.jsonc` 后缀），不在自定义目录里猜旧名。
 */
function layerCandidates(path: string, defaultPath: string): string[] {
  if (path !== defaultPath) return [path, `${path}c`];
  const directory = dirname(path);
  return CONFIG_FILE_CANDIDATES.map((name) => join(directory, name));
}

/** 每个归一化层只保留显式贡献；默认值与必填校验在合并之后由 `parseConfig` 统一施加。 */
function mergeWarnings(groups: readonly (readonly ConfigProblem[])[]): ConfigProblem[] {
  const seen = new Set<string>();
  const warnings: ConfigProblem[] = [];
  for (const group of groups) {
    for (const warning of group) {
      const key = `${warning.key}\u0000${warning.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      warnings.push(warning);
    }
  }
  return warnings;
}

export async function loadConfig(
  cwd: string,
  role: string | null = null,
  paths: ConfigPaths = defaultConfigPaths(cwd),
): Promise<ConfigDiscovery> {
  if (configLoader !== undefined) return configLoader(cwd, role, paths);
  const defaults = defaultConfigPaths(cwd);
  const [globalLayer, projectLayer] = await Promise.all([
    readFirstConfigCandidate(layerCandidates(paths.global, defaults.global)),
    readFirstConfigCandidate(layerCandidates(paths.project, defaults.project)),
  ]);

  // 先出现的坏文件就是可见错误：不向后回退到另一份候选，也不让项目层掩盖全局层的拼写错误。
  const unreadable: ConfigProblem[] = [];
  if (globalLayer.status === "invalid") {
    unreadable.push({ key: globalLayer.path, message: globalLayer.message });
  }
  if (projectLayer.status === "invalid") {
    unreadable.push({ key: projectLayer.path, message: projectLayer.message });
  }
  if (unreadable.length > 0) return { status: "invalid", paths, problems: unreadable };

  if (globalLayer.status === "missing" && projectLayer.status === "missing") return { status: "missing", paths };

  const explicitLocale =
    localeOf(projectLayer) ?? localeOf(globalLayer) ?? resolveLocale("auto");
  // 归一/合并/校验里生成的诊断必须立刻用配置声明的语言，而不是等运行时装配完成。
  return withLocale(explicitLocale, async (): Promise<ConfigDiscovery> => {
    const globalNormalized = globalLayer.status === "ok" ? normalizeConfigLayer(globalLayer.data) : undefined;
    const projectNormalized = projectLayer.status === "ok" ? normalizeConfigLayer(projectLayer.data) : undefined;

    const layerProblems = [...(globalNormalized?.problems ?? []), ...(projectNormalized?.problems ?? [])];
    if (layerProblems.length > 0) return { status: "invalid", paths, problems: layerProblems };

    const merged = mergeConfigLayers(globalNormalized?.raw ?? {}, projectNormalized?.raw ?? {});
    const parsed = parseConfig(merged, { role, locale: explicitLocale });
    if (!parsed.ok) return { status: "invalid", paths, problems: parsed.problems };

    const warnings = mergeWarnings([
      globalNormalized?.warnings ?? [],
      projectNormalized?.warnings ?? [],
      parsed.config.warnings ?? [],
    ]);
    const config = warnings.length > 0 ? { ...parsed.config, warnings } : parsed.config;

    const loaded: string[] = [];
    if (globalLayer.status === "ok") loaded.push(globalLayer.path);
    if (projectLayer.status === "ok") loaded.push(projectLayer.path);
    return { status: "ok", paths, config, loaded };
  });
}

/** 单层原始配置里显式声明的语言；`auto` 或缺省不算声明（继续看下一层或环境）。 */
function localeOf(layer: { readonly status: string; readonly data?: Record<string, unknown> }): Locale | undefined {
  if (layer.status !== "ok") return undefined;
  const value = layer.data?.locale;
  return value === "en" || value === "zh" ? value : undefined;
}

/** 未配置时的用户可见说明：指出缺哪份文件、或配置错在哪一项。 */
export function describeDiscovery(discovery: ConfigDiscovery, cwd: string): string {
  switch (discovery.status) {
    case "missing":
      return t("runtime.config.missing", {
        global: discovery.paths.global,
        project: discovery.paths.project,
        cwd,
      });
    case "invalid":
      return [
        t("runtime.config.invalid_header"),
        ...discovery.problems.map((problem) =>
          t("runtime.config.problem", {
            key: problem.key || t("runtime.config.root_key"),
            message: problem.message,
          }),
        ),
      ].join("\n");
    case "ok":
      return discovery.config.enabled
        ? t("runtime.config.not_assembled")
        : t("runtime.config.disabled");
  }
}

/**
 * 写项目层配置：只写项目 **patch**，绝不把全局默认值序列化进项目文件。
 *
 * 读取当前生效的项目文件（可能是旧名或 `.jsonc`）作为种子，由 core 的
 * `saveProjectPatch` 原子替换首选 `omp-hindsight.json`。若当前生效的是别名/JSONC，
 * 旧文件原样保留；只把它的原始对象（含编辑器不认识的字段与禁用 bank 墓碑）带进新文件。
 * 入参刻意放宽成原始配置形状：这里只做「读旧文件 → 合并 → 写盘」，
 * 用运行时类型会挡住 `{ id, enabled: false }` 这种合法写法。
 */
export async function saveProjectConfig(cwd: string, patch: Readonly<Record<string, unknown>>): Promise<void> {
  const paths = defaultConfigPaths(cwd);
  const active = await readFirstConfigCandidate(layerCandidates(paths.project, paths.project));
  if (active.status === "invalid") {
    // 覆盖一份写坏的文件会丢掉用户手写的内容；报出来让人先修，写盘不在此处悄悄发生。
    throw new Error(t("runtime.config.write_failed", { project: paths.project, message: active.message }));
  }
  const activeProjectRaw = active.status === "ok" ? active.data : {};
  await saveProjectPatch(paths.project, activeProjectRaw, patchLayer(patch));
}

function patchLayer(patch: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const layer: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    // `pathMapping` 已废弃（INV-14）：配置校验会拒绝它，写进项目文件只会让下一次加载失败。
    if (value === undefined || key === "pathMapping") continue;
    layer[key] = value;
  }
  return layer;
}

// ─────────────────────────────────────────────────────────────
// 运行时
// ─────────────────────────────────────────────────────────────

export interface RuntimeLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

let logger: RuntimeLogger | undefined;

export function setRuntimeLogger(next: RuntimeLogger | undefined): void {
  logger = next;
}

export interface RuntimeStatus {
  readonly healthy: boolean;
  readonly version?: string;
  readonly error?: string;
}

/** `hindsight://plugin/operations` 的一条记录：这次工具调用做了什么、走到了哪条提示。 */
export interface PluginOperation {
  readonly seq: number;
  readonly at: string;
  readonly status: "ok" | "hint";
  /** 已执行的动作 id，按执行顺序。 */
  readonly actions: readonly string[];
  /** 提示场景（`HINT_TEMPLATES` 的 scenario），成功为 null。 */
  readonly hint: string | null;
  readonly role: string | null;
}

const OPERATION_LOG_LIMIT = 50;

/** 运行时的属主身份：谁装配了它，属于哪个主会话。子会话只读视图永远不含子会话 ID。 */
export interface RuntimeOwnerIdentity {
  readonly sessionId: string | null;
  readonly sessionFile: string | null;
  readonly agentId: string | null;
  readonly agentKind: "main" | "sub" | null;
  readonly cwd: string;
}

export interface RuntimeOptions {
  readonly config: HindsightConfig;
  /** omp 工作区根目录：本地重试队列落在它下面。 */
  readonly cwd: string;
  readonly paths: ConfigPaths;
  readonly loaded: readonly string[];
  readonly mainSessionId?: string | null;
  /** 主会话的 session file；绑定与跨会话回查都会用到。 */
  readonly sessionFile?: string | null;
  readonly agentId?: string | null;
  readonly agentKind?: "main" | "sub" | null;
  /** 只读子视图：禁用 bank 对齐与队列写/重放。缺省由 `agentKind === "sub"` 推导。 */
  readonly readOnly?: boolean;
  /** 生效的提示词包；缺省为内置包（测试与不经会话装配的构造点不需要先读盘）。 */
  readonly promptPack?: PromptPack;
  /** 覆盖配置代际；正常构造点不需要传。 */
  readonly generation?: string;
}

/** 同一份配置得到同一代际；配置变更即换代，已捕获的策略快照据此失效。 */
function configGeneration(config: HindsightConfig): string {
  return createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 16);
}

/** 只读子视图的队列：可以查看，不允许写或重放，避免子代理产生后台维护副作用。 */
class ReadOnlyRetryQueue extends RetryQueue {
  override async enqueue(_bank: string, _item: RetainItem, _options: EnqueueOptions = {}): Promise<QueuedRetry> {
    throw new Error(t("runtime.read_only_queue"));
  }

  override async process(_submitter: RetainSubmitter): Promise<QueueRunReport> {
    return { sent: [], queued: [], failed: [], corrupt: [] };
  }
}

export class HindsightPluginRuntime {
  readonly config: HindsightConfig;
  /** 本会话生效的语言；会话内不变，所有派生运行时（子代理）继承同一值。 */
  readonly locale: Locale;
  readonly cwd: string;
  readonly promptPack: PromptPack;
  readonly client: HindsightHttpClient;
  readonly queue: RetryQueue;
  readonly paths: ConfigPaths;
  readonly loaded: readonly string[];
  readonly mainSessionId: string | null;
  readonly mainSessionFile: string | null;
  readonly readOnly: boolean;
  /** 不可变的配置代际：同一会话生命周期内不变，重建运行时才换代。 */
  readonly generation: string;
  readonly owner: RuntimeOwnerIdentity;
  /** 最近一次探测的结论；未探测时 healthy=false 且 error 说明原因。 */
  status: RuntimeStatus;

  #operations: PluginOperation[] = [];
  #nextSeq = 1;

  constructor(options: RuntimeOptions) {
    this.config = options.config;
    this.locale = resolveLocale(options.config.locale);
    this.status = { healthy: false, error: t("runtime.status.not_probed", undefined, this.locale) };
    this.cwd = options.cwd;
    this.promptPack = options.promptPack ?? getBuiltinPromptPack();
    this.mainSessionId = options.mainSessionId ?? null;
    this.mainSessionFile = options.sessionFile ?? null;
    this.readOnly = options.readOnly ?? options.agentKind === "sub";
    this.generation = options.generation ?? configGeneration(options.config);
    this.owner = {
      sessionId: this.mainSessionId,
      sessionFile: this.mainSessionFile,
      agentId: options.agentId ?? null,
      agentKind: options.agentKind ?? (this.mainSessionId === null ? null : "main"),
      cwd: options.cwd,
    };
    this.client = httpClientFromConfig(options.config);
    this.queue = this.readOnly
      ? new ReadOnlyRetryQueue({
          projectRoot: options.cwd,
          maxAttempts: options.config.retryQueueMaxAttempts,
        })
      : new RetryQueue({
          projectRoot: options.cwd,
          maxAttempts: options.config.retryQueueMaxAttempts,
        });
    this.paths = options.paths;
    this.loaded = options.loaded;
  }

  /** 配置文件里的 bank 短名 → 配置项；资源树与 judge 选项共用这一份。 */
  bank(id: string): BankConfig | undefined {
    return this.config.banks.find((bank) => bank.id === id);
  }

  recordOperation(entry: Omit<PluginOperation, "seq" | "at">): PluginOperation {
    const record: PluginOperation = { seq: this.#nextSeq, at: new Date().toISOString(), ...entry };
    this.#nextSeq += 1;
    this.#operations = [...this.#operations.slice(-(OPERATION_LOG_LIMIT - 1)), record];
    return record;
  }

  operations(): readonly PluginOperation[] {
    return this.#operations;
  }

  operation(seq: number): PluginOperation | undefined {
    return this.#operations.find((entry) => entry.seq === seq);
  }

  /**
   * 把配置声明的 bank 形态同步到服务端。
   *
   * 服务端缺省的自动建库绕过抽取模板，所以这一步必须赶在第一次写入之前；
   * 单个 bank 对齐失败只记一条日志，其余 bank 与会话启动照常。
   *
   * 只读子视图（seeker / 普通子代理）绝不触发它：建库与配置对齐是主会话的一次性运维动作。
   *
   * 【门牌与服务端配置漂移问题说明 (T1-14)】：
   * 此前服务端配置与插件门牌自报存在漂移（例如门牌报 maxTokens 1200 / recallPreferObservations true，
   * 但服务端实际为 2048 / false）。这是由于历史实现中 alignBank 仅同步了 description，
   * 服务端缺少 recallPreferObservations 与 recallMaxTokens 参数覆盖。
   * 这里显式传入配置里的 recallPreferObservations 与 bank.recall.maxTokens，确保服务端与门牌严格一致。
   */
  async alignBanks(): Promise<void> {
    if (this.readOnly) return;
    for (const bank of this.config.banks) {
      try {
        await this.client.alignBank(bank.bankId, {
          description: bank.description,
          recallPreferObservations: this.config.recallPreferObservations,
          recallMaxTokens: bank.recall.maxTokens,
        });
      } catch (error) {
        logger?.warn("hindsight.bank.align_failed", {
          bank: bank.id,
          bankId: bank.bankId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 会话作用域注册表
// ─────────────────────────────────────────────────────────────

/** 插件承接受理的两种调用方上下文：扩展钩子与 `hindsight://` 资源读取。 */
export type RuntimeContext = ExtensionContext | ResolveContext;

export interface CallerIdentity {
  readonly sessionId: string | null;
  readonly sessionFile: string | null;
  readonly cwd: string | null;
  readonly agentId: string | null;
  readonly agentKind: "main" | "sub" | null;
  /** 父 agent 的注册表 id（omp `ExtensionAgentIdentity.parentId`）。 */
  readonly parentId: string | null;
  /** 父会话的 session id（session header 的 `parentSession`）；task 子会话通常也有。 */
  readonly parentSessionId: string | null;
}

function isExtensionContext(ctx: RuntimeContext): ctx is ExtensionContext {
  return "sessionManager" in ctx && typeof (ctx as ExtensionContext).sessionManager?.getSessionId === "function";
}

/** 提取调用方的精确身份；缺失的字段保持 null，绝不拿 cwd 冒充 session。 */
function callerIdentity(ctx: RuntimeContext): CallerIdentity {
  if (isExtensionContext(ctx)) {
    const manager = ctx.sessionManager;
    const file = manager.getSessionFile();
    return {
      sessionId: manager.getSessionId() ?? null,
      sessionFile: file === undefined ? null : resolve(file),
      cwd: ctx.cwd ?? null,
      agentId: ctx.agent?.id ?? null,
      agentKind: ctx.agent?.kind ?? null,
      parentId: ctx.agent?.parentId ?? null,
      parentSessionId: manager.getHeader()?.parentSession ?? null,
    };
  }
  return {
    sessionId: ctx.sessionId ?? null,
    sessionFile: ctx.sessionFile === undefined ? null : resolve(ctx.sessionFile),
    cwd: ctx.cwd ?? null,
    agentId: null,
    agentKind: null,
    parentId: null,
    parentSessionId: null,
  };
}

/**
 * 调用方最精确的会话键：session ID 优先，其次 session file，再次 agent id，最后才是 cwd。
 * `cwd:` 键只用于没有宿主身份的旧读取器；有精确身份时绝不降级到它。
 */
export function resolveSessionKey(ctx: RuntimeContext): string | undefined {
  const identity = callerIdentity(ctx);
  if (identity.sessionId !== null) return `session:${identity.sessionId}`;
  if (identity.sessionFile !== null) return `file:${identity.sessionFile}`;
  if (identity.agentId !== null) return `agent:${identity.agentId}`;
  if (identity.cwd !== null) return `cwd:${identity.cwd}`;
  return undefined;
}

interface RuntimeBinding {
  readonly runtime: HindsightPluginRuntime;
  readonly identity: CallerIdentity;
}

const bindings = new Set<RuntimeBinding>();
const bySessionId = new Map<string, RuntimeBinding>();
const bySessionFile = new Map<string, RuntimeBinding>();
const byAgentId = new Map<string, RuntimeBinding>();
/** 显式失败关闭的调用方：查无受限运行时就是没有运行时，绝不回退到父会话。 */
const deniedSessionIds = new Set<string>();
const deniedSessionFiles = new Set<string>();
const deniedAgentIds = new Set<string>();

function clearDenial(identity: CallerIdentity): void {
  if (identity.sessionId !== null) deniedSessionIds.delete(identity.sessionId);
  if (identity.sessionFile !== null) deniedSessionFiles.delete(identity.sessionFile);
  if (identity.agentId !== null) deniedAgentIds.delete(identity.agentId);
}

function detachBinding(binding: RuntimeBinding): void {
  bindings.delete(binding);
  const { sessionId, sessionFile, agentId } = binding.identity;
  if (sessionId !== null && bySessionId.get(sessionId) === binding) bySessionId.delete(sessionId);
  if (sessionFile !== null && bySessionFile.get(sessionFile) === binding) bySessionFile.delete(sessionFile);
  if (agentId !== null && byAgentId.get(agentId) === binding) byAgentId.delete(agentId);
}

function attachBinding(binding: RuntimeBinding): void {
  bindings.add(binding);
  const { sessionId, sessionFile, agentId } = binding.identity;
  if (sessionId !== null) bySessionId.set(sessionId, binding);
  if (sessionFile !== null) bySessionFile.set(sessionFile, binding);
  if (agentId !== null) byAgentId.set(agentId, binding);
}

/** 替换同一会话键上的旧绑定，再挂上新的运行时，不留下跨会话的幽灵运行时。 */
function replaceBinding(identity: CallerIdentity, runtime: HindsightPluginRuntime): void {
  const stale: RuntimeBinding[] = [];
  if (identity.sessionId !== null) {
    const current = bySessionId.get(identity.sessionId);
    if (current !== undefined) stale.push(current);
  }
  if (identity.sessionFile !== null) {
    const current = bySessionFile.get(identity.sessionFile);
    if (current !== undefined) stale.push(current);
  }
  if (identity.agentId !== null) {
    const current = byAgentId.get(identity.agentId);
    if (current !== undefined) stale.push(current);
  }
  for (const binding of stale) detachBinding(binding);
  attachBinding({ runtime, identity });
}

export function bindRuntime(ctx: RuntimeContext, runtime: HindsightPluginRuntime): string | undefined {
  const identity = callerIdentity(ctx);
  if (identity.sessionId === null && identity.sessionFile === null && identity.agentId === null && identity.cwd === null) {
    return undefined;
  }
  clearDenial(identity);
  replaceBinding(identity, runtime);
  return resolveSessionKey(ctx);
}

/**
 * 显式失败关闭：为这个调用方摘掉所有绑定并禁止父会话回退。
 * seeker handoff 无效或缺失时用它，保证 `runtimeFor` 返回 undefined 而不是父会话的完整运行时。
 */
export function denyRuntime(ctx: RuntimeContext): string | undefined {
  const identity = callerIdentity(ctx);
  if (identity.sessionId !== null) deniedSessionIds.add(identity.sessionId);
  if (identity.sessionFile !== null) deniedSessionFiles.add(identity.sessionFile);
  if (identity.agentId !== null) deniedAgentIds.add(identity.agentId);
  for (const binding of [...bindings]) {
    const { sessionId, sessionFile, agentId } = binding.identity;
    if (sessionId !== null && sessionId === identity.sessionId) detachBinding(binding);
    else if (sessionFile !== null && sessionFile === identity.sessionFile) detachBinding(binding);
    else if (agentId !== null && agentId === identity.agentId) detachBinding(binding);
  }
  return resolveSessionKey(ctx);
}

/** 解除调用方身份上的绑定；传入 runtime 时只解除这一个，避免误删同会话的新实例。 */
export function unbindRuntime(ctx: RuntimeContext, runtime?: HindsightPluginRuntime): void {
  const identity = callerIdentity(ctx);
  const matches = new Set<RuntimeBinding>();
  if (identity.sessionId !== null) {
    const binding = bySessionId.get(identity.sessionId);
    if (binding !== undefined) matches.add(binding);
  }
  if (identity.sessionFile !== null) {
    const binding = bySessionFile.get(identity.sessionFile);
    if (binding !== undefined) matches.add(binding);
  }
  if (identity.agentId !== null) {
    const binding = byAgentId.get(identity.agentId);
    if (binding !== undefined) matches.add(binding);
  }
  for (const binding of matches) {
    if (runtime === undefined || binding.runtime === runtime) detachBinding(binding);
  }
}

/** 旧的无身份读取器：只有唯一一个非只读属主匹配该 cwd 时才放行，绝不猜第二个。 */
function uniqueRuntimeForCwd(cwd: string): HindsightPluginRuntime | undefined {
  const runtimes = new Set<HindsightPluginRuntime>();
  for (const binding of bindings) {
    if (binding.identity.cwd !== cwd) continue;
    if (binding.runtime.readOnly) continue;
    runtimes.add(binding.runtime);
  }
  return runtimes.size === 1 ? [...runtimes][0] : undefined;
}

function directBinding(identity: CallerIdentity): RuntimeBinding | undefined {
  if (identity.sessionId !== null) {
    const binding = bySessionId.get(identity.sessionId);
    if (binding !== undefined) return binding;
  }
  if (identity.sessionFile !== null) {
    const binding = bySessionFile.get(identity.sessionFile);
    if (binding !== undefined) return binding;
  }
  if (identity.agentId !== null) {
    const binding = byAgentId.get(identity.agentId);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/**
 * 解析调用方所属的运行时。
 *
 * - 精确 session ID / session file 命中优先；
 * - 子代理可沿 `agent.parentId` 找到父会话的运行时，但不同父会话之间绝不共享；
 * - 带精确身份却查无绑定时失败关闭（返回 undefined），避免串会话；
 * - 旧的无身份读取器只有在同一 cwd 恰有一个非只读属主时才拿到运行时。
 */
export function runtimeFor(ctx: RuntimeContext): HindsightPluginRuntime | undefined {
  const identity = callerIdentity(ctx);
  if (
    (identity.sessionId !== null && deniedSessionIds.has(identity.sessionId))
    || (identity.sessionFile !== null && deniedSessionFiles.has(identity.sessionFile))
    || (identity.agentId !== null && deniedAgentIds.has(identity.agentId))
  ) {
    return undefined;
  }
  const direct = directBinding(identity);
  if (direct !== undefined) return direct.runtime;

  if (identity.parentId !== null) {
    const parent = byAgentId.get(identity.parentId);
    if (parent !== undefined) return parent.runtime;
  }
  if (identity.parentSessionId !== null) {
    const parent = bySessionId.get(identity.parentSessionId);
    if (parent !== undefined) return parent.runtime;
  }

  const explicitIdentity = identity.sessionId !== null || identity.sessionFile !== null;
  if (explicitIdentity) {
    // 子代理在父会话尚未绑定精确 ID 时，允许唯一 cwd 属主兜底；多个属主一律失败关闭。
    if (identity.agentKind === "sub" && identity.cwd !== null) return uniqueRuntimeForCwd(identity.cwd);
    return undefined;
  }

  return identity.cwd === null ? undefined : uniqueRuntimeForCwd(identity.cwd);
}

// ─────────────────────────────────────────────────────────────
// 单例与探测（过渡兼容；Wave 3 收口）
// ─────────────────────────────────────────────────────────────

let active: HindsightPluginRuntime | undefined;

export function getRuntime(): HindsightPluginRuntime | undefined {
  return active;
}

/** 过渡单例写入：同时把运行时绑定到它自己的主会话身份。 */
export function setRuntime(runtime: HindsightPluginRuntime | undefined): void {
  active = runtime;
  if (runtime === undefined) return;
  const identity: CallerIdentity = {
    sessionId: runtime.mainSessionId,
    sessionFile: runtime.mainSessionFile,
    cwd: runtime.cwd,
    agentId: runtime.owner.agentId,
    agentKind: runtime.owner.agentKind,
    parentId: null,
    parentSessionId: null,
  };
  if (identity.sessionId === null && identity.sessionFile === null && identity.agentId === null && identity.cwd === null) return;
  clearDenial(identity);
  replaceBinding(identity, runtime);
}

/** 清除单例与全部绑定；传入 runtime 时只清除它的绑定。 */
export function stopRuntime(runtime?: HindsightPluginRuntime): void {
  if (runtime === undefined) {
    active = undefined;
    bindings.clear();
    bySessionId.clear();
    bySessionFile.clear();
    byAgentId.clear();
    deniedSessionIds.clear();
    deniedSessionFiles.clear();
    deniedAgentIds.clear();
    return;
  }
  if (active === runtime) active = undefined;
  for (const binding of [...bindings]) {
    if (binding.runtime === runtime) detachBinding(binding);
  }
}

/** 探一次 `/version`：成功即 healthy 并记下版本，失败只更新状态，不抛给调用方。 */
export async function probeRuntime(runtime: HindsightPluginRuntime | undefined = active): Promise<RuntimeStatus> {
  if (runtime === undefined) return { healthy: false, error: t("runtime.status.no_runtime") };
  try {
    const signal = runtime.config.timeoutMs > 0 ? AbortSignal.timeout(runtime.config.timeoutMs) : undefined;
    const version = await runtime.client.getVersion({
      signal,
    });
    runtime.status = { healthy: true, version: version.api_version };
  } catch (error) {
    runtime.status = { healthy: false, error: error instanceof Error ? error.message : String(error) };
  }
  return runtime.status;
}
