/**
 * `hindsight://` 资源树：宿主侧的协议实现。
 *
 * 路由匹配交给 core 的 `matchPath`（模式表在 SSOT），数据交给 core 的
 * `HindsightHttpClient`，渲染交给 core 的 `render.ts`。这里只做三件事：
 * 按 `route.endpoint` 取数、给 main 专属视图加作用域闸门、对 core 客户端尚未封装的
 * 端点输出精确的缺口说明（绝不编造内容）。
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import {
  InternalUrlRouter,
  parseInternalUrl,
  type InternalResource,
  type InternalUrl,
  type ProtocolHandler,
  type ResolveContext,
} from "@oh-my-pi/pi-coding-agent/internal-urls";
import type { MentalModelResponse } from "@vectorize-io/hindsight-client";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { HindsightRequestError } from "../core/client.ts";
import { maskSecret, readApiKey } from "../core/config.ts";
import { resolveLocale, t, withLocale, type Locale, type MessageKey } from "../core/i18n.ts";
import { backingMentalModelId } from "../core/ops.ts";
import { buildPath, buildUrl, canonicalAliasPath, matchPath, type MatchedPath } from "../core/paths.ts";
import {
  attachmentExtension,
  describeMentalModelState,
  renderChunk,
  renderChunkList,
  renderDocument,
  renderDocumentList,
  renderKnowledgePage,
  renderMemory,
  renderMentalModel,
  renderOperation,
  renderQueue,
  renderQueueEntry,
  renderRecallList,
  renderResourceError,
  renderResourceGap,
  type RecallAttachmentView,
  type RecallEntryView,
} from "../core/render.ts";
import type { BankConfig, HindsightConfig } from "../core/types.ts";
import { CONFIG_KEYS, type ConfigSection } from "../../ssot/spec.ts";
import {
  describeDiscovery,
  getRuntime,
  loadConfig,
  runtimeFor,
  type HindsightPluginRuntime,
} from "./runtime.ts";

const SCHEME = "hindsight";

// ─────────────────────────────────────────────────────────────
// 注册
// ─────────────────────────────────────────────────────────────

/**
 * 方案级默认保守可变：`PATH_ROUTES` 才是每条路由权威的 `immutable` 来源。
 * 宿主据此决定编辑锚点呈现，不是新鲜度保证，也不是写权限。
 */
export const HINDSIGHT_PROTOCOL_HANDLER: ProtocolHandler = {
  scheme: SCHEME,
  spec: { backing: "file", selectors: "lines", immutable: false },
  // 资源树渲染出的文案跟随调用方会话的语言；无运行时身份时按环境检测。
  resolve: (url, context) => withLocale(localeForRead(context), () => resolveHindsightUrl(url, context)),
  locate: (url, context) => withLocale(localeForRead(context), () => locateHindsightUrl(url, context)),
  enumerate: (url, context) => withLocale(localeForRead(context), () => enumerateHindsightUrl(url, context)),
};

/**
 * 调用方作用域运行时：有明确身份时绝不回落到进程单例。
 * 没有身份字段的旧读取器（只带 cwd）仍可拿到唯一装配的运行时，但 main 专属视图
 * 仍会因为缺少主会话 ID 而被隐藏。
 */
function runtimeForRead(context: ResolveContext | undefined): HindsightPluginRuntime | undefined {
  // 没有调用方上下文才退回单例；带 cwd/身份时必须走 runtimeFor 的唯一匹配/失败关闭。
  return context === undefined ? getRuntime() : runtimeFor(context);
}

function localeForRead(context: ResolveContext | undefined): Locale {
  return runtimeForRead(context)?.locale ?? resolveLocale("auto");
}

/** bank 短名列表：格式化与分隔符由目录统一决定，视图不各自拼。 */
function idList(banks: readonly BankConfig[]): string {
  return banks.map((bank) => `\`${bank.id}\``).join(t("url.list_separator"));
}

const ATTACHMENT_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".bin": "application/octet-stream",
};

function mimeForAttachmentExtension(extension: string): string {
  return ATTACHMENT_MIME_BY_EXTENSION[extension.toLowerCase()] ?? "application/octet-stream";
}

/** 缓存目录段只接受单段安全字符；远端 id 不得把路径带出缓存根。 */
function safeCacheSegment(value: string): string | null {
  if (value.length === 0 || value === "." || value === "..") return null;
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : null;
}

/** 缓存根校验：远端 id 只能落在指定目录内。 */
function containedPath(root: string, fileName: string): string | null {
  const target = resolve(root, fileName);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return target.startsWith(prefix) ? target : null;
}

/**
 * 将远端附件落盘到本地缓存文件。已缓存则直接复用。
 * 返回落盘后的绝对文件路径与 mediaType，远端 404 返回 null。
 */
async function resolveAttachmentCacheFile(
  runtime: HindsightPluginRuntime,
  bank: BankConfig,
  rawId: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ filePath: string; mediaType: string } | null> {
  const dotIndex = rawId.lastIndexOf(".");
  const attachmentId = dotIndex > 0 ? rawId.slice(0, dotIndex) : rawId;
  const extensionCandidate = dotIndex > 0 ? rawId.slice(dotIndex) : "";
  const requestedExtension = /^\.[A-Za-z0-9]{1,8}$/.test(extensionCandidate) ? extensionCandidate : "";
  const safeId = safeCacheSegment(attachmentId);
  const safeBank = safeCacheSegment(bank.bankId);
  if (safeId === null || safeBank === null) return null;

  // 优先存工作区 .omp/cache/hindsight/attachments，失败则回落系统临时目录
  const backend = createHash("sha256").update(runtime.config.baseUrl).digest("hex").slice(0, 12);
  const baseDir = join(cwd, ".omp", "cache", "hindsight", "attachments", backend, safeBank);

  if (requestedExtension.length > 0) {
    const cachedPath = containedPath(baseDir, `${safeId}${requestedExtension}`);
    if (cachedPath !== null) {
      try {
        const existing = await readFile(cachedPath);
        if (existing.length > 0) {
          return { filePath: cachedPath, mediaType: mimeForAttachmentExtension(requestedExtension) };
        }
      } catch {
        // 文件不存在，继续向远端拉取
      }
    }
  }

  let fetched: { data: Buffer; mediaType: string } | null;
  try {
    fetched = await runtime.client.getAttachment(bank.bankId, attachmentId, { signal });
  } catch {
    return null;
  }
  if (fetched === null) return null;

  // 门牌没写后缀时按服务端媒体类型落盘；写了就尊重门牌（read 的图片/PDF 路径依赖它）。
  const extension = requestedExtension.length > 0 ? requestedExtension : attachmentExtension(fetched.mediaType);
  const fileName = `${safeId}${extension}`;
  const targetPath = containedPath(baseDir, fileName);
  if (targetPath === null) return null;
  try {
    await mkdir(baseDir, { recursive: true });
    await writeFile(targetPath, fetched.data);
    return { filePath: targetPath, mediaType: fetched.mediaType };
  } catch {
    // 工作区只读时，回退到临时目录
    const fallbackDir = join(tmpdir(), "omp-hindsight", "attachments", backend, safeBank);
    const fallbackPath = containedPath(fallbackDir, fileName);
    if (fallbackPath === null) return null;
    await mkdir(fallbackDir, { recursive: true });
    await writeFile(fallbackPath, fetched.data);
    return { filePath: fallbackPath, mediaType: fetched.mediaType };
  }
}

/**
 * locate 钩子：专门接管 `:bank/attachments/:id` 的物理文件定位。
 * 对非附件虚拟路由一律返回 null，宿主 router.target 自动回退到 resolve() 渲染虚拟 Markdown。
 */
async function locateHindsightUrl(url: InternalUrl, context?: ResolveContext): Promise<string | null> {
  const runtime = runtimeForRead(context);
  if (runtime === undefined) return null;

  const virtualPath = canonicalAliasPath(virtualPathOf(url));
  const matched = matchPath(virtualPath.replace(LEGACY_KNOWLEDGE_BASE, "$1/knowledge-base"));
  if (matched === null || matched.route.pattern !== ":bank/attachments/:id") {
    return null;
  }

  const request = requestFor(url, matched, runtime, context);
  const bank = bankOf(request);
  if (bank === undefined) return null;

  const rawId = request.params.id ?? "";
  if (rawId.length === 0) return null;

  const cwd = context?.cwd ?? runtime.cwd;
  const cached = await resolveAttachmentCacheFile(runtime, bank, rawId, cwd, context?.signal);
  return cached?.filePath ?? null;
}

