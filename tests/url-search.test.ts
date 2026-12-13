import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { parseInternalUrl, type ResolveContext } from "@oh-my-pi/pi-coding-agent/internal-urls";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/core/config.ts";
import { HindsightRequestError } from "../src/core/client.ts";
import type { HindsightConfig } from "../src/core/types.ts";
import {
  HindsightPluginRuntime,
  bindRuntime,
  setRuntime,
  stopRuntime,
} from "../src/plugin/runtime.ts";
import {
  HINDSIGHT_PROTOCOL_HANDLER,
  readHindsightResource,
  registerHindsightUrls,
} from "../src/plugin/url.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "hs-url-search-"));
});

afterEach(async () => {
  stopRuntime();
  await rm(tempDir, { recursive: true, force: true });
});

interface BankSpec {
  readonly id: string;
  readonly bankId?: string;
  readonly description?: string;
}

function configWith(banks: readonly BankSpec[], extra: Record<string, unknown> = {}): HindsightConfig {
  const parsed = parseConfig(
    {
      baseUrl: "http://127.0.0.1:9",
      ...extra,
      banks: banks.map((bank) => ({
        id: bank.id,
        bankId: bank.bankId ?? `${bank.id}-id`,
        description: bank.description ?? `${bank.id} bank`,
        access: "read-write",
        recall: { enabled: true, maxTokens: 1200, coldStart: "recall", tags: [], tagsMatch: "any_strict" },
        retain: { mode: "manual", scopes: "per_tag", constantTags: [] },
      })),
    },
    { role: "main" },
  );
  if (!parsed.ok) throw new Error(`测试配置应当合法：${JSON.stringify(parsed.problems)}`);
  return parsed.config;
}

interface RuntimeOptions {
  readonly sessionId?: string;
  readonly readOnly?: boolean;
  readonly cwd?: string;
  readonly loaded?: readonly string[];
  readonly paths?: { readonly global: string; readonly project: string };
}

function makeRuntime(config: HindsightConfig, options: RuntimeOptions = {}): HindsightPluginRuntime {
  return new HindsightPluginRuntime({
    cwd: options.cwd ?? tempDir,
    config,
    paths: options.paths ?? { global: "", project: "" },
    loaded: options.loaded ?? [],
    mainSessionId: options.sessionId ?? null,
    readOnly: options.readOnly ?? false,
  });
}

function ctxOf(sessionId: string, cwd = tempDir): ResolveContext {
  return { sessionId, cwd } as ResolveContext;
}

function mock(runtime: HindsightPluginRuntime, overrides: Record<string, unknown>): void {
  Object.assign(runtime.client as unknown as Record<string, unknown>, overrides);
}

function documentOf(id: string, text = "部署门禁是 bun run verify。") {
  return {
    id,
    bank_id: "vault-id",
    original_text: text,
    content_hash: "hash",
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-02T00:00:00Z",
    memory_unit_count: 2,
    tags: ["scope:vault"],
  };
}

function chunkOf(index: number, text: string, chunkId = `chunk-${index}`) {
  return {
    chunk_id: chunkId,
    bank_id: "vault-id",
    document_id: "2026-03/deploy.md",
    chunk_index: index,
    chunk_text: text,
    created_at: "2026-03-01T00:00:00Z",
  };
}

function recallResult(id: string, text: string, extra: Record<string, unknown> = {}) {
  return { id, text, type: "world", occurred_start: "2026-03-01", ...extra };
}

function emptyTree() {
  return { roots: [] };
}

function emptyModels() {
  return { items: [], total: 0, limit: 100, offset: 0 };
}

function emptyOperations() {
  return { bank_id: "vault-id", total: 0, limit: 50, offset: 0, operations: [] };
}

