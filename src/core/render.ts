/**
 * 虚拟资源的 Markdown 渲染。
 *
 * 一个渲染函数对应 `PATH_ROUTES` 里的一条路由：叶给正文与门牌，目录给列表。
 * 路径一律经 `buildPath` 生成，不在渲染里手拼 `hindsight://`；附件占位符
 * `⟦hs-att:<id>⟧` 在这里展开成可读的图片引用。
 */

import type {
  DocumentResponse,
  KnowledgePageResponse,
  MentalModelResponse,
} from "@vectorize-io/hindsight-client";
import { t } from "./i18n.ts";
import { buildPath, buildUrl, type LocalFileResolution } from "./paths.ts";
import type { QueuedRetry, QueueSnapshot } from "./queue.ts";
import type { ChunkView, MemoryDetail, OperationStatus } from "./types.ts";

const ATTACHMENT_PLACEHOLDER = /⟦hs-att:([^⟧]+)⟧/g;

/** retain 时由插件写回正文的附件引用：alt 是原始图注，链接目标是附件门牌。 */
const AUTHORED_ATTACHMENT_REFERENCE = /!\[[^\]]*\]\(\s*hindsight:\/\/[^/\s)]+\/attachments\/([^/\s)]+?)(?:\.[A-Za-z0-9]+)?\s*\)/g;

/** 常见媒体类型 → 附件门牌后缀；未知类型按二进制文件处理。 */
const ATTACHMENT_EXTENSIONS: ReadonlyArray<readonly [string, string]> = [
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
  ["image/svg+xml", ".svg"],
  ["image/avif", ".avif"],
  ["image/heic", ".heic"],
  ["application/pdf", ".pdf"],
  ["audio/mpeg", ".mp3"],
  ["audio/wav", ".wav"],
  ["video/mp4", ".mp4"],
];

export function attachmentExtension(mediaType: string | null | undefined): string {
  // 响应头可能带 `; charset=...`，后缀只看主类型。
  const normalized = (mediaType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
  for (const [type, extension] of ATTACHMENT_EXTENSIONS) {
    if (normalized === type) return extension;
  }
  if (normalized.startsWith("image/")) {
    return `.${normalized.slice("image/".length).replace(/[^a-z0-9]/g, "") || "png"}`;
  }
  return ".bin";
}

/**
 * 文档正文里的附件占位符 → 图片引用。占位符原位保留语义，不重排文本。
 *
 * 已经有图注引用的附件不再重复出图：占位符是服务端给的机器句柄，图注引用才是
 * 作者写的那句话，两者指向同一张图时只留图注那条。
 */
export function renderAttachments(text: string, bank: string): string {
  const authored = new Set<string>();
  for (const match of text.matchAll(AUTHORED_ATTACHMENT_REFERENCE)) {
    const attachmentId = match[1];
    if (attachmentId !== undefined) authored.add(attachmentId);
  }
  let dropped = false;
  const rendered = text.replace(ATTACHMENT_PLACEHOLDER, (_match, attachmentId: string) => {
    if (authored.has(attachmentId)) {
      dropped = true;
      return "";
    }
    // 图片门牌固定为 `<id>.png`，附件端点按 id 段取原始字节。
    return `![${attachmentId}](${buildPath(":bank/attachments/:id", { bank, id: `${attachmentId}.png` })})`;
  });
  return dropped ? rendered.replace(/\n{3,}/g, "\n\n") : rendered;
}

// ─────────────────────────────────────────────────────────────
// 召回：卡片/表格 + 证据链 + 翻页
// ─────────────────────────────────────────────────────────────

export interface RecallAttachmentView {
  readonly id: string;
  readonly filename?: string | null;
  readonly mediaType?: string | null;
}

export interface RecallEntryView {
  readonly id: string;
  readonly text: string;
  readonly type?: string | null;
  readonly date?: string | null;
  readonly documentId?: string | null;
  readonly chunkId?: string | null;
  readonly attachments?: readonly RecallAttachmentView[] | null;
}

export interface RecallListRenderInput {
  readonly bank: string;
  readonly query: string;
  readonly note: string;
  readonly items: readonly RecallEntryView[];
  /** 服务端本次返回的结果总数（不是库内全部事实数）。 */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly selfUrl: string;
  readonly nextUrl?: string | null;
  readonly prevUrl?: string | null;
  readonly scope?: string | null;
}

function tableCell(text: string, limit = 120): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  const clipped = flattened.length > limit ? `${flattened.slice(0, limit)}…` : flattened;
  return clipped.replace(/\|/g, "\\|");
}