/**
 * 进程内协议只注册一次。`pi` 参数保留给统一入口签名，但协议路由本身不需要
 * `tool_call` 钩子：`read` 原样透传 `?q=` 与 `?query=`，两种拼写都由 `queryText` 归一。
 */
export function registerHindsightUrls(pi: ExtensionAPI): void;
export function registerHindsightUrls(): void;
export function registerHindsightUrls(_pi?: ExtensionAPI): void {
  const router = InternalUrlRouter.instance();
  if (!router.canHandle(`${SCHEME}://`)) router.register(HINDSIGHT_PROTOCOL_HANDLER);
}

/**
 * Slice F 的公共入口：按调用方上下文解析一条 `hindsight://` 资源。
 * 工具层与 URL 协议处理共用同一套视图，不维护第二份读路径。
 */
export async function readHindsightResource(url: string, ctx: ResolveContext): Promise<InternalResource> {
  return withLocale(localeForRead(ctx), () => resolveHindsightUrl(parseInternalUrl(url), ctx));
}

// ─────────────────────────────────────────────────────────────
// 视图入参
// ─────────────────────────────────────────────────────────────

interface ViewRequest {
  readonly url: InternalUrl;
  readonly runtime: HindsightPluginRuntime;
  readonly context: ResolveContext | undefined;
  /** 归一后的虚拟路径，提示与门牌都用它。 */
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  /** `PATH_ROUTES` 的权威可变性；错误/引导页会覆盖成 false。 */
  readonly immutable: boolean;
}

type View = (request: ViewRequest) => Promise<InternalResource>;

/** 枚举结果：`content` 已在展开时渲染好时不再二次解析（分块列表只取一次）。 */
interface EnumerationLeaf {
  readonly url: string;
  readonly content?: string;
}

function resource(
  url: InternalUrl,
  content: string,
  contentType: "text/markdown" | "application/json" = "text/markdown",
  immutable = false,
): InternalResource {
  const body = content.endsWith("\n") ? content : `${content}\n`;
  return { url: url.href, content: body, contentType, immutable };
}

/** 路由视图资源：`immutable` 一律取自 SSOT 路由元数据，不在视图里各自猜。 */
function viewResource(
  request: ViewRequest,
  content: string,
  contentType: "text/markdown" | "application/json" = "text/markdown",
): InternalResource {
  return resource(request.url, content, contentType, request.immutable);
}

// ─────────────────────────────────────────────────────────────
// resolve / enumerate
// ─────────────────────────────────────────────────────────────

async function resolveHindsightUrl(url: InternalUrl, context?: ResolveContext): Promise<InternalResource> {
  const runtime = runtimeForRead(context);
  const virtualPath = canonicalAliasPath(virtualPathOf(url));
  const matched = matchPath(virtualPath.replace(LEGACY_KNOWLEDGE_BASE, "$1/knowledge-base"));
  if (runtime === undefined) {
    // 明确身份查无绑定时失败关闭；但 main 专属路由只回“不可见”，不冒用其它会话的数据。
    if (matched !== null && matched.route.scope === "main") {
      return resource(url, mainOnlyText(matched.path), "text/markdown", false);
    }
    const cwd = context?.cwd ?? process.cwd();
    return resource(url, describeDiscovery(await loadConfig(cwd, null), cwd), "text/markdown", false);
  }

  if (matched !== null) {
    if (!visibleTo(matched, context, runtime)) {
      return resource(url, mainOnlyText(matched.path), "text/markdown", false);
    }
    const request = requestFor(url, matched, runtime, context);
    // bank 段先定性：不存在的短名要报"没有这个 bank"，不能让任何视图替它编内容。
    if (matched.bank !== null && bankOf(request) === undefined) return unknownBank(request);
    const gap = GAP_VIEWS[matched.route.pattern];
    if (gap !== undefined) return resource(url, gapText(request, gap), "text/markdown", false);
    const view = ROUTE_VIEWS[matched.route.pattern];
    if (view !== undefined) return view(request);
    return resource(url, unroutedText(request.path), "text/markdown", false);
  }

  return resource(url, unknownPathText(relativePathOf(url), runtime), "text/markdown", false);
}

async function enumerateHindsightUrl(
  url: InternalUrl,
  context?: ResolveContext,
): Promise<Array<{ url: string; content: string }>> {
  const runtime = runtimeForRead(context);
  if (runtime === undefined) return [];
  const virtualPath = canonicalAliasPath(virtualPathOf(url));
  const matched = matchPath(virtualPath.replace(LEGACY_KNOWLEDGE_BASE, "$1/knowledge-base"));
  if (matched === null) return [];
  if (!visibleTo(matched, context, runtime)) return [];

  const request = requestFor(url, matched, runtime, context);
  const leaves: EnumerationLeaf[] =
    matched.route.backing === "leaf"
      ? [{ url: virtualPath }]
      : await (LEAF_EXPANSIONS[matched.route.pattern]?.(request, ENUMERATE_LIMIT) ?? Promise.resolve([]));

  const entries: Array<{ url: string; content: string }> = [];
  for (const leaf of leaves.slice(0, ENUMERATE_LIMIT)) {
    if (leaf.content !== undefined) {
      entries.push({ url: leaf.url, content: leaf.content });
      continue;
    }
    const rendered = await resolveHindsightUrl(parseInternalUrl(leaf.url), context);
    entries.push({ url: leaf.url, content: rendered.content });
  }
  return entries;
}

// ─────────────────────────────────────────────────────────────
// 路径与作用域
// ─────────────────────────────────────────────────────────────

function virtualPathOf(url: InternalUrl): string {
  const authority = url.rawHost ?? url.hostname;
  const pathname = url.rawPathname ?? url.pathname;
  return `${url.protocol}//${authority}${pathname}${url.search}`;
}