describe("url: 根与 bank 发现", () => {
  test("根目录列出 bank 描述与可复制检索链接；main 额外给运维入口", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault", description: "工程决策与部署记录" }]), {
      sessionId: "sess-main",
    });
    setRuntime(runtime);
    const content = (await readHindsightResource("hindsight://", ctxOf("sess-main"))).content;

    expect(content).toContain("# Hindsight resource tree");
    expect(content).toContain("工程决策与部署记录");
    expect(content).toContain("hindsight://vault/recall?query=");
    expect(content).toContain("hindsight://vault/documents?query=");
    expect(content).toContain("hindsight://vault/attachments");
    expect(content).toContain("## Operations");
    expect(content).toContain("plugin/config");
    expect(content).toContain("plugin/status.json");
  });

  test("检索子代理只读视图不暴露 baseUrl、配置、队列与任务等运维面", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), {
      sessionId: "sess-seeker",
      readOnly: true,
    });
    setRuntime(runtime);
    const content = (await readHindsightResource("hindsight://", ctxOf("sess-seeker"))).content;

    expect(content).toContain("hindsight://vault/recall?query=");
    expect(content).not.toContain("baseUrl");
    expect(content).not.toContain("plugin/config");
    expect(content).not.toContain("plugin/status.json");
    expect(content).not.toContain("hindsight://vault/operations");

    const config = (await readHindsightResource("hindsight://plugin/config", ctxOf("sess-seeker"))).content;
    expect(config).toContain("Main-session-only view");
    expect(config).not.toContain("# Plugin config");
  });

  test("bank 根同时给召回、文档、观测、知识库与心智模型入口", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault", description: "工程决策" }]), {
      sessionId: "sess-main",
    });
    setRuntime(runtime);
    const content = (await readHindsightResource("hindsight://vault", ctxOf("sess-main"))).content;

    expect(content).toContain("# Bank: vault");
    expect(content).toContain("hindsight://vault/recall?query=");
    expect(content).toContain("hindsight://vault/documents?query=");
    expect(content).toContain("hindsight://vault/observations?query=");
    expect(content).toContain("hindsight://vault/knowledge-base");
    expect(content).toContain("hindsight://vault/mental-models");
    expect(content).toContain("hindsight://vault/attachments");
  });
});

describe("url: 旧地址与别名保持兼容", () => {
  function vaultRuntime(): HindsightPluginRuntime {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    mock(runtime, {
      listDocuments: async () => ({ items: [], total: 0, limit: 50, offset: 0 }),
      getKnowledgeBaseTree: async () => emptyTree(),
      listMentalModels: async () => emptyModels(),
      listOperations: async () => emptyOperations(),
      getAttachment: async () => null,
    });
    setRuntime(runtime);
    return runtime;
  }

  test("banks/ 与 vaults/ 前缀别名等价于裸 bank 路径", async () => {
    vaultRuntime();
    const direct = (await readHindsightResource("hindsight://vault/documents", ctxOf("sess-main"))).content;
    const banks = (await readHindsightResource("hindsight://banks/vault/documents", ctxOf("sess-main"))).content;
    const vaults = (await readHindsightResource("hindsight://vaults/vault/documents", ctxOf("sess-main"))).content;

    expect(banks).toBe(direct);
    expect(vaults).toBe(direct);
    expect((await readHindsightResource("hindsight://banks", ctxOf("sess-main"))).content).toContain(
      "# Hindsight resource tree",
    );
  });

  test("单数 vault 不被当作前缀保留字：它就是配置里的真实 bank 短名", async () => {
    vaultRuntime();
    const content = (await readHindsightResource("hindsight://vault", ctxOf("sess-main"))).content;
    expect(content).toContain("# Bank: vault");
  });

  test(":bank/kb 仍落到知识库树", async () => {
    vaultRuntime();
    const content = (await readHindsightResource("hindsight://vault/kb", ctxOf("sess-main"))).content;
    expect(content).toContain("# Knowledge base: vault");
  });

  test("语义 facts/<非 UUID> 走召回，而不是拿关键词当实体 id", async () => {
    const runtime = vaultRuntime();
    const seen: string[] = [];
    mock(runtime, {
      recall: async (_bank: string, query: string) => {
        seen.push(query);
        return { results: [recallResult("fact-1", "向量索引迁移需要两遍")] };
      },
    });
    const content = (await readHindsightResource("hindsight://vault/facts/attention", ctxOf("sess-main"))).content;

    expect(seen).toEqual(["attention"]);
    expect(content).toContain("# Recall: attention");
    expect(content).toContain("hindsight://vault/facts/fact-1");
  });

  test("附件索引、plugin/queue 与 plugin/status.json 仍然可读", async () => {
    const runtime = vaultRuntime();
    mock(runtime, {
      listDocuments: async () => ({
        items: [{ id: "doc-1" }],
        total: 1,
        limit: 50,
        offset: 0,
      }),
      getDocument: async () => ({
        ...documentOf("doc-1"),
        attachments: [
          { id: "att-1", filename: "fig.png", media_type: "image/png", byte_size: 2048, hash: "h", kind: "image", url: "/x" },
        ],
      }),
    });

    const attachments = (await readHindsightResource("hindsight://vault/attachments", ctxOf("sess-main"))).content;
    expect(attachments).toContain("# Attachments: vault");
    expect(attachments).toContain("hindsight://vault/attachments/att-1.png");
    expect(attachments).toContain("hindsight://vault/documents/doc-1");

    const queue = (await readHindsightResource("hindsight://plugin/queue", ctxOf("sess-main"))).content;
    expect(queue).toContain("# Retry Queue");

    const status = await readHindsightResource("hindsight://plugin/status.json", ctxOf("sess-main"));
    expect(status.contentType).toBe("application/json");
    expect(status.content).toContain('"healthy": false');
  });
});