export function renderRecallList(input: RecallListRenderInput): string {
  const { bank, query, note, items, total, offset, limit, selfUrl } = input;
  const lines = [
    t("render.recall.title", { query }),
    "",
    t("render.bank", { bank }),
    t("render.recall.hits", { total, shown: items.length, offset, limit }),
    t("render.recall.note", { note }),
    t("render.recall.self", { url: selfUrl }),
  ];
  if (input.scope !== null && input.scope !== undefined && input.scope.length > 0) {
    lines.push(t("render.recall.scope", { scope: input.scope }));
  }
  lines.push("");

  if (items.length === 0) {
    lines.push(t("render.recall.empty"), "", t("render.section.continue"));
  } else {
    lines.push(t("render.recall.table_header"), "| --- | --- | --- | --- |");
    for (const item of items) {
      const factPath = buildPath(":bank/facts/:id", { bank, id: item.id });
      const evidence: string[] = [];
      if (item.chunkId !== null && item.chunkId !== undefined && item.chunkId.length > 0) {
        evidence.push(`[\`chunk\`](${buildPath(":bank/chunks/:id", { bank, id: item.chunkId })})`);
      }
      if (item.documentId !== null && item.documentId !== undefined && item.documentId.length > 0) {
        evidence.push(`[\`doc\`](${buildPath(":bank/documents/:doc", { bank, doc: item.documentId })})`);
      }
      for (const attachment of item.attachments ?? []) {
        const extension = attachmentExtension(attachment.mediaType);
        evidence.push(
          `[\`att:${attachment.id}\`](${buildPath(":bank/attachments/:id", { bank, id: `${attachment.id}${extension}` })})`,
        );
      }
      lines.push(
        `| [\`${item.id}\`](${factPath}) ${tableCell(item.text)} | ${item.type ?? t("render.unknown")} | ${item.date ?? "—"} | ${
          evidence.length === 0 ? "—" : evidence.join(" · ")
        } |`,
      );
    }
    lines.push("");
    if (input.prevUrl !== null && input.prevUrl !== undefined) {
      lines.push(t("render.pagination.previous", { url: input.prevUrl }));
    }
    if (input.nextUrl !== null && input.nextUrl !== undefined) {
      lines.push(t("render.pagination.next", { url: input.nextUrl }));
    }
    lines.push(t("render.section.continue"));
  }
  lines.push(
    t("render.recall.next_query", {
      url: buildUrl(":bank/recall", { bank }, { query: t("render.example.query") }),
    }),
    t("render.recall.observations", {
      url: buildUrl(":bank/observations", { bank }, { query: t("render.example.query") }),
    }),
    t("render.recall.documents", {
      url: buildUrl(":bank/documents", { bank }, { query: t("render.example.query") }),
    }),
    t("render.bank_root", { path: buildPath(":bank", { bank }) }),
  );
  lines.push("");
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────
// 错误与缺口：统一的诊断页，永远给出下一步
// ─────────────────────────────────────────────────────────────

export interface ResourceErrorRenderInput {
  readonly title: string;
  readonly path: string;
  /** 已确认的事实，例如 404 响应或标识符格式问题。 */
  readonly detail: string;
  readonly nextSteps?: readonly string[];
}

export function renderResourceError(input: ResourceErrorRenderInput): string {
  const lines = [
    `# ${input.title}`,
    "",
    t("render.error.target", { path: input.path }),
    t("render.error.detail", { detail: input.detail }),
  ];
  if (input.nextSteps !== undefined && input.nextSteps.length > 0) {
    lines.push("", t("render.error.next"), ...input.nextSteps.map((step) => `- ${step}`));
  }
  return lines.join("\n");
}

export interface ResourceGapRenderInput {
  readonly path: string;
  readonly endpoint: string;
  readonly gap: string;
  readonly alternatives?: readonly string[];
}

/** 缺口是“端点没封装”，不是“数据不存在”：端点、原因、替代入口分开写。 */
export function renderResourceGap(input: ResourceGapRenderInput): string {
  return [
    t("render.gap.title", { path: input.path }),
    "",
    t("render.gap.endpoint", { endpoint: input.endpoint }),
    t("render.gap.reason", { gap: input.gap }),
    t("render.gap.alternatives"),
    ...(input.alternatives !== undefined && input.alternatives.length > 0
      ? input.alternatives.map((alternative) => `  - ${alternative}`)
      : [t("render.gap.no_alternatives")]),
    "",
    t("render.gap.nav"),
    "",
    t("render.gap.tree"),
    t("render.gap.recall_template"),
  ].join("\n");
}

// ─────────────────────────────────────────────────────────────
// 文档与分块
// ─────────────────────────────────────────────────────────────

export interface DocumentListEntry {
  readonly id: string;
  readonly text_length?: number | null;
  readonly memory_unit_count?: number | null;
  readonly created_at?: string | null;
  readonly updated_at?: string | null;
  readonly tags?: readonly string[] | null;
}

export interface DocumentListRenderInput {
  readonly bank: string;
  readonly items: readonly DocumentListEntry[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  /** 旧拼写 `q` 与 `query` 等价；生成链接统一用 `query`，原生 read 不会剥掉它。 */
  readonly q?: string;
}

export function renderDocumentList(input: DocumentListRenderInput): string {
  const { bank, items, total, limit, offset, q } = input;
  const lines: string[] = [
    t("render.docs.title", { bank }),
    "",
    t("render.docs.total", { total }),
    t("render.docs.showing", { shown: items.length, offset, limit }),
  ];
  if (q !== undefined && q.length > 0) {
    lines.push(t("render.docs.query", { query: q }));
  }
  lines.push(t("render.docs.note"), "");

  if (items.length === 0) {
    lines.push(t("render.docs.empty"));
  } else {
    for (const item of items) {
      const path = buildPath(":bank/documents/:doc", { bank, doc: item.id });
      const chars = item.text_length ?? 0;
      const units = item.memory_unit_count ?? 0;
      const unitWord = t(units === 1 ? "render.docs.unit_one" : "render.docs.unit_other");
      const created = item.created_at ?? "—";
      const updated = item.updated_at ?? "—";
      const meta = t("render.docs.meta", {
        chars,
        units,
        unit: unitWord,
        created,
        updated,
      });
      const tagsStr = item.tags && item.tags.length > 0 ? ` · tags: [${item.tags.join(", ")}]` : "";
      lines.push(`- \`${item.id}\``, t("render.docs.anchor", { path }), `  - ${meta}${tagsStr}`);
    }
  }

  if (items.length > 0) {
    lines.push(
      "",
      t("render.section.deep_search"),
      "",
      t("render.docs.exact"),
      t("render.docs.query_url", {
        url: buildUrl(":bank/documents", { bank }, { query: t("render.example.query"), limit }),
      }),
      t("render.semantic_recall", {
        url: buildUrl(":bank/recall", { bank }, { query: t("render.example.query") }),
      }),
    );
  }

  if (offset > 0 || offset + limit < total) {
    lines.push("", t("render.section.pagination"));
    if (offset > 0) {
      const prevOffset = Math.max(0, offset - limit);
      const prev = buildUrl(":bank/documents", { bank }, { query: q, limit, offset: prevOffset });
      lines.push(t("render.docs.prev", { url: prev, offset: prevOffset }));
    }
    if (offset + limit < total) {
      const nextOffset = offset + limit;
      const next = buildUrl(":bank/documents", { bank }, { query: q, limit, offset: nextOffset });
      lines.push(t("render.docs.next", { url: next, offset: nextOffset }));
    }
    lines.push(
      t("render.docs.current", {
        url: buildUrl(":bank/documents", { bank }, { query: q, limit, offset }),
      }),
    );
  }

  lines.push("");
  return lines.join("\n");
}

export interface DocumentRenderInput {
  readonly bank: string;
  readonly document: DocumentResponse;
  /** pathMapping 命中时的物理位置；未命中为 null。 */
  readonly localFile?: LocalFileResolution | null;
}

export function renderDocument(input: DocumentRenderInput): string {
  const { bank, document, localFile } = input;
  const lines: string[] = [`# ${document.id}`, ""];

  if (localFile !== undefined && localFile !== null) {
    lines.push(
      t("render.doc.local_anchor", {
        path: localFile.localPath,
        exists: String(localFile.exists),
      }),
      "",
    );
  }

  lines.push(
    t("render.bank", { bank }),
    t("render.path", { path: buildPath(":bank/documents/:doc", { bank, doc: document.id }) }),
    t("render.doc.created", { value: document.created_at }),
    t("render.doc.updated", { value: document.updated_at }),
    t("render.doc.memory_units", { count: document.memory_unit_count }),
  );
  if (document.tags !== undefined && document.tags.length > 0) {
    lines.push(t("render.doc.tags", { tags: document.tags.join(", ") }));
  }
  lines.push(
    t("render.doc.chunks", {
      url: buildUrl(":bank/documents/:doc/chunks", { bank, doc: document.id }, { limit: 50, offset: 0 }),
    }),
  );

  const attachments = document.attachments ?? [];
  if (attachments.length > 0) {
    lines.push("", t("render.section.attachments"), "");
    for (const attachment of attachments) {
      const extension = attachmentExtension(attachment.media_type);
      const path = buildPath(":bank/attachments/:id", { bank, id: `${attachment.id}${extension}` });
      const id = `${attachment.id}${extension}`;
      const mediaType = attachment.media_type;
      const bytes = attachment.byte_size;
      lines.push(
        attachment.filename === null || attachment.filename === undefined
          ? t("render.doc.attachment", { id, url: path, mediaType, bytes })
          : t("render.doc.attachment_named", {
              id,
              url: path,
              filename: attachment.filename,
              mediaType,
              bytes,
            }),
      );
    }
  }

  lines.push(
    "",
    t("render.section.deep_search"),
    "",
    t("render.doc.documents_url", {
      url: buildUrl(":bank/documents", { bank }, { query: t("render.example.query") }),
    }),
    t("render.semantic_recall", {
      url: buildUrl(":bank/recall", { bank }, { query: t("render.example.query") }),
    }),
    t("render.bank_root", { path: buildPath(":bank", { bank }) }),
  );

  lines.push("", "---", "");
  lines.push(
    document.original_text === null
      ? t("render.doc.no_original")
      : renderAttachments(document.original_text, bank),
  );
  lines.push("");
  return lines.join("\n");
}

export interface ChunkRenderInput {
  readonly bank: string;
  readonly chunk: ChunkView;
}

export function renderChunk(input: ChunkRenderInput): string {
  const { bank, chunk } = input;
  return [
    t("render.chunk.title", { index: chunk.chunk_index, document: chunk.document_id }),
    "",
    t("render.chunk.chunk", { id: chunk.chunk_id }),
    t("render.path", { path: buildPath(":bank/chunks/:id", { bank, id: chunk.chunk_id }) }),
    t("render.chunk.document", {
      path: buildPath(":bank/documents/:doc", { bank, doc: chunk.document_id }),
    }),
    t("render.chunk.document_chunks", {
      url: buildUrl(":bank/documents/:doc/chunks", {
        bank,
        doc: chunk.document_id,
      }, { limit: 50, offset: 0 }),
    }),
    t("render.doc.created", { value: chunk.created_at }),
    t("render.chunk.truncated", { value: String(chunk.truncated === true) }),
    "",
    "---",
    "",
    renderAttachments(chunk.chunk_text, bank),
    "",
  ].join("\n");
}

export interface ChunkListRenderInput {
  readonly bank: string;
  readonly documentId: string;
  readonly chunks: readonly ChunkView[];
  /** 服务端返回的总数，大于 chunks.length 时提示截断。 */
  readonly total?: number;
  /** 服务端分页游标；缺省按“从 0 开始的完整列表”渲染。 */
  readonly offset?: number;
  readonly limit?: number;
}

export function renderChunkList(input: ChunkListRenderInput): string {
  const { bank, documentId, chunks, total } = input;
  const lines = [
    t("render.chunk_list.title", { document: documentId }),
    "",
    t("render.chunk.document", {
      path: buildPath(":bank/documents/:doc", { bank, doc: documentId }),
    }),
    total !== undefined
      ? t("render.chunk_list.listed_of", { count: chunks.length, total })
      : t("render.chunk_list.listed", { count: chunks.length }),
    "",
  ];
  if (chunks.length === 0) {
    lines.push(t("render.chunk_list.empty"));
  } else {
    for (const chunk of chunks) {
      const preview = chunk.chunk_text.replace(/\s+/g, " ").slice(0, 120);
      lines.push(
        `- \`${chunk.chunk_index}\` → \`${buildPath(":bank/documents/:doc/chunks/:n", {
          bank,
          doc: documentId,
          n: String(chunk.chunk_index),
        })}\` — ${preview}`,
      );
    }
  }

  const offset = input.offset ?? 0;
  const limit = input.limit ?? chunks.length;
  const pageTotal = input.total ?? chunks.length;
  if (offset > 0 || offset + limit < pageTotal) {
    lines.push("", t("render.section.pagination"));
    if (offset > 0) {
      const prevOffset = Math.max(0, offset - limit);
      lines.push(
        t("render.docs.prev", {
          url: buildUrl(":bank/documents/:doc/chunks", { bank, doc: documentId }, { limit, offset: prevOffset }),
          offset: prevOffset,
        }),
      );
    }
    if (offset + limit < pageTotal) {
      const nextOffset = offset + limit;
      lines.push(
        t("render.docs.next", {
          url: buildUrl(":bank/documents/:doc/chunks", { bank, doc: documentId }, { limit, offset: nextOffset }),
          offset: nextOffset,
        }),
      );
    }
  }
  lines.push(
    "",
    t("render.chunk.document", {
      path: buildPath(":bank/documents/:doc", { bank, doc: documentId }),
    }),
    t("render.chunk_list.stable_hint"),
  );
  lines.push("");
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────
// 事实（Memory）：召回结果与知识页的共同证据
// ─────────────────────────────────────────────────────────────

export interface MemoryRenderInput {
  readonly bank: string;
  readonly memory: MemoryDetail;
}

export function renderMemory(input: MemoryRenderInput): string {
  const { bank, memory } = input;
  const lines = [
    t("render.memory.title", { id: memory.id }),
    "",
    t("render.bank", { bank }),
    t("render.path", { path: buildPath(":bank/facts/:id", { bank, id: memory.id }) }),
    t("render.memory.type", { type: memory.type ?? t("render.unknown") }),
    t("render.memory.date", { date: memory.date ?? "—" }),
  ];
  if (memory.context !== null && memory.context !== undefined && memory.context.trim().length > 0) {
    lines.push(t("render.memory.context", { context: memory.context }));
  }
  if (memory.entities !== null && memory.entities !== undefined && memory.entities.length > 0) {
    lines.push(t("render.memory.entities", { entities: memory.entities.join(", ") }));
  }
  if (memory.tags !== null && memory.tags !== undefined && memory.tags.length > 0) {
    lines.push(t("render.doc.tags", { tags: memory.tags.join(", ") }));
  }
  if (memory.document_id !== null && memory.document_id !== undefined) {
    lines.push(
      t("render.chunk.document", {
        path: buildPath(":bank/documents/:doc", { bank, doc: memory.document_id }),
      }),
    );
  }
  if (memory.chunk_id !== null && memory.chunk_id !== undefined) {
    lines.push(
      t("render.memory.chunk", {
        path: buildPath(":bank/chunks/:id", { bank, id: memory.chunk_id }),
      }),
    );
    lines.push(t("render.memory.evidence_chain"));
  }
  lines.push(
    "",
    t("render.section.deep_search"),
    "",
    t("render.semantic_recall", {
      url: buildUrl(":bank/recall", { bank }, { query: t("render.example.query") }),
    }),
    t("render.bank_root", { path: buildPath(":bank", { bank }) }),
  );
  lines.push("", "---", "", memory.text ?? "", "");
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────
// 知识页与心智模型：YAML frontmatter + 正文
// ─────────────────────────────────────────────────────────────

type FrontmatterValue = string | readonly string[] | boolean | null;

function yamlFrontmatter(entries: ReadonlyArray<readonly [string, FrontmatterValue]>): string {
  const lines = ["---"];
  for (const [key, value] of entries) {
    if (value === null) lines.push(`${key}: null`);
    else if (typeof value === "boolean") lines.push(`${key}: ${value}`);
    else if (typeof value === "string") lines.push(`${key}: ${JSON.stringify(value)}`);
    else if (value.length === 0) lines.push(`${key}: []`);
    // JSON 的字符串语法就是合法的 YAML 双引号标量，省掉自己写转义。
    else lines.push(`${key}:`, ...value.map((item) => `  - ${JSON.stringify(item)}`));
  }
  lines.push("---");
  return lines.join("\n");
}

export interface KnowledgePageRenderInput {
  readonly page: KnowledgePageResponse;
  /** 来自树节点的新鲜度标记；叶路由单独取页面时未知，按 false 渲染。 */
  readonly isStale?: boolean | null;
  /** 支撑这篇页面的构建任务仍在 pending/processing 时给它；空正文因此不是「没有事实」。 */
  readonly pendingOperationId?: string | null;
}

export function renderKnowledgePage(input: KnowledgePageRenderInput): string {
  const { page, pendingOperationId } = input;
  const entries: Array<readonly [string, FrontmatterValue]> = [
    ["id", page.id],
    ["name", page.name],
    ["source_query", page.description ?? null],
    ["tags", page.tags ?? []],
    ["updated_at", page.timestamp ?? null],
    ["is_stale", input.isStale ?? false],
  ];
  if (pendingOperationId !== undefined && pendingOperationId !== null) {
    entries.push(["build_operation", pendingOperationId]);
  }
  const frontmatter = yamlFrontmatter(entries);
  const body = knowledgePageBody(page, pendingOperationId ?? null);
  return `${frontmatter}\n${body.trimEnd()}\n`;
}

/**
 * 空正文有三种成因，必须先排除「构建还在跑」：任务的 pending/processing 是唯一
 * 能证明内容还会到的证据；否则 `timestamp` 有值（它回落到创建时间）说明构建跑过
 * 而作用域内没有可取材的事实。
 */
function knowledgePageBody(page: KnowledgePageResponse, pendingOperationId: string | null): string {
  if (page.body !== null && page.body !== undefined && page.body.trim().length > 0) return page.body;
  if (pendingOperationId !== null) {
    return t("render.page.pending", { id: pendingOperationId });
  }
  if (page.timestamp !== null && page.timestamp !== undefined) {
    return t("render.page.indexed_empty", { time: page.timestamp });
  }
  return t("render.page.empty");
}

/**
 * 描述心智模型的刷新与内容状态（人机友好展示）。
 * 区分：
 * 1. 内容已生成（last_refreshed_at 有值）+ 解释 is_stale 是否代表等待下次刷新；
 * 2. 空正文：尚未刷新 / 刷新完成但无提取内容 / 刷新失败（last_refresh_failed_at 有值）/ 知识页后台模型尚未完成构建。
 */
export function describeMentalModelState(
  model: MentalModelResponse,
  pendingOperationId: string | null = null,
  isListView: boolean = false,
): string {
  const hasContent = typeof model.content === "string" && model.content.trim().length > 0;
  const refreshedAt = model.last_refreshed_at ?? t("render.model.unknown_time");

  if (hasContent) {
    return t(model.is_stale === true ? "render.model.generated_stale" : "render.model.generated_fresh", {
      time: refreshedAt,
    });
  }

  if (pendingOperationId !== null) {
    return t("render.model.pending", { id: pendingOperationId });
  }

  if (model.last_refresh_failed_at !== null && model.last_refresh_failed_at !== undefined) {
    return t("render.model.refresh_failed", { time: model.last_refresh_failed_at });
  }

  if (model.is_knowledge_page === true && (model.last_refreshed_at === null || model.last_refreshed_at === undefined)) {
    return t("render.model.kp_not_built");
  }

  if (model.last_refreshed_at !== null && model.last_refreshed_at !== undefined) {
    // 服务端 listMentalModels 默认不返回 content 字符串（为 null）以节约传输带宽；
    // 在列表视图中，只要刷新成功且无失败记录，应认定模型状态新鲜/就绪，避免将列表视图误判为“未提取到有效内容”。
    if (isListView || model.content === null) {
      return t(model.is_stale === true ? "render.model.built_stale" : "render.model.built_fresh", {
        time: refreshedAt,
      });
    }
    return t("render.model.built_empty", { time: model.last_refreshed_at });
  }

  return t("render.model.empty");
}

export interface MentalModelRenderInput {
  readonly model: MentalModelResponse;
  /** 该模型的刷新任务仍在 pending/processing 时给它。 */
  readonly pendingOperationId?: string | null;
}

export function renderMentalModel(input: MentalModelRenderInput): string {
  const { model } = input;
  const stateDescription = describeMentalModelState(model, input.pendingOperationId ?? null);
  const entries: Array<readonly [string, FrontmatterValue]> = [
    ["id", model.id],
    ["name", model.name],
    ["source_query", model.source_query ?? null],
    ["tags", model.tags ?? []],
    ["updated_at", model.last_refreshed_at ?? null],
    ["is_stale", model.is_stale ?? false],
    ["status_description", stateDescription],
  ];
  if (input.pendingOperationId !== undefined && input.pendingOperationId !== null) {
    entries.push(["build_operation", input.pendingOperationId]);
  }
  const frontmatter = yamlFrontmatter(entries);
  const body =
    model.content !== null && model.content !== undefined && model.content.trim().length > 0
      ? model.content
      : stateDescription;
  return `${frontmatter}\n${body.trimEnd()}\n`;
}

// ─────────────────────────────────────────────────────────────
// 运维视图：异步任务与本地队列
// ─────────────────────────────────────────────────────────────

export interface OperationRenderInput {
  readonly bank: string;
  readonly operation: OperationStatus;
}

export function renderOperation(input: OperationRenderInput): string {
  const { bank, operation } = input;
  const lines = [
    t("render.op.title", { id: operation.operation_id }),
    "",
    t("render.bank", { bank }),
    t("render.path", {
      path: buildPath(":bank/operations/:id", { bank, id: operation.operation_id }),
    }),
    t("render.memory.type", { type: operation.operation_type ?? t("render.unknown") }),
    t("render.op.status", { status: operation.status }),
    t("render.doc.created", { value: operation.created_at ?? "—" }),
    t("render.doc.updated", { value: operation.updated_at ?? "—" }),
    t("render.op.completed", { value: operation.completed_at ?? "—" }),
    t("render.op.retries", { count: operation.retry_count ?? 0 }),
  ];
  if (operation.next_retry_at !== null && operation.next_retry_at !== undefined) {
    lines.push(t("render.op.next_retry", { time: operation.next_retry_at }));
  }
  if (operation.error_message !== null && operation.error_message !== undefined) {
    lines.push(t("render.op.error", { message: operation.error_message }));
  }
  if (operation.mental_model_id !== null && operation.mental_model_id !== undefined) {
    lines.push(
      t("render.op.mental_model", {
        path: buildPath(":bank/mental-models/:id", { bank, id: operation.mental_model_id }),
      }),
    );
  }

  const progress = operation.progress;
  if (progress !== null && progress !== undefined) {
    lines.push(
      "",
      t("render.op.progress"),
      "",
      t("render.op.stage", { stage: progress.stage, at: progress.at }),
    );
    if (progress.processed !== null && progress.processed !== undefined) {
      lines.push(
        progress.total !== null && progress.total !== undefined
          ? t("render.op.processed_total", { processed: progress.processed, total: progress.total })
          : t("render.op.processed", { processed: progress.processed }),
      );
    }
    if (progress.detail !== null && progress.detail !== undefined) {
      for (const [name, count] of Object.entries(progress.detail)) lines.push(`- ${name}: ${count}`);
    }
  }

  const children = operation.child_operations;
  if (children !== null && children !== undefined && children.length > 0) {
    lines.push("", t("render.op.sub_operations"), "");
    for (const child of children) {
      const items =
        child.items_count === null || child.items_count === undefined
          ? ""
          : t("render.op.items", { count: child.items_count });
      const error =
        child.error_message === null || child.error_message === undefined
          ? ""
          : ` — ${child.error_message}`;
      lines.push(
        t("render.op.child", {
          path: buildPath(":bank/operations/:id", { bank, id: child.operation_id }),
          status: child.status,
          items,
          error,
        }),
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function renderQueue(snapshot: QueueSnapshot): string {
  const lines = [
    t("render.queue.title"),
    "",
    t("render.queue.pending", { count: snapshot.pending.length }),
    t("render.queue.failed", { count: snapshot.failed.length }),
    t("render.queue.corrupt", { count: snapshot.corrupt.length }),
  ];

  for (const entry of snapshot.pending) lines.push(...queueEntryLines(entry));
  if (snapshot.pending.length > 0) lines.push("");
  if (snapshot.failed.length > 0) {
    lines.push(t("render.queue.failed_section"), "");
    for (const entry of snapshot.failed) lines.push(...queueEntryLines(entry));
    lines.push("");
  }
  if (snapshot.corrupt.length > 0) {
    lines.push(t("render.queue.corrupt_section"), "");
    for (const name of snapshot.corrupt) lines.push(t("render.queue.corrupt_entry", { name }));
    lines.push("");
  }
  lines.push("");
  return lines.join("\n");
}

export function renderQueueEntry(entry: QueuedRetry): string {
  const content = entry.item.content;
  const preview = typeof content === "string" ? content : JSON.stringify(content);
  const clipped = preview.replace(/\s+/g, " ").slice(0, 400);
  return [
    t("render.queue.entry_title", { id: entry.id }),
    "",
    t("render.path", { path: buildPath("queue/:id", { id: entry.id }) }),
    t("render.queue.state", { state: entry.state }),
    t("render.bank", { bank: entry.bank }),
    t("render.queue.attempts", { count: entry.attempts }),
    t("render.doc.created", { value: entry.createdAt }),
    t("render.queue.last_error", { message: entry.lastError ?? "—" }),
    t("render.queue.payload", {
      kind: typeof content === "string" ? t("render.queue.payload_text") : t("render.queue.payload_blocks"),
    }),
    "",
    "---",
    "",
    `${clipped}${preview.length > clipped.length ? "…" : ""}`,
    "",
  ].join("\n");
}

function queueEntryLines(entry: QueuedRetry): string[] {
  const path = buildPath("queue/:id", { id: entry.id });
  const error =
    entry.lastError === undefined ? "" : t("render.queue.entry_last_error", { message: entry.lastError });
  return [
    t("render.queue.entry", {
      path,
      bank: entry.bank,
      state: entry.state,
      attempts: entry.attempts,
      error,
    }),
  ];
}