/** 旧路径 `:bank/kb` 保留为别名：SSOT 只登记 `:bank/knowledge-base`。 */
const LEGACY_KNOWLEDGE_BASE = /^(hindsight:\/\/[^/?#]+)\/kb(?=[/?#]|$)/;

/** `hindsight://` 之后的部分，用于查未登记别名。 */
function relativePathOf(url: InternalUrl): string {
  return virtualPathOf(url).slice(`${SCHEME}://`.length).replace(/\/+$/, "");
}

function requestFor(
  url: InternalUrl,
  matched: MatchedPath,
  runtime: HindsightPluginRuntime,
  context: ResolveContext | undefined,
): ViewRequest {
  return {
    url,
    runtime,
    context,
    path: matched.path,
    params: matched.params,
    query: matched.query,
    immutable: matched.route.immutable,
  };
}

/** 主会话专属视图（queue、plugin/*）只对装配运行时的那个会话身份开放；只读子视图一律不可见。 */
function visibleTo(matched: MatchedPath, context: ResolveContext | undefined, runtime: HindsightPluginRuntime): boolean {
  if (matched.route.scope !== "main") return true;
  if (runtime.readOnly) return false;
  return isMainSession(runtime, context);
}

function isMainSession(runtime: HindsightPluginRuntime, context: ResolveContext | undefined): boolean {
  if (context?.sessionId !== undefined && runtime.mainSessionId !== null) {
    return context.sessionId === runtime.mainSessionId;
  }
  if (context?.sessionFile !== undefined && runtime.mainSessionFile !== null) {
    return resolve(context.sessionFile) === runtime.mainSessionFile;
  }
  return false;
}

function mainOnlyText(path: string): string {
  return renderResourceError({
    title: t("url.error.title_main_only"),
    path,
    detail: t("url.error.main_only_detail"),
    nextSteps: [t("url.error.main_only_step_banks"), t("url.error.main_only_step_search")],
  });
}

function unknownPathText(relative: string, runtime: HindsightPluginRuntime): string {
  return renderResourceError({
    title: t("url.error.title_unknown_path"),
    path: `${SCHEME}://${relative}`,
    detail: t("url.error.unknown_path_detail", {
      scheme: SCHEME,
      banks: idList(runtime.config.banks) || t("url.none"),
    }),
    nextSteps: [
      t("url.error.step_read_root"),
      t("url.error.step_recall"),
      t("url.error.step_documents"),
    ],
  });
}

function unroutedText(path: string): string {
  return renderResourceError({
    title: t("url.error.title_unrouted"),
    path,
    detail: t("url.error.unrouted_detail"),
    nextSteps: [t("url.error.unrouted_step")],
  });
}

function gapText(request: ViewRequest, spec: GapSpec): string {
  return renderResourceGap({
    path: request.path,
    endpoint: spec.endpoint,
    gap: t("url.error.gap_detail"),
    alternatives: [t(spec.alternative)],
  });
}

// ─────────────────────────────────────────────────────────────
// bank 视图的公共前提
// ─────────────────────────────────────────────────────────────

function bankOf(request: ViewRequest): BankConfig | undefined {
  return request.runtime.bank(request.params.bank ?? "");
}

function unknownBank(request: ViewRequest): InternalResource {
  const known = idList(request.runtime.config.banks);
  return resource(
    request.url,
    renderResourceError({
      title: t("url.error.title_unknown_bank"),
      path: request.path,
      detail: t("url.error.unknown_bank_detail", {
        banks: known || t("url.error.no_banks_registered"),
      }),
      nextSteps: [t("url.error.step_confirm_shortname"), t("url.error.step_recall")],
    }),
    "text/markdown",
    false,
  );
}

function notFound(request: ViewRequest, what: string, hint: string): InternalResource {
  return resource(
    request.url,
    renderResourceError({
      title: t("url.error.title_not_found"),
      path: request.path,
      detail: what,
      nextSteps: [hint],
    }),
    "text/markdown",
    false,
  );
}

function invalidId(request: ViewRequest, detail: string, hint: string): InternalResource {
  return resource(
    request.url,
    renderResourceError({
      title: t("url.error.title_bad_id"),
      path: request.path,
      detail,
      nextSteps: [hint],
    }),
    "text/markdown",
    false,
  );
}

/** 包装叶视图的 HindsightRequestError：404 → notFound 友好页；400 → 标识符格式不对引导页 */
async function leafFetch<T>(request: ViewRequest, fetcher: () => Promise<T>): Promise<T | InternalResource> {
  try {
    return await fetcher();
  } catch (error) {
    if (error instanceof HindsightRequestError) {
      if (error.statusCode === 404) {
        return notFound(
          request,
          t("url.error.not_found_404", { message: error.message }),
          t("url.error.not_found_hint"),
        );
      }
      if (error.statusCode === 400) {
        return invalidId(
          request,
          t("url.error.bad_request_400", { message: error.message }),
          t("url.error.bad_request_hint"),
        );
      }
    }
    throw error;
  }
}

/**
 * 叶取数可能返回实体也可能返回错误页。不能用 `"content" in value` 区分：
 * 心智模型响应本身就有 `content` 字段，会被误判成资源页。
 */
function isResource(value: unknown): value is InternalResource {
  return typeof value === "object" && value !== null && "contentType" in value && "url" in value;
}

// ─────────────────────────────────────────────────────────────
// 构建中状态
//   知识页与心智模型的正文由异步刷新任务写出来：任务还在排队或执行时，读到空正文
//   只说明构建没写完。唯一能证明这一点的证据是该模型名下的 pending/processing 任务。
// ─────────────────────────────────────────────────────────────

const BUILD_OPERATION_STATUSES = ["processing", "pending"] as const;

/** 该 bank 在跑的模型刷新任务：心智模型 id → 任务 id。读不到任务列表时按没有在跑处理。 */
async function pendingBuildOperations(request: ViewRequest, bank: BankConfig): Promise<Map<string, string>> {
  const pending = new Map<string, string>();
  for (const status of BUILD_OPERATION_STATUSES) {
    try {
      const list = await request.runtime.client.listOperations(bank.bankId, {
        status,
        type: "refresh_mental_model",
        limit: 100,
        signal: request.context?.signal,
      });
      for (const entry of list.operations) {
        const modelId = entry.mental_model_id;
        if (modelId !== null && !pending.has(modelId)) pending.set(modelId, entry.id);
      }
    } catch {
      // 读不到任务列表只说明「无法证明还在构建」：照常渲染，别把读页面变成失败。
    }
  }
  return pending;
}

/** 知识页的正文由它的支撑模型写出来；模型 id 只在知识库树上，取不到就当作没有在跑的构建。 */
async function pendingBuildForPage(
  request: ViewRequest,
  bank: BankConfig,
  pageId: string,
): Promise<string | null> {
  let mentalModelId: string | null;
  try {
    mentalModelId = await backingMentalModelId(request.runtime.client, bank.bankId, pageId);
  } catch {
    return null;
  }
  if (mentalModelId === null) return null;
  return (await pendingBuildOperations(request, bank)).get(mentalModelId) ?? null;
}

// ─────────────────────────────────────────────────────────────
// 各路由的视图
// ─────────────────────────────────────────────────────────────

const ROUTE_VIEWS: Readonly<Record<string, View>> = {
  "": rootView,
  ":bank": bankRootView,
  ":bank/documents": documentIndex,
  ":bank/documents/:doc": documentLeaf,
  ":bank/documents/:doc/chunks": chunkIndex,
  ":bank/documents/:doc/chunks/:n": chunkByIndex,
  ":bank/chunks/:id": chunkLeaf,
  ":bank/facts": factsIndex,
  ":bank/facts/:id": factLeaf,
  ":bank/recall": recallIndex,
  ":bank/observations": observationsIndex,
  ":bank/knowledge-base": knowledgeTreeView,
  ":bank/knowledge-base/pages/:id": knowledgePageView,
  ":bank/mental-models": mentalModelIndex,
  ":bank/mental-models/:id": mentalModelLeaf,
  ":bank/operations": operationIndex,
  ":bank/operations/:id": operationLeaf,
  ":bank/attachments": attachmentsIndexView,
  ":bank/attachments/:id": attachmentLeaf,
  queue: queueView,
  "queue/:id": queueEntryView,
  "plugin/queue": queueView,
  "plugin/queue/:id": queueEntryView,
  "plugin/status.json": statusView,
  "plugin/operations": journalView,
  "plugin/operations/:seq": journalEntryView,
  "plugin/config": configView,
};

interface GapSpec {
  readonly endpoint: string;
  /** 延迟到渲染时再查目录：模块级常量求值早于任何会话语言。 */
  readonly alternative: MessageKey;
}

/** core 客户端没有封装的端点：给出端点与可用替代，适配层不另建传输（契约 §一）。 */
const GAP_VIEWS: Readonly<Record<string, GapSpec>> = {
  ":bank/observations/scopes": {
    endpoint: "GET /banks/:bank/observations/scopes",
    alternative: "url.gap.observations_scopes",
  },
  ":bank/entities": {
    endpoint: "GET /banks/:bank/entities",
    alternative: "url.gap.entities",
  },
  ":bank/entities/graph": {
    endpoint: "GET /banks/:bank/graph",
    alternative: "url.gap.entities_graph",
  },
  ":bank/tags": {
    endpoint: "GET /banks/:bank/tags",
    alternative: "url.gap.tags",
  },
  ":bank/directives": {
    endpoint: "GET /banks/:bank/directives",
    alternative: "url.gap.directives",
  },
  ":bank/directives/:id": {
    endpoint: "GET /banks/:bank/directives/:id",
    alternative: "url.gap.directive_id",
  },
  ":bank/llm-requests": {
    endpoint: "GET /banks/:bank/llm-requests",
    alternative: "url.gap.llm_requests",
  },
  ":bank/stats": {
    endpoint: "GET /banks/:bank/stats",
    alternative: "url.gap.stats",
  },
  ":bank/mental-models/index": {
    endpoint: "GET /banks/:bank/mental-models",
    alternative: "url.gap.mental_models_index",
  },
};

async function rootView(request: ViewRequest): Promise<InternalResource> {
  const { runtime } = request;
  const status = runtime.status;
  const lines = [
    t("url.root.title"),
    "",
    status.healthy
      ? t("url.root.status_healthy", { version: status.version ?? t("url.root.version_unknown") })
      : t("url.root.status_degraded", { error: status.error ?? t("url.root.not_probed") }),
  ];
  // 检索子代理的只读视图不暴露 baseUrl、配置文件与队列等运维面。
  if (!runtime.readOnly) {
    lines.push(
      t("url.root.base_url", { url: runtime.config.baseUrl }),
      t("url.root.config_sources", {
        paths: runtime.loaded.map((path) => `\`${path}\``).join(t("url.list_separator")) || t("url.none"),
      }),
    );
  }
  lines.push("", t("url.root.banks_heading"), "");
  if (runtime.config.banks.length === 0) {
    lines.push(t("url.root.no_banks"));
  }
  for (const bank of runtime.config.banks) {
    const description =
      bank.description === null || bank.description.length === 0
        ? t("url.root.bank_description_missing")
        : bank.description;
    lines.push(
      `- \`${bank.id}\` — ${description}`,
      t("url.root.bank_recall", {
        url: buildUrl(":bank/recall", { bank: bank.id }, { query: t("url.query_placeholder") }),
      }),
      t("url.root.bank_documents", {
        url: buildUrl(":bank/documents", { bank: bank.id }, { query: t("url.query_placeholder") }),
      }),
      t("url.root.bank_observations", {
        url: buildUrl(":bank/observations", { bank: bank.id }, { query: t("url.query_placeholder") }),
      }),
      t("url.root.bank_knowledge_base", { path: buildPath(":bank/knowledge-base", { bank: bank.id }) }),
      t("url.root.bank_mental_models", { path: buildPath(":bank/mental-models", { bank: bank.id }) }),
      t("url.root.bank_attachments", { path: buildPath(":bank/attachments", { bank: bank.id }) }),
    );
    if (!runtime.readOnly) {
      lines.push(
        t("url.root.bank_operations", { path: buildPath(":bank/operations", { bank: bank.id }) }),
        t("url.root.bank_stats", { path: buildPath(":bank/stats", { bank: bank.id }) }),
      );
    }
  }
  lines.push("", t("url.root.deep_heading"), "", t("url.root.deep_line_1"), t("url.root.deep_line_2"));
  if (!runtime.readOnly) {
    lines.push(
      "",
      t("url.root.ops_heading"),
      "",
      t("url.root.ops_queue", { path: buildPath("queue", {}) }),
      t("url.root.ops_journal", { path: buildPath("plugin/operations", {}) }),
      t("url.root.ops_config", { path: buildPath("plugin/config", {}) }),
      t("url.root.ops_status", { path: buildPath("plugin/status.json", {}) }),
    );
  }
  return viewResource(request, lines.join("\n"));
}

/**
 * bank 根：`hindsight://<bank>` 是每个库自己的入口。
 *
 * 它同时是工具层 `target: hindsight://<bank>` 的解析落点，所以这里只读配置与
 * 局部状态，不发远端请求——裸门牌不该因为服务端不可达而读不出来。
 */
async function bankRootView(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const subResource = (pattern: string): string => buildPath(pattern, { bank: bank.id });
  const lines = [
    t("url.bank.title", { bank: bank.id }),
    "",
    t("url.bank.access_line", { access: bank.access, mode: bank.retain.mode }),
    t("url.bank.description_line", {
      description: bank.description ?? t("url.bank.description_missing"),
    }),
  ];
  if (!request.runtime.readOnly) {
    lines.push(t("url.bank.bank_id", { bankId: bank.bankId }));
  }
  lines.push(
    "",
    t("url.bank.children_heading"),
    "",
    t("url.bank.link_recall", {
      url: buildUrl(":bank/recall", { bank: bank.id }, { query: t("url.query_placeholder") }),
    }),
    t("url.bank.link_documents", {
      url: buildUrl(":bank/documents", { bank: bank.id }, { query: t("url.query_placeholder") }),
    }),
    t("url.bank.link_attachments", { path: subResource(":bank/attachments") }),
    t("url.bank.link_knowledge_base", { path: subResource(":bank/knowledge-base") }),
    t("url.bank.link_mental_models", { path: subResource(":bank/mental-models") }),
    t("url.bank.link_facts", {
      url: buildUrl(":bank/facts", { bank: bank.id }, { query: t("url.query_placeholder") }),
    }),
    t("url.bank.link_observations", {
      url: buildUrl(":bank/observations", { bank: bank.id }, { query: t("url.query_placeholder") }),
    }),
  );
  if (!request.runtime.readOnly) {
    lines.push(
      t("url.bank.link_operations", { path: subResource(":bank/operations") }),
      t("url.bank.link_stats", { path: subResource(":bank/stats") }),
    );
  }
  lines.push("", t("url.bank.deep_heading"), "", t("url.bank.deep_line_1"), t("url.bank.deep_line_2"));
  return viewResource(request, lines.join("\n"));
}

/** 查询词只做去空白；搜索词是数据，不改写内容。两条拼写 `q` / `query` 等价。 */
function queryText(request: ViewRequest): string | undefined {
  const raw = [request.query.query, request.query.q].find(
    (value) => value !== undefined && value.trim().length > 0,
  );
  return raw?.trim();
}

/** 分页参数：非法/越界值夹到合法区间，缺省用 fallback。 */
function pageNumber(raw: string | undefined, fallback: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

async function documentLeaf(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const documentId = request.params.doc ?? "";
  const fetched = await leafFetch(request, () =>
    request.runtime.client.getDocument(bank.bankId, documentId, { signal: request.context?.signal }),
  );
  if (isResource(fetched)) return fetched;
  const document = fetched;
  if (document === null) {
    return notFound(
      request,
      t("url.document.not_found", { doc: documentId, bank: bank.id }),
      t("url.document.not_found_hint", {
        url: buildUrl(":bank/recall", { bank: bank.id }, { query: t("url.query_placeholder") }),
      }),
    );
  }
  // pathMapping 已废弃（INV-14）：本地文件锚点不再渲染，文档叶只呈现库内信息。
  return viewResource(request, renderDocument({ bank: bank.id, document, localFile: null }));
}

async function documentIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);

  const limit = pageNumber(request.query.limit, 50, 200) || 50;
  const offset = pageNumber(request.query.offset, 0, 1_000_000);
  const q = queryText(request);

  const fetched = await leafFetch(request, () =>
    request.runtime.client.listDocuments(bank.bankId, { q, limit, offset, signal: request.context?.signal }),
  );
  if (isResource(fetched)) return fetched;
  const page = fetched;

  return viewResource(
    request,
    renderDocumentList({
      bank: bank.id,
      items: page.items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      q,
    }),
  );
}

async function chunkIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const documentId = request.params.doc ?? "";
  const limit = pageNumber(request.query.limit, 100, 500) || 100;
  const offset = pageNumber(request.query.offset, 0, 1_000_000);
  const fetched = await leafFetch(request, () =>
    request.runtime.client.listDocumentChunks(bank.bankId, documentId, {
      limit,
      offset,
      signal: request.context?.signal,
    }),
  );
  if (isResource(fetched)) return fetched;
  const page = fetched;
  return viewResource(
    request,
    renderChunkList({
      bank: bank.id,
      documentId,
      chunks: page.items,
      total: page.total,
      offset: page.offset,
      limit: page.limit,
    }),
  );
}