describe("url: 查询改写、转义与分页", () => {
  function recallRuntime(): HindsightPluginRuntime {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    mock(runtime, {
      recall: async () => ({
        results: [
          recallResult("fact-0", "第一条"),
          recallResult("fact-1", "第二条"),
          recallResult("fact-2", "第三条"),
        ],
      }),
      listDocuments: async () => ({ items: [], total: 0, limit: 50, offset: 0 }),
    });
    setRuntime(runtime);
    return runtime;
  }

  test("?q= 与 ?query= 在 recall/facts/observations/documents 上等价", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    const recallQueries: string[] = [];
    const documentQueries: Array<string | undefined> = [];
    mock(runtime, {
      recall: async (_bank: string, query: string) => {
        recallQueries.push(query);
        return { results: [] };
      },
      listDocuments: async (_bank: string, options: { q?: string }) => {
        documentQueries.push(options.q);
        return { items: [], total: 0, limit: 50, offset: 0 };
      },
    });
    setRuntime(runtime);
    const session = ctxOf("sess-main");

    for (const route of ["recall", "facts", "observations"]) {
      await readHindsightResource(`hindsight://vault/${route}?q=alpha`, session);
      await readHindsightResource(`hindsight://vault/${route}?query=alpha`, session);
    }
    await readHindsightResource("hindsight://vault/documents?q=alpha", session);
    await readHindsightResource("hindsight://vault/documents?query=alpha", session);

    expect(recallQueries).toEqual(["alpha", "alpha", "alpha", "alpha", "alpha", "alpha"]);
    expect(documentQueries).toEqual(["alpha", "alpha"]);
  });

  test("?query= 与 ?q= 等价，召回结果按 limit/offset 切页并给翻页链接", async () => {
    const runtime = recallRuntime();
    const seen: string[] = [];
    mock(runtime, {
      recall: async (_bank: string, query: string) => {
        seen.push(query);
        return {
          results: [
            recallResult("fact-0", "第一条"),
            recallResult("fact-1", "第二条"),
            recallResult("fact-2", "第三条"),
          ],
        };
      },
    });

    const content = (
      await readHindsightResource(
        "hindsight://vault/recall?query=%E5%90%91%E9%87%8F%20%E7%B4%A2%E5%BC%95&limit=1&offset=1",
        ctxOf("sess-main"),
      )
    ).content;

    expect(seen).toEqual(["向量 索引"]);
    expect(content).toContain("# Recall: 向量 索引");
    expect(content).toContain("hindsight://vault/facts/fact-1");
    expect(content).not.toContain("hindsight://vault/facts/fact-0");
    expect(content).toContain("[Previous page]");
    expect(content).toContain("[Next page]");
    expect(content).toContain("offset=2");
    expect(content).toContain("query=%E5%90%91%E9%87%8F+%E7%B4%A2%E5%BC%95");
  });

  test("facts?q= 与 observations?query= 共用同一召回构建器，并带上类型过滤", async () => {
    const runtime = recallRuntime();
    const calls: Array<{ query: string; types?: readonly string[] }> = [];
    mock(runtime, {
      recall: async (_bank: string, query: string, options: { types?: readonly string[] }) => {
        calls.push({ query, types: options.types });
        return { results: [] };
      },
    });

    await readHindsightResource("hindsight://vault/facts?q=%E7%B4%A2%E5%BC%95", ctxOf("sess-main"));
    await readHindsightResource("hindsight://vault/observations?query=%E8%A7%82%E5%AF%9F", ctxOf("sess-main"));

    expect(calls).toEqual([
      { query: "索引", types: undefined },
      { query: "观察", types: ["observation"] },
    ]);
  });

  test("documents 的 q/query 与分页参数透传到客户端，并生成下一页链接", async () => {
    const runtime = recallRuntime();
    const calls: Array<Record<string, unknown>> = [];
    mock(runtime, {
      listDocuments: async (_bank: string, options: Record<string, unknown>) => {
        calls.push(options);
        return { items: [{ id: "doc-1" }, { id: "doc-2" }], total: 5, limit: 2, offset: 0 };
      },
    });

    const content = (
      await readHindsightResource(
        "hindsight://vault/documents?query=%E9%83%A8%E7%BD%B2%20%E9%97%A8%E7%A6%81&limit=2",
        ctxOf("sess-main"),
      )
    ).content;

    expect(calls[0]?.q).toBe("部署 门禁");
    expect(calls[0]?.limit).toBe(2);
    expect(content).toContain("hindsight://vault/documents/doc-1");
    expect(content).toContain("[Next page]");
    expect(content).toContain("offset=2");
    expect(content).toContain("query=%E9%83%A8%E7%BD%B2+%E9%97%A8%E7%A6%81");
  });

  test("分块列表支持 limit/offset 翻页，分块叶按 chunk_index 而不是列表偏移取", async () => {
    const runtime = recallRuntime();
    const pages: Array<Record<string, unknown>> = [];
    mock(runtime, {
      listDocumentChunks: async (_bank: string, _doc: string, options: Record<string, unknown>) => {
        pages.push(options);
        const offset = typeof options.offset === "number" ? options.offset : 0;
        return {
          items: offset === 0 ? [chunkOf(0, "第一段"), chunkOf(1, "第二段")] : [chunkOf(4, "稀疏索引里的第四段")],
          total: 5,
          limit: typeof options.limit === "number" ? options.limit : 2,
          offset,
        };
      },
    });

    const listed = (
      await readHindsightResource(
        "hindsight://vault/documents/2026-03/deploy.md/chunks?limit=2",
        ctxOf("sess-main"),
      )
    ).content;
    expect(listed).toContain("hindsight://vault/documents/2026-03/deploy.md/chunks/0");
    expect(listed).toContain("[Next page]");

    const sparse = (
      await readHindsightResource(
        "hindsight://vault/documents/2026-03/deploy.md/chunks/4",
        ctxOf("sess-main"),
      )
    ).content;
    expect(sparse).toContain("# Chunk 4 of 2026-03/deploy.md");
    expect(pages.some((page) => page.offset === 2)).toBe(true);
  });
});