/**
 * 分块叶按服务端 `chunk_index` 寻址：列表端点本身不带按 index 取的入口，
 * 所以按页扫描直到找到真实序号（或走完总数）。序号是索引语义，不是列表偏移，
 * 稀疏索引不会被跳页读丢。
 */
async function chunkByIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const documentId = request.params.doc ?? "";
  const index = Number(request.params.n);
  if (!Number.isInteger(index)) {
    return notFound(request, t("url.chunk.index_not_integer"), t("url.chunk.index_hint"));
  }
  const pageSize = 200;
  let offset = 0;
  for (let pages = 0; pages < 25; pages += 1) {
    const fetched = await leafFetch(request, () =>
      request.runtime.client.listDocumentChunks(bank.bankId, documentId, {
        limit: pageSize,
        offset,
        signal: request.context?.signal,
      }),
    );
    if (isResource(fetched)) return fetched;
    const page = fetched;
    const chunk = page.items.find((item) => item.chunk_index === index);
    if (chunk !== undefined) return viewResource(request, renderChunk({ bank: bank.id, chunk }));
    if (page.items.length === 0 || offset + page.items.length >= page.total) break;
    offset += page.items.length;
  }
  return notFound(
    request,
    t("url.chunk.not_found", { doc: documentId, index }),
    t("url.chunk.not_found_hint", {
      url: buildUrl(":bank/documents/:doc/chunks", { bank: bank.id, doc: documentId }, { limit: 100, offset: 0 }),
    }),
  );
}

async function chunkLeaf(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const fetched = await leafFetch(request, () =>
    request.runtime.client.getChunk(request.params.id ?? "", { signal: request.context?.signal }),
  );
  if (isResource(fetched)) return fetched;
  const chunk = fetched;
  // getChunk 是全局端点：必须验证返回的 bank 与当前门牌一致，否则按不存在处理。
  if (chunk.bank_id !== bank.bankId) {
    return notFound(
      request,
      t("url.chunk.other_bank", {
        chunk: chunk.chunk_id,
        actual: chunk.bank_id,
        expected: bank.bankId,
      }),
      t("url.chunk.other_bank_hint"),
    );
  }
  return viewResource(request, renderChunk({ bank: bank.id, chunk }));
}

async function factsIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  return recallListing(request, bank, queryText(request), undefined, t("url.recall.note_facts"));
}

async function recallIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  return recallListing(request, bank, queryText(request), undefined, t("url.recall.note_index"));
}

async function observationsIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  return recallListing(
    request,
    bank,
    queryText(request),
    ["observation"],
    t("url.recall.note_observations"),
  );
}

/**
 * 召回只返回服务端的 top-N，没有独立分页游标；`limit`/`offset` 在返回集合内切页，
 * 并在页面上如实说明“本次显示几条”，不假装能翻到未返回的命中。
 */
async function recallListing(
  request: ViewRequest,
  bank: BankConfig,
  query: string | undefined,
  types: Array<"world" | "experience" | "observation"> | undefined,
  note: string,
): Promise<InternalResource> {
  if (query === undefined) {
    return resource(
      request.url,
      renderResourceError({
        title: t("url.recall.need_query_title"),
        path: request.path,
        detail: t("url.recall.need_query_detail"),
        nextSteps: [
          t("url.recall.need_query_step_1", { path: request.path }),
          t("url.recall.need_query_step_2", {
            url: buildUrl(":bank/documents", { bank: bank.id }, { query: t("url.query_placeholder") }),
          }),
          t("url.recall.need_query_step_3"),
        ],
      }),
      "text/markdown",
      false,
    );
  }

  const limit = pageNumber(request.query.limit, 20, 50) || 20;
  const offset = pageNumber(request.query.offset, 0, 1_000_000);
  const fetched = await leafFetch(request, () =>
    request.runtime.client.recall(bank.bankId, query, {
      types,
      maxTokens: bank.recall.maxTokens,
      // 与 auto-recall 用同一个全局解析值，避免门牌召回与服务端实际行为再分叉。
      preferObservations: request.runtime.config.recallPreferObservations,
      tags: bank.recall.tags.length === 0 ? undefined : [...bank.recall.tags],
      tagsMatch: bank.recall.tagsMatch,
      signal: request.context?.signal,
    }),
  );
  if (isResource(fetched)) return fetched;
  const response = fetched;

  const items: RecallEntryView[] = response.results.slice(offset, offset + limit).map((result) => ({
    id: result.id,
    text: result.text,
    type: result.type ?? null,
    date: result.occurred_start ?? result.mentioned_at ?? null,
    chunkId: result.chunk_id ?? null,
    documentId: result.document_id ?? null,
    attachments: (result.attachments ?? []).map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename ?? null,
      mediaType: attachment.media_type,
    })),
  }));

  const pageUrl = (nextOffset: number): string => {
    const search = new URLSearchParams();
    search.set("query", query);
    search.set("limit", String(limit));
    if (nextOffset > 0) search.set("offset", String(nextOffset));
    return `${request.path}?${search.toString()}`;
  };
  const total = response.results.length;

  return viewResource(
    request,
    renderRecallList({
      bank: bank.id,
      query,
      note,
      items,
      total,
      offset,
      limit,
      selfUrl: request.url.href,
      prevUrl: offset > 0 ? pageUrl(Math.max(0, offset - limit)) : null,
      nextUrl: offset + limit < total ? pageUrl(offset + limit) : null,
      scope: types === undefined ? null : types.join(", "),
    }),
  );
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function factLeaf(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const memoryId = request.params.id ?? "";

  // 非 UUID 参数（如 facts/attention）自动降级为语义检索；matchPath 已解码，不再二次解码。
  if (memoryId.length > 0 && !UUID_PATTERN.test(memoryId)) {
    return recallListing(
      request,
      bank,
      memoryId,
      undefined,
      t("url.fact.not_uuid_note", { query: memoryId }),
    );
  }

  const fetched = await leafFetch(request, () =>
    request.runtime.client.getMemory(bank.bankId, memoryId, { signal: request.context?.signal }),
  );
  if (isResource(fetched)) return fetched;
  const memory = fetched;
  if (memory === null) {
    return notFound(
      request,
      t("url.fact.not_found", { id: memoryId, bank: bank.id }),
      t("url.fact.not_found_hint", {
        url: buildUrl(":bank/recall", { bank: bank.id }, { query: t("url.query_placeholder") }),
      }),
    );
  }
  return viewResource(request, renderMemory({ bank: bank.id, memory }));
}

async function knowledgeTreeView(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const tree = await request.runtime.client.getKnowledgeBaseTree(bank.bankId, {
    signal: request.context?.signal,
  });
  const rows: string[] = [];
  let pages = 0;
  let folders = 0;

  const walk = (nodes: typeof tree.roots, depth: number): void => {
    for (const node of nodes) {
      const indent = "  ".repeat(depth);
      const isPage = node.kind === "page";
      if (isPage) pages += 1;
      else folders += 1;
      const path = isPage
        ? buildPath(":bank/knowledge-base/pages/:id", { bank: bank.id, id: node.id })
        : buildPath(":bank/knowledge-base", { bank: bank.id });
      const stale = node.is_stale === true ? t("url.kb.stale") : "";
      const description =
        node.description === null || node.description === undefined
          ? ""
          : t("url.kb.row_description", { text: preview(node.description, 100) });
      rows.push(
        t(isPage ? "url.kb.row_page" : "url.kb.row_dir", {
          indent,
          id: node.id,
          name: node.name,
          stale,
          description,
        }),
      );
      if (isPage) rows.push(t("url.kb.row_receipt", { indent, path }));
      if (node.children !== undefined) walk(node.children, depth + 1);
    }
  };
  walk(tree.roots, 0);

  return viewResource(
    request,
    [
      t("url.kb.title", { bank: bank.id }),
      "",
      t("url.kb.counts", { pages, folders }),
      "",
      ...(rows.length === 0 ? [t("url.kb.empty")] : rows),
      "",
      t("url.kb.recall_link", {
        url: buildUrl(":bank/recall", { bank: bank.id }, { query: t("url.query_placeholder") }),
      }),
    ].join("\n"),
  );
}

async function knowledgePageView(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const fetched = await leafFetch(request, () =>
    request.runtime.client.getKnowledgePage(bank.bankId, request.params.id ?? "", {
      signal: request.context?.signal,
    }),
  );
  if (isResource(fetched)) return fetched;
  const page = fetched;
  // 正文为空才值得再花一次读去证明「构建还在跑」；有正文就不问。
  const body = page.body ?? "";
  const pendingOperationId = body.trim().length > 0 ? null : await pendingBuildForPage(request, bank, page.id);
  return viewResource(request, renderKnowledgePage({ page, pendingOperationId }));
}