describe("url: 有界枚举与 caller-scoped runtime", () => {
  test("根枚举共享 60 条上限，2 个 bank 并发，结果顺序稳定", async () => {
    const runtime = makeRuntime(
      configWith([{ id: "b0" }, { id: "b1" }, { id: "b2" }, { id: "b3" }]),
      { sessionId: "sess-main" },
    );
    const calls: string[] = [];
    mock(runtime, {
      listDocuments: async (bankId: string) => {
        calls.push(bankId);
        return { items: [{ id: `${bankId}-doc` }], total: 1, limit: 12, offset: 0 };
      },
      getKnowledgeBaseTree: async () => emptyTree(),
      listMentalModels: async () => emptyModels(),
      listOperations: async () => emptyOperations(),
      getDocument: async (bankId: string, documentId: string) => ({
        ...documentOf(documentId),
        bank_id: bankId,
        original_text: `${bankId} ${documentId}`,
      }),
    });
    setRuntime(runtime);

    const leaves = await HINDSIGHT_PROTOCOL_HANDLER.enumerate!(
      parseInternalUrl("hindsight://"),
      ctxOf("sess-main"),
    );

    expect(leaves.length).toBeLessThanOrEqual(60);
    expect(leaves.map((leaf) => leaf.url)).toEqual([
      "hindsight://b0/documents/b0-id-doc",
      "hindsight://b1/documents/b1-id-doc",
      "hindsight://b2/documents/b2-id-doc",
      "hindsight://b3/documents/b3-id-doc",
    ]);
    expect(calls).toEqual(["b0-id", "b1-id", "b2-id", "b3-id"]);
  });

  test("分块枚举只取一次列表，并把同一份渲染正文直接返回", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    let listCalls = 0;
    mock(runtime, {
      listDocumentChunks: async () => {
        listCalls += 1;
        return { items: [chunkOf(0, "第一段"), chunkOf(1, "第二段")], total: 2, limit: 60, offset: 0 };
      },
    });
    setRuntime(runtime);

    const leaves = await HINDSIGHT_PROTOCOL_HANDLER.enumerate!(
      parseInternalUrl("hindsight://vault/documents/2026-03/deploy.md/chunks"),
      ctxOf("sess-main"),
    );

    expect(listCalls).toBe(1);
    expect(leaves.map((leaf) => leaf.url)).toEqual([
      "hindsight://vault/documents/2026-03/deploy.md/chunks/0",
      "hindsight://vault/documents/2026-03/deploy.md/chunks/1",
    ]);
    expect(leaves[0]?.content).toContain("第一段");
    expect(leaves[1]?.content).toContain("第二段");
  });

  test("两个调用方各自命中自己的运行时，显式未知身份失败关闭且不串库", async () => {
    const alpha = makeRuntime(configWith([{ id: "alpha" }]), { sessionId: "sess-a" });
    const beta = makeRuntime(configWith([{ id: "beta" }]), { sessionId: "sess-b" });
    mock(alpha, { listDocuments: async () => ({ items: [], total: 0, limit: 50, offset: 0 }) });
    mock(beta, { listDocuments: async () => ({ items: [], total: 0, limit: 50, offset: 0 }) });
    bindRuntime(ctxOf("sess-a"), alpha);
    bindRuntime(ctxOf("sess-b"), beta);

    const alphaRoot = (await readHindsightResource("hindsight://", ctxOf("sess-a"))).content;
    const betaRoot = (await readHindsightResource("hindsight://", ctxOf("sess-b"))).content;
    expect(alphaRoot).toContain("`alpha`");
    expect(alphaRoot).not.toContain("`beta`");
    expect(betaRoot).toContain("`beta`");
    expect(betaRoot).not.toContain("`alpha`");

    const unknown = (await readHindsightResource("hindsight://", ctxOf("sess-unknown"))).content;
    expect(unknown).not.toContain("`alpha`");
    expect(unknown).not.toContain("`beta`");
    expect(unknown).toContain("Hindsight");
  });
});