async function mentalModelIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const limit = pageNumber(request.query.limit, 100, 200) || 100;
  const offset = pageNumber(request.query.offset, 0, 1_000_000);
  const list = await request.runtime.client.listMentalModels(bank.bankId, {
    limit,
    offset,
    signal: request.context?.signal,
  });

  const pending = await pendingBuildOperations(request, bank);
  const showKnowledgePages = request.query["knowledge-pages"] === "1";
  const normalModels: typeof list.items = [];
  const pageBackingModels: typeof list.items = [];

  for (const model of list.items) {
    if (model.is_knowledge_page === true) {
      pageBackingModels.push(model);
    } else {
      normalModels.push(model);
    }
  }

  const lines = [
    t("url.mm.title", { bank: bank.id }),
    "",
    t("url.mm.counts", { normal: normalModels.length, total: list.total }),
  ];

  if (pageBackingModels.length > 0) {
    if (!showKnowledgePages) {
      lines.push(t("url.mm.collapsed", { count: pageBackingModels.length }));
    }
  }
  lines.push("");

  if (normalModels.length === 0) {
    lines.push(t("url.mm.empty"));
  } else {
    for (const model of normalModels) {
      renderModelEntry(lines, bank.id, model, pending.get(model.id) ?? null);
    }
  }

  if (showKnowledgePages && pageBackingModels.length > 0) {
    lines.push("", t("url.mm.page_models_heading"), "");
    for (const model of pageBackingModels) {
      renderModelEntry(lines, bank.id, model, pending.get(model.id) ?? null);
    }
  }

  lines.push("", t("url.mm.paging_heading"));
  if (offset > 0) {
    lines.push(
      t("url.mm.prev", {
        url: buildUrl(
          ":bank/mental-models",
          { bank: bank.id },
          {
            limit,
            offset: Math.max(0, offset - limit),
            "knowledge-pages": showKnowledgePages ? 1 : undefined,
          },
        ),
      }),
    );
  }
  if (offset + limit < list.total) {
    lines.push(
      t("url.mm.next", {
        url: buildUrl(
          ":bank/mental-models",
          { bank: bank.id },
          {
            limit,
            offset: offset + limit,
            "knowledge-pages": showKnowledgePages ? 1 : undefined,
          },
        ),
      }),
    );
  }
  lines.push(
    "",
    t("url.mm.link_knowledge_base", { path: buildPath(":bank/knowledge-base", { bank: bank.id }) }),
    t("url.mm.link_recall", {
      url: buildUrl(":bank/recall", { bank: bank.id }, { query: t("url.query_placeholder") }),
    }),
  );
  return viewResource(request, lines.join("\n"));
}

function renderModelEntry(
  lines: string[],
  bankId: string,
  model: MentalModelResponse,
  pendingOperationId: string | null,
): void {
  const path = buildPath(":bank/mental-models/:id", { bank: bankId, id: model.id });
  const stale = model.is_stale === true ? t("url.mm.entry_stale") : "";
  const state = describeMentalModelState(model, pendingOperationId, true);
  lines.push(
    `- \`${model.id}\` ${model.name}${stale}`,
    t("url.mm.entry_receipt", { path }),
    t("url.mm.entry_state", { state }),
  );
  if (model.source_query !== null && model.source_query !== undefined) {
    lines.push(t("url.mm.entry_source_query", { query: preview(model.source_query, 160) }));
  }
  if (model.tags !== undefined && model.tags.length > 0) {
    lines.push(t("url.mm.entry_tags", { tags: model.tags.join(t("url.list_separator")) }));
  }
}

async function mentalModelLeaf(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const fetched = await leafFetch(request, () =>
    request.runtime.client.getMentalModel(bank.bankId, request.params.id ?? "", {
      signal: request.context?.signal,
    }),
  );
  if (isResource(fetched)) return fetched;
  const model = fetched;
  const content = model.content ?? "";
  const pendingOperationId =
    content.trim().length > 0 ? null : ((await pendingBuildOperations(request, bank)).get(model.id) ?? null);
  return viewResource(request, renderMentalModel({ model, pendingOperationId }));
}

async function operationIndex(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const limit = pageNumber(request.query.limit, 50, 200) || 50;
  const offset = pageNumber(request.query.offset, 0, 1_000_000);
  const list = await request.runtime.client.listOperations(bank.bankId, {
    limit,
    offset,
    signal: request.context?.signal,
  });
  const lines = [
    t("url.op.title", { bank: bank.id }),
    "",
    t("url.op.counts", {
      shown: list.operations.length,
      total: list.total,
      offset: list.offset,
      limit: list.limit,
    }),
    "",
  ];
  if (list.operations.length === 0) lines.push(t("url.op.empty"));
  for (const entry of list.operations) {
    const path = buildPath(":bank/operations/:id", { bank: bank.id, id: entry.id });
    const error =
      entry.error_message === null
        ? ""
        : t("url.op.entry_error", { message: preview(entry.error_message, 160) });
    lines.push(
      t("url.op.entry", {
        id: entry.id,
        type: entry.operation_type,
        status: entry.status,
        count: entry.items_count,
        createdAt: entry.created_at,
        error,
      }),
      t("url.op.entry_receipt", { path }),
    );
  }
  if (offset > 0 || offset + limit < list.total) {
    lines.push("", t("url.op.paging_heading"));
    if (offset > 0) {
      lines.push(
        t("url.op.prev", {
          url: buildUrl(":bank/operations", { bank: bank.id }, { limit, offset: Math.max(0, offset - limit) }),
        }),
      );
    }
    if (offset + limit < list.total) {
      lines.push(
        t("url.op.next", {
          url: buildUrl(":bank/operations", { bank: bank.id }, { limit, offset: offset + limit }),
        }),
      );
    }
  }
  return viewResource(request, lines.join("\n"));
}

async function operationLeaf(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const fetched = await leafFetch(request, () =>
    request.runtime.client.getOperation(bank.bankId, request.params.id ?? "", {
      signal: request.context?.signal,
    }),
  );
  if (isResource(fetched)) return fetched;
  const operation = fetched;
  return viewResource(request, renderOperation({ bank: bank.id, operation }));
}

/**
 * 附件叶（T2-12 友好引导）：明确区分"图像未入库"与"图像已存在但无回答"。
 */
async function attachmentLeaf(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);
  const id = request.params.id ?? "";
  const cwd = request.context?.cwd ?? request.runtime.cwd;
  const cached = await resolveAttachmentCacheFile(request.runtime, bank, id, cwd, request.context?.signal);

  if (cached !== null) {
    return {
      url: request.url.href,
      content: [
        t("url.attachment.title", { id }),
        "",
        t("url.attachment.bank", { bank: bank.id }),
        t("url.attachment.receipt", { path: request.path }),
        t("url.attachment.cache_path", { path: cached.filePath }),
        t("url.attachment.media_type", { type: cached.mediaType }),
        t("url.attachment.cached_note"),
        "",
      ].join("\n"),
      contentType: "text/markdown",
      sourcePath: cached.filePath,
      // 附件字节不可变；缺口/错误页在下面按可变引导返回。
      immutable: true,
    };
  }

  return resource(
    request.url,
    [
      t("url.attachment.title", { id }),
      "",
      t("url.attachment.bank", { bank: bank.id }),
      t("url.attachment.receipt", { path: request.path }),
      t("url.attachment.endpoint"),
      "",
      t("url.attachment.troubleshooting_heading"),
      "",
      t("url.attachment.troubleshooting_1"),
      t("url.attachment.troubleshooting_2"),
      t("url.attachment.troubleshooting_3"),
    ].join("\n"),
    "text/markdown",
    false,
  );
}

/**
 * 附件索引挂件：当 Agent 读取 `hindsight://<bank>/attachments/` 时，
 * 聚合库内文档的附件清单，输出可直接点选查看的附件门牌列表，而不是输出限制性引导。
 */
async function attachmentsIndexView(request: ViewRequest): Promise<InternalResource> {
  const bank = bankOf(request);
  if (bank === undefined) return unknownBank(request);

  const docLimit = 50;
  const attachmentLimit = ENUMERATE_LIMIT;
  const fetchedDocs = await leafFetch(request, () =>
    request.runtime.client.listDocuments(bank.bankId, {
      limit: docLimit,
      signal: request.context?.signal,
    }),
  );
  if (isResource(fetchedDocs)) return fetchedDocs;

  const lines: string[] = [
    t("url.attachments.title", { bank: bank.id }),
    "",
    t("url.attachments.bank", { bank: bank.id }),
    t("url.attachments.path", { path: request.path }),
    "",
  ];

  interface FoundAttachment {
    readonly id: string;
    readonly filename?: string | null;
    readonly mediaType: string;
    readonly byteSize: number;
    readonly documentId: string;
  }

  const attachments: FoundAttachment[] = [];

  // 遍历文档收集附件信息；总数封顶，避免大库把 context 撑爆。
  let truncated = false;
  for (const docSummary of fetchedDocs.items) {
    if (attachments.length >= attachmentLimit) {
      truncated = true;
      break;
    }
    try {
      const docDetail = await request.runtime.client.getDocument(bank.bankId, docSummary.id, {
        signal: request.context?.signal,
      });
      if (docDetail && Array.isArray(docDetail.attachments)) {
        for (const att of docDetail.attachments) {
          if (attachments.length >= attachmentLimit) {
            truncated = true;
            break;
          }
          attachments.push({
            id: att.id,
            filename: att.filename,
            mediaType: att.media_type || "application/octet-stream",
            byteSize: att.byte_size || 0,
            documentId: docSummary.id,
          });
        }
      }
    } catch {
      // 单个文档读取失败不阻塞整体列表
    }
  }

  if (attachments.length === 0) {
    lines.push(t("url.attachments.empty"));
  } else {
    lines.push(t("url.attachments.found", { count: attachments.length, docs: fetchedDocs.items.length }), "");
    for (const att of attachments) {
      const extension = attachmentExtension(att.mediaType);
      const leafPath = buildPath(":bank/attachments/:id", { bank: bank.id, id: `${att.id}${extension}` });
      const docPath = buildPath(":bank/documents/:doc", { bank: bank.id, doc: att.documentId });
      const nameLabel = att.filename ? ` (${att.filename})` : "";
      const kbSize = (att.byteSize / 1024).toFixed(1);
      lines.push(
        `- \`${leafPath}\`${nameLabel}`,
        t("url.attachments.open", { id: att.id, url: leafPath }),
        t("url.attachments.document", { doc: att.documentId, url: docPath }),
        t("url.attachments.properties", { mediaType: att.mediaType, size: kbSize }),
      );
    }
    if (truncated) {
      lines.push("", t("url.attachments.truncated", { limit: attachmentLimit }));
    }
  }

  lines.push(
    "",
    t("url.attachments.deep_heading"),
    "",
    t("url.attachments.deep_line_1"),
    t("url.attachments.deep_line_2", {
      url: buildUrl(":bank/documents", { bank: bank.id }, { query: t("url.query_placeholder") }),
    }),
  );

  return viewResource(request, lines.join("\n"));
}

async function queueView(request: ViewRequest): Promise<InternalResource> {
  const snapshot = await request.runtime.queue.inspect();
  return viewResource(request, renderQueue(snapshot));
}

async function queueEntryView(request: ViewRequest): Promise<InternalResource> {
  const id = request.params.id ?? request.query.id ?? "";
  const snapshot = await request.runtime.queue.inspect();
  const entry = [...snapshot.pending, ...snapshot.failed].find((candidate) => candidate.id === id);
  if (entry === undefined) {
    return notFound(
      request,
      t("url.queue.entry_not_found", { id }),
      t("url.queue.entry_hint", { path: buildPath("queue", {}) }),
    );
  }
  return viewResource(request, renderQueueEntry(entry));
}

async function journalView(request: ViewRequest): Promise<InternalResource> {
  const records = [...request.runtime.operations()].reverse();
  const lines = [
    t("url.journal.title"),
    "",
    t("url.journal.retention", { count: records.length }),
    "",
  ];
  if (records.length === 0) lines.push(t("url.journal.empty"));
  for (const record of records) {
    const path = buildPath("plugin/operations/:seq", { seq: String(record.seq) });
    const detail =
      record.hint === null
        ? record.actions.join(" → ")
        : t("url.journal.hint", { hint: record.hint });
    lines.push(
      t("url.journal.entry", {
        seq: record.seq,
        at: record.at,
        status: record.status,
        detail: detail || t("url.journal.no_actions"),
      }),
      t("url.journal.entry_receipt", { path }),
    );
  }
  return viewResource(request, lines.join("\n"));
}

async function journalEntryView(request: ViewRequest): Promise<InternalResource> {
  const seq = Number(request.params.seq);
  const record = Number.isInteger(seq) ? request.runtime.operation(seq) : undefined;
  if (record === undefined) {
    return notFound(
      request,
      t("url.journal.missing", { seq: request.params.seq ?? "" }),
      t("url.journal.missing_hint", { path: buildPath("plugin/operations", {}) }),
    );
  }
  return viewResource(
    request,
    [
      t("url.journal.detail_title", { seq: record.seq }),
      "",
      t("url.journal.at", { at: record.at }),
      t("url.journal.status", { status: record.status }),
      t("url.journal.role", { role: record.role ?? t("url.journal.unknown") }),
      t("url.journal.actions", {
        actions: record.actions.length === 0 ? t("url.journal.none") : record.actions.join(" → "),
      }),
      t("url.journal.hint_scenario", { hint: record.hint ?? t("url.journal.none") }),
      t("url.journal.path", { path: request.path }),
    ].join("\n"),
  );
}

/** 配置里由资源树单独渲染、不作为全局键倾倒的字段。 */
const NON_CONFIG_KEYS: Readonly<Record<string, true>> = {
  banks: true,
  pathMapping: true,
  warnings: true,
  recallTriggers: true,
  schema: true,
  $schema: true,
};

type ConfigGroup = "active" | "advanced" | "legacy";

/** `core` 与 `recall` 合并成同一段；`bank` 由资源树单独渲染。 */
const CONFIG_GROUP_BY_SECTION: Readonly<Record<ConfigSection, ConfigGroup | null>> = {
  core: "active",
  recall: "active",
  advanced: "advanced",
  legacy: "legacy",
  bank: null,
};

/** 旧版内联/judge/cadence 通道是否真的被打开：默认 direct/subagent 下它们只是静默兼容键。 */
function legacyLanesActive(config: HindsightConfig): boolean {
  return (
    config.routingMode !== "direct" ||
    config.recallMode === "programmatic" ||
    config.recallMode === "judge" ||
    config.passiveTriggers.includes("context") ||
    config.passiveTriggers.includes("turn-end")
  );
}

function renderConfigEntries(lines: string[], entries: ReadonlyArray<[string, unknown]>): void {
  for (const [key, value] of entries) {
    lines.push(`- \`${key}\` = \`${JSON.stringify(value) ?? "null"}\``);
  }
}

/** 配置视图：密钥只显示环境变量名与打码后的存在性（契约 §二.3）。 */
async function configView(request: ViewRequest): Promise<InternalResource> {
  const { runtime } = request;
  const config = runtime.config;
  const secret = maskSecret(readApiKey(config));
  const loaded = runtime.loaded.map((path) => `\`${path}\``).join(" → ");
  const lines = [
    t("url.config.title"),
    "",
    loaded.length > 0 ? t("url.config.active_file", { files: loaded }) : t("url.config.no_file"),
    t("url.config.candidates", { global: runtime.paths.global, project: runtime.paths.project }),
    runtime.status.healthy
      ? t("url.config.probe_healthy", {
          version: runtime.status.version ?? t("url.root.version_unknown"),
        })
      : t("url.config.probe_degraded", {
          error: runtime.status.error ?? t("url.root.not_probed"),
        }),
    t("url.config.secret", { env: config.apiKeyEnvVar, masked: secret }),
    "",
    t("url.config.banks_heading"),
    "",
  ];
  for (const bank of config.banks) {
    const recallTags = bank.recall.tags.join(t("url.list_separator"));
    const retainTags = bank.retain.constantTags.join(t("url.list_separator"));
    lines.push(
      t("url.config.bank_line", { id: bank.id, bankId: bank.bankId, access: bank.access }),
      t("url.config.bank_description", {
        description: bank.description ?? t("url.config.bank_description_missing"),
      }),
      t("url.config.bank_recall", {
        enabled: bank.recall.enabled ? t("url.config.on") : t("url.config.off"),
        maxTokens: bank.recall.maxTokens,
        coldStart: bank.recall.coldStart,
        tagsMatch: bank.recall.tagsMatch,
        tags: recallTags,
      }),
      t(bank.retain.autoTarget === false ? "url.config.bank_retain_excluded" : "url.config.bank_retain", {
        mode: bank.retain.mode,
        scopes: JSON.stringify(bank.retain.scopes),
        tags: retainTags,
      }),
    );
  }

  const grouped: Record<ConfigGroup, Array<[string, unknown]>> = { active: [], advanced: [], legacy: [] };
  for (const [key, value] of Object.entries(config)) {
    if (NON_CONFIG_KEYS[key] === true) continue;
    const spec = CONFIG_KEYS[key];
    if (spec === undefined) continue;
    const group = CONFIG_GROUP_BY_SECTION[spec.section];
    if (group === null) continue;
    grouped[group].push([key, value]);
  }

  const activeSections: ReadonlyArray<[string, Array<[string, unknown]>]> = [
    [t("url.config.section_active"), grouped.active],
    [t("url.config.section_advanced"), grouped.advanced],
  ];
  for (const [title, entries] of activeSections) {
    if (entries.length === 0) continue;
    lines.push("", title, "");
    renderConfigEntries(lines, entries);
  }
  const legacyEntries = grouped.legacy;
  if (legacyEntries.length > 0) {
    lines.push("", t("url.config.section_legacy"), "");
    if (legacyLanesActive(config)) {
      renderConfigEntries(lines, legacyEntries);
    } else {
      lines.push(
        t("url.config.legacy_collapsed", {
          routing: config.routingMode,
          recall: config.recallMode,
          triggers: JSON.stringify(config.passiveTriggers),
          count: legacyEntries.length,
        }),
      );
    }
  }
  if (config.warnings !== undefined && config.warnings.length > 0) {
    lines.push("", t("url.config.section_warnings"), "");
    for (const warning of config.warnings) {
      lines.push(t("url.config.warning_line", { key: warning.key, message: warning.message }));
    }
  }
  return viewResource(request, lines.join("\n"));
}