describe("url: 路由级 immutable 与附件 locate", () => {
  test("immutable 来自 PATH_ROUTES：文档/分块/附件/日志叶不可变，目录与可变视图可变", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    runtime.recordOperation({ status: "ok", actions: ["meta.status"], hint: null, role: "main" });
    mock(runtime, {
      getDocument: async () => documentOf("doc-1"),
      listDocuments: async () => ({ items: [], total: 0, limit: 50, offset: 0 }),
      getChunk: async () => chunkOf(0, "分块正文"),
      getMemory: async () => ({
        id: "11111111-1111-1111-1111-111111111111",
        text: "事实正文",
        type: "world",
        document_id: "doc-1",
        chunk_id: "chunk-0",
      }),
      getAttachment: async () => ({ data: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mediaType: "image/png" }),
      getOperation: async () => ({
        operation_id: "op-1",
        status: "completed",
        operation_type: "retain",
        created_at: "2026-03-01T00:00:00Z",
      }),
    });
    setRuntime(runtime);

    const session = ctxOf("sess-main");
    expect((await readHindsightResource("hindsight://vault/documents/doc-1", session)).immutable).toBe(true);
    expect((await readHindsightResource("hindsight://vault/documents", session)).immutable).toBe(false);
    expect((await readHindsightResource("hindsight://vault/chunks/chunk-0", session)).immutable).toBe(true);
    expect(
      (await readHindsightResource("hindsight://vault/facts/11111111-1111-1111-1111-111111111111", session))
        .immutable,
    ).toBe(false);
    expect((await readHindsightResource("hindsight://vault/attachments/att-1.png", session)).immutable).toBe(
      true,
    );
    expect((await readHindsightResource("hindsight://vault/operations/op-1", session)).immutable).toBe(false);
    expect((await readHindsightResource("hindsight://plugin/operations/1", session)).immutable).toBe(true);
    expect((await readHindsightResource("hindsight://plugin/config", session)).immutable).toBe(false);
    expect((await readHindsightResource("hindsight://nope", session)).immutable).toBe(false);
    expect((await readHindsightResource("hindsight://vault/stats", session)).immutable).toBe(false);
  });

  test("附件 locate 返回真实落盘路径，非附件路由返回 null；resolve 复用同一路径", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    mock(runtime, {
      getAttachment: async () => ({ data: bytes, mediaType: "image/png" }),
    });
    setRuntime(runtime);

    const session = ctxOf("sess-main");
    const located = await HINDSIGHT_PROTOCOL_HANDLER.locate!(
      parseInternalUrl("hindsight://vault/attachments/att-1.png"),
      session,
    );
    expect(located).not.toBeNull();
    expect((await Bun.file(located!).bytes()).byteLength).toBe(bytes.length);

    expect(
      await HINDSIGHT_PROTOCOL_HANDLER.locate!(parseInternalUrl("hindsight://vault/facts/fact-1"), session),
    ).toBeNull();
    // 远端 id 不得把缓存路径带出缓存根。
    expect(
      await HINDSIGHT_PROTOCOL_HANDLER.locate!(
        parseInternalUrl("hindsight://vault/attachments/..%2Fevil.png"),
        session,
      ),
    ).toBeNull();

    const resolved = await readHindsightResource("hindsight://vault/attachments/att-1.png", session);
    expect(resolved.sourcePath).toBe(located!);
    expect(resolved.content).toContain("# Attachment: att-1.png");
  });
});