async function statusView(request: ViewRequest): Promise<InternalResource> {
  const { runtime } = request;
  const snapshot = await runtime.queue.inspect();
  const payload = {
    healthy: runtime.status.healthy,
    version: runtime.status.version ?? null,
    error: runtime.status.error ?? null,
    baseUrl: runtime.config.baseUrl,
    enabled: runtime.config.enabled,
    loaded: runtime.loaded,
    banks: runtime.config.banks.map((bank) => ({ id: bank.id, bankId: bank.bankId, access: bank.access })),
    queue: {
      pending: snapshot.pending.length,
      failed: snapshot.failed.length,
      corrupt: snapshot.corrupt.length,
    },
  };
  return viewResource(request, JSON.stringify(payload, null, 2), "application/json");
}

// ─────────────────────────────────────────────────────────────
// enumerate 的展开表
// ─────────────────────────────────────────────────────────────

/** 展开上限：grep/find 会把每条都读一遍，目录再大也按这个数截断。 */
const ENUMERATE_LIMIT = 60;

type Expansion = (request: ViewRequest, limit: number) => Promise<EnumerationLeaf[]>;

const LEAF_EXPANSIONS: Readonly<Record<string, Expansion>> = {
  "": expandAllBanks,
  ":bank": expandSingleBank,
  ":bank/documents": expandDocuments,
  ":bank/documents/:doc/chunks": expandChunks,
  ":bank/facts": expandRecallFacts,
  ":bank/recall": expandRecallFacts,
  ":bank/observations": expandRecallFacts,
  ":bank/knowledge-base": expandKnowledgePages,
  ":bank/mental-models": expandMentalModels,
  ":bank/operations": expandOperations,
  queue: expandQueue,
  "plugin/operations": expandJournal,
};

/**
 * 根目录的展开：bank 按配置顺序有界迭代，2 个 bank 并发，共享 60 条上限，
 * 预算用尽立即停止，绝不先把所有 bank 拉一遍再 `.slice()`。
 */
async function expandAllBanks(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const banks = request.runtime.config.banks;
  const leaves: EnumerationLeaf[] = [];
  const perBank = Math.max(1, Math.min(12, Math.ceil(limit / Math.max(1, Math.min(banks.length, 5)))));
  let index = 0;
  while (index < banks.length && leaves.length < limit) {
    const batch = banks.slice(index, index + 2);
    const remaining = limit - leaves.length;
    const quota = Math.max(1, Math.min(perBank, Math.floor(remaining / batch.length)));
    const lists = await Promise.all(
      batch.map((bank) => expandSingleBank({ ...request, params: { bank: bank.id } }, quota)),
    );
    for (const list of lists) {
      for (const leaf of list) {
        if (leaves.length >= limit) break;
        leaves.push(leaf);
      }
    }
    index += 2;
  }
  return leaves;
}

/** 单个 bank 的展开：文档/KB/模型/任务各占一小份预算，合计不超 per-bank 配额。 */
async function expandSingleBank(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  const per = Math.max(1, Math.floor(limit / 4));
  const lists = await Promise.all([
    expandDocuments(request, per),
    expandKnowledgePages(request, Math.max(1, limit - per * 2)),
    expandMentalModels(request, per),
    expandOperations(request, per),
  ]);
  return lists.flat().slice(0, limit);
}

async function expandDocuments(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  try {
    const requested = pageNumber(request.query.limit, limit, 200) || limit;
    const effective = Math.min(requested, limit);
    const page = await request.runtime.client.listDocuments(bank.bankId, {
      q: queryText(request),
      limit: effective,
      offset: pageNumber(request.query.offset, 0, 1_000_000),
      signal: request.context?.signal,
    });
    return page.items
      .slice(0, effective)
      .map((item) => ({ url: buildPath(":bank/documents/:doc", { bank: bank.id, doc: item.id }) }));
  } catch {
    return [];
  }
}

/** 查询作用域的召回目录：无查询只给引导，不展开成全量事实。 */
async function expandRecallFacts(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  const query = queryText(request);
  if (query === undefined) return [];
  try {
    const response = await request.runtime.client.recall(bank.bankId, query, {
      types: request.path.endsWith("/observations") ? ["observation"] : undefined,
      maxTokens: bank.recall.maxTokens,
      preferObservations: request.runtime.config.recallPreferObservations,
      tags: bank.recall.tags.length === 0 ? undefined : [...bank.recall.tags],
      tagsMatch: bank.recall.tagsMatch,
      signal: request.context?.signal,
    });
    return response.results
      .slice(0, limit)
      .map((result) => ({ url: buildPath(":bank/facts/:id", { bank: bank.id, id: result.id }) }));
  } catch {
    return [];
  }
}

/** 分块列表只取一次：枚举条目直接带上渲染好的正文，不按序号回源重列表。 */
async function expandChunks(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  const documentId = request.params.doc ?? "";
  try {
    const page = await request.runtime.client.listDocumentChunks(bank.bankId, documentId, {
      limit,
      signal: request.context?.signal,
    });
    return page.items.slice(0, limit).map((chunk) => ({
      url: buildPath(":bank/documents/:doc/chunks/:n", {
        bank: bank.id,
        doc: documentId,
        n: String(chunk.chunk_index),
      }),
      content: renderChunk({ bank: bank.id, chunk }),
    }));
  } catch {
    return [];
  }
}

async function expandKnowledgePages(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  try {
    const tree = await request.runtime.client.getKnowledgeBaseTree(bank.bankId, {
      signal: request.context?.signal,
    });
    const paths: EnumerationLeaf[] = [];
    const walk = (nodes: typeof tree.roots): void => {
      for (const node of nodes) {
        if (paths.length >= limit) return;
        if (node.kind === "page") {
          paths.push({ url: buildPath(":bank/knowledge-base/pages/:id", { bank: bank.id, id: node.id }) });
        }
        if (node.children !== undefined) walk(node.children);
      }
    };
    walk(tree.roots);
    return paths.slice(0, limit);
  } catch {
    return [];
  }
}

async function expandMentalModels(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  try {
    const list = await request.runtime.client.listMentalModels(bank.bankId, {
      limit,
      signal: request.context?.signal,
    });
    return list.items
      .filter((model) => model.is_knowledge_page !== true)
      .slice(0, limit)
      .map((model) => ({ url: buildPath(":bank/mental-models/:id", { bank: bank.id, id: model.id }) }));
  } catch {
    return [];
  }
}

async function expandOperations(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const bank = bankOf(request);
  if (bank === undefined) return [];
  try {
    const list = await request.runtime.client.listOperations(bank.bankId, {
      limit,
      signal: request.context?.signal,
    });
    return list.operations
      .slice(0, limit)
      .map((entry) => ({ url: buildPath(":bank/operations/:id", { bank: bank.id, id: entry.id }) }));
  } catch {
    return [];
  }
}

async function expandQueue(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  const snapshot = await request.runtime.queue.inspect();
  return [...snapshot.pending, ...snapshot.failed]
    .slice(0, limit)
    .map((entry) => ({ url: buildPath("queue/:id", { id: entry.id }) }));
}

async function expandJournal(request: ViewRequest, limit: number): Promise<EnumerationLeaf[]> {
  return [...request.runtime.operations()]
    .reverse()
    .slice(0, limit)
    .map((record) => ({ url: buildPath("plugin/operations/:seq", { seq: String(record.seq) }) }));
}

// ─────────────────────────────────────────────────────────────
// 文本工具
// ─────────────────────────────────────────────────────────────

function preview(text: string, limit: number): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  return flattened.length > limit ? `${flattened.slice(0, limit)}…` : flattened;
}