describe("url: 证据链与缺口引导", () => {
  test("recall → fact → chunk → document 都给出规范门牌", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    mock(runtime, {
      recall: async () => ({
        results: [
          recallResult("fact-1", "向量索引迁移需要两遍", {
            chunk_id: "chunk-9",
            document_id: "2026-03/deploy.md",
            attachments: [{ id: "att-9", filename: "fig.png", media_type: "image/png", hash: "h", kind: "image", byte_size: 1, url: "/x" }],
          }),
        ],
      }),
      getMemory: async () => ({
        id: "fact-1",
        text: "向量索引迁移需要两遍",
        type: "world",
        document_id: "2026-03/deploy.md",
        chunk_id: "chunk-9",
      }),
      getChunk: async () => chunkOf(9, "分块原文", "chunk-9"),
      getDocument: async () => documentOf("2026-03/deploy.md"),
    });
    setRuntime(runtime);
    const session = ctxOf("sess-main");

    const recall = (await readHindsightResource("hindsight://vault/recall?query=%E7%B4%A2%E5%BC%95", session))
      .content;
    expect(recall).toContain("hindsight://vault/facts/fact-1");
    expect(recall).toContain("hindsight://vault/chunks/chunk-9");
    expect(recall).toContain("hindsight://vault/documents/2026-03/deploy.md");
    expect(recall).toContain("hindsight://vault/attachments/att-9.png");

    const fact = (await readHindsightResource("hindsight://vault/facts/fact-1", session)).content;
    expect(fact).toContain("hindsight://vault/documents/2026-03/deploy.md");
    expect(fact).toContain("hindsight://vault/chunks/chunk-9");
    expect(fact).toContain("Evidence");

    const chunk = (await readHindsightResource("hindsight://vault/chunks/chunk-9", session)).content;
    expect(chunk).toContain("hindsight://vault/documents/2026-03/deploy.md");
    expect(chunk).toContain("Document chunks");

    const doc = (await readHindsightResource("hindsight://vault/documents/2026-03/deploy.md", session)).content;
    expect(doc).toContain("hindsight://vault/documents/2026-03/deploy.md/chunks");
    expect(doc).toContain("## Deep search");
  });

  test("缺口、未知 bank、404 与缺查询都给端点/下一步提示，不伪造内容", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    mock(runtime, {
      getDocument: async () => {
        throw new HindsightRequestError("getDocument", 404, "document not found");
      },
      recall: async () => ({ results: [] }),
    });
    setRuntime(runtime);
    const session = ctxOf("sess-main");

    const gap = (await readHindsightResource("hindsight://vault/stats", session)).content;
    expect(gap).toContain("Server endpoint");
    expect(gap).toContain("Gap:");
    expect(gap).toContain("Available alternatives");
    expect(gap).toContain("## Navigation");

    const modelIndexGap = (await readHindsightResource("hindsight://vault/mental-models/index", session)).content;
    expect(modelIndexGap).toContain("Server endpoint");

    const unknownBank = (await readHindsightResource("hindsight://nope", session)).content;
    expect(unknownBank).toContain("No such bank");
    expect(unknownBank).toContain("`vault`");

    const missingDoc = (await readHindsightResource("hindsight://vault/documents/missing.md", session)).content;
    expect(missingDoc).toContain("Not found");
    expect(missingDoc).toContain("## Next steps");

    const noQuery = (await readHindsightResource("hindsight://vault/recall", session)).content;
    expect(noQuery).toContain("A query is required");
    expect(noQuery).toContain("?query=");

    const unknownPath = (await readHindsightResource("hindsight://vault/not-a-route", session)).content;
    expect(unknownPath).toContain("No such path");
  });

  test("getChunk 是全局端点：bank_id 不匹配按不存在处理", async () => {
    const runtime = makeRuntime(configWith([{ id: "vault" }]), { sessionId: "sess-main" });
    mock(runtime, { getChunk: async () => ({ ...chunkOf(0, "别库分块"), bank_id: "other-bank-id" }) });
    setRuntime(runtime);

    const content = (await readHindsightResource("hindsight://vault/chunks/chunk-0", ctxOf("sess-main"))).content;
    expect(content).toContain("belongs to another bank");
  });
});

describe("url: 协议注册与打包契约", () => {
  test("协议 spec 不再声明 imageQuestion，?q= 由原生 read 原样透传", () => {
    expect(HINDSIGHT_PROTOCOL_HANDLER.spec?.imageQuestion).toBeUndefined();
  });

  test("registerHindsightUrls(pi) 只注册路由，不挂任何 tool_call 钩子", () => {
    const events: string[] = [];
    const pi = {
      on(event: string) {
        events.push(event);
      },
    } as unknown as ExtensionAPI;

    registerHindsightUrls(pi);
    expect(events).toEqual([]);
  });

  test("无 pi 的旧调用仍然只注册协议，不抛错", () => {
    expect(() => registerHindsightUrls()).not.toThrow();
  });

  test("package.json#files 发布 schema/ssot/src/packs，且不再打包 agents 角色", async () => {
    const pkg = (await Bun.file(join(import.meta.dir, "..", "package.json")).json()) as { files: string[] };
    expect(pkg.files).toContain("hindsight.schema.json");
    expect(pkg.files).toContain("ssot/spec.ts");
    expect(pkg.files).toContain("src");
    expect(pkg.files).toContain("packs");
    expect(pkg.files).not.toContain("agents");
  });
});

describe("url: plugin/config 配置视图", () => {
  const globalPath = "/home/u/.omp/agent/omp-hindsight.json";
  const projectPath = "/work/.omp/omp-hindsight.json";

  function configRuntime(extra: Record<string, unknown> = {}): HindsightPluginRuntime {
    const runtime = makeRuntime(configWith([{ id: "vault" }], extra), {
      sessionId: "sess-main",
      loaded: [globalPath, projectPath],
      paths: { global: globalPath, project: projectPath },
    });
    setRuntime(runtime);
    return runtime;
  }

  test("先显示实际生效文件与防别名覆盖提示，默认模式折叠静默 legacy 键", async () => {
    configRuntime();
    const content = (await readHindsightResource("hindsight://plugin/config", ctxOf("sess-main"))).content;

    expect(content).toContain("**Active file**");
    expect(content).toContain(`\`${globalPath}\` → \`${projectPath}\``);
    expect(content).toContain("do not create an alias in the same directory to shadow it");
    expect(content).toContain("## Core and recall config (active)");
    expect(content).toContain("recallModelRole");
    expect(content).toContain("## Advanced config");
    expect(content).toContain("## Legacy / compatibility config");
    expect(content).toContain("Not active under the current mode");
    expect(content).not.toContain("recallRerankJudge = ");
    expect(content).not.toContain("warnings = ");
    expect(content).not.toContain("recallTriggers = ");
  });

  test("legacy 车道激活时逐项列出旧版键", async () => {
    configRuntime({ routingMode: "judge" });
    const content = (await readHindsightResource("hindsight://plugin/config", ctxOf("sess-main"))).content;

    expect(content).toContain("## Legacy / compatibility config");
    expect(content).toContain("`recallRerankJudge` = `true`");
    expect(content).not.toContain("Not active under the current mode");
  });

  test("配置迁移警告单独成段，不混进全局键", async () => {
    configRuntime({ recallTriggers: ["bogus"] });
    const content = (await readHindsightResource("hindsight://plugin/config", ctxOf("sess-main"))).content;

    expect(content).toContain("## Config migration warnings");
    expect(content).toContain("Unrecognized legacy trigger");
    expect(content).not.toContain("`warnings` =");
  });
});
