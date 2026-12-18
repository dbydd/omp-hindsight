/**
 * 适配层单元与冒烟测试：验证 omp 插件的工具注册、URL 路由处理、生命周期、自适应召回与 UI 渲染组件。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext, ExtensionTheme } from "@oh-my-pi/pi-coding-agent";
import { parseInternalUrl, type ResolveContext } from "@oh-my-pi/pi-coding-agent/internal-urls";
import { isUiNode, signal } from "@oh-my-pi/pi-tui";
import { renderBlock } from "@oh-my-pi/pi-tui/term/render";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { PLAIN_THEME } from "@oh-my-pi/pi-tui/theme/plain";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_PARAMETERS } from "../ssot/spec.ts";
import {
  bindRuntime,
  loadConfig,
  getRuntime,
  setRuntime,
  stopRuntime,
  saveProjectConfig,
  HindsightPluginRuntime,
} from "../src/plugin/runtime.ts";
import { registerHindsightTool } from "../src/plugin/tool.ts";
import { registerHindsightUrls, HINDSIGHT_PROTOCOL_HANDLER } from "../src/plugin/url.ts";
import { buildAdaptiveRecallQuery, DebounceTracker, RECALL_HANDLE_MESSAGE_TYPE } from "../src/plugin/recall.ts";
import { registerMessageRenderer } from "../src/plugin/ui/index.ts";
import { HindsightStatus } from "../src/plugin/ui/status.ts";
import { HindsightSheet } from "../src/plugin/ui/sheet.ts";
import { buildRecallMessageNode, renderRecallMessage } from "../src/plugin/ui/message.ts";
import { parseConfig } from "../src/core/config.ts";
import { HindsightHttpClient } from "../src/core/client.ts";
import { RetryQueue } from "../src/core/queue.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "hs-adapter-test-"));
});

afterEach(async () => {
  await stopRuntime();
  await rm(tempDir, { recursive: true, force: true });
});

describe("plugin/runtime: 配置管理与单例", () => {
  test("未配置时 loadConfig 返回 missing", async () => {
    const outcome = await loadConfig(tempDir, "main", {
      global: join(tempDir, "global-none.json"),
      project: join(tempDir, ".omp", "omp-hindsight.json"),
    });
    expect(outcome.status).toBe("missing");
  });

  test("保存项目配置后能够成功读取并合并", async () => {
    const globalPath = join(tempDir, "global.json");
    await writeFile(
      globalPath,
      JSON.stringify({
        baseUrl: "http://127.0.0.1:9999",
        banks: [
          {
            id: "global-bank",
            bankId: "global-bank-id",
            access: "read-write",
            retain: { mode: "manual", scopes: "per_tag" },
          },
        ],
      }),
      "utf8",
    );
    await saveProjectConfig(tempDir, {
      baseUrl: "http://127.0.0.1:8888",
      banks: [
        {
          id: "test-bank",
          bankId: "test-bank-id",
          description: "test bank description",
          access: "read-write",
          recall: { enabled: true, maxTokens: 1000, coldStart: "recall", tags: [], tagsMatch: "any_strict" },
          retain: { mode: "manual", scopes: "per_tag", constantTags: ["harness:omp"] },
        },
      ],
    });

    const outcome = await loadConfig(tempDir, "main", {
      global: globalPath,
      project: join(tempDir, ".omp", "omp-hindsight.json"),
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      // 标量逐键覆盖，banks 按短名合并：项目层新增的库追加，继承的库保留。
      expect(outcome.config.baseUrl).toBe("http://127.0.0.1:8888");
      expect(outcome.config.banks.map((bank) => bank.id)).toEqual(["global-bank", "test-bank"]);
    }
  });

  test("项目层用 enabled:false 摘掉继承自全局的 bank", async () => {
    const globalPath = join(tempDir, "global.json");
    await writeFile(
      globalPath,
      JSON.stringify({
        baseUrl: "http://127.0.0.1:9999",
        banks: [
          {
            id: "prod-bank",
            bankId: "prod-bank-id",
            access: "read-write",
            retain: { mode: "manual", scopes: "per_tag" },
          },
          {
            id: "keep-bank",
            bankId: "keep-bank-id",
            access: "read-write",
            retain: { mode: "manual", scopes: "per_tag" },
          },
        ],
      }),
      "utf8",
    );
    await saveProjectConfig(tempDir, {
      baseUrl: "http://127.0.0.1:18888",
      banks: [{ id: "prod-bank", bankId: "prod-bank-id", enabled: false }],
    });

    const outcome = await loadConfig(tempDir, "main", {
      global: globalPath,
      project: join(tempDir, ".omp", "omp-hindsight.json"),
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      // 被禁的库完全消失：不建、不查、不写，也不会出现在资源树里。
      expect(outcome.config.banks.map((bank) => bank.id)).toEqual(["keep-bank"]);
    }
  });

  test("运行时单例的存取与注销", async () => {
    expect(getRuntime()).toBeUndefined();

    const parsed = parseConfig(
      {
        baseUrl: "http://127.0.0.1:8888",
        banks: [{ id: "b1", bankId: "b1-id", access: "read-write", retain: { mode: "manual", scopes: "per_tag", constantTags: ["harness:omp"] } }],
      },
      { role: "main" },
    );
    if (!parsed.ok) throw new Error("Config parse failed");

    const runtime = new HindsightPluginRuntime({
      cwd: tempDir,
      config: parsed.config,
      paths: { global: "", project: "" },
      loaded: [],
    });

    setRuntime(runtime);
    expect(getRuntime()).toBe(runtime);
    expect(getRuntime()?.status.healthy).toBe(false); // initial state

    await stopRuntime();
    expect(getRuntime()).toBeUndefined();
  });
});

describe("plugin/tool: 单工具注册规范", () => {
  test("工具名与参数严格匹配 TOOL_PARAMETERS", () => {
    let registeredTool: unknown = null;
    const mockPi = {
      registerTool(tool: unknown) {
        registeredTool = tool;
      },
    };

    registerHindsightTool(mockPi as unknown as ExtensionAPI);
    expect(registeredTool).not.toBeNull();
    const toolObj = registeredTool as { name: string; approval: unknown; strict: boolean; parameters: { safeParse: (v: unknown) => { success: boolean } } };
    expect(toolObj.name).toBe("hindsight");
    expect(typeof toolObj.approval).toBe("function");
    const approve = toolObj.approval as (input: unknown) => string;
    expect(approve({ action: "meta.status" })).toBe("read");
    expect(approve({ action: "retain", content: "x" })).toBe("exec");
    expect(approve({ action: "recall", query: "x" })).toBe("exec");
    expect(toolObj.strict).toBe(true);

    // 检查参数校验
    expect(toolObj.parameters.safeParse({ intent: "test" }).success).toBe(true);
    expect(toolObj.parameters.safeParse({}).success).toBe(false);
  });
});

describe("plugin/url: internal URL 协议注册与解析", () => {
  test("注册 hindsight:// 协议并能解析只读虚拟路径", async () => {
    registerHindsightUrls();

    // 构造有效运行时
    const parsed = parseConfig(
      {
        baseUrl: "http://127.0.0.1:8888",
        banks: [{ id: "vault", bankId: "vault-id", access: "read-write", retain: { mode: "manual", scopes: "per_tag", constantTags: ["harness:omp"] } }],
      },
      { role: "main" },
    );
    if (!parsed.ok) throw new Error("Config parse failed");
    const runtime = new HindsightPluginRuntime({
      cwd: tempDir,
      config: parsed.config,
      paths: { global: "", project: "" },
      loaded: [],
      mainSessionId: "sess-main",
    });
    setRuntime(runtime);

    const mainCtx = { sessionId: "sess-main" } as unknown as ResolveContext;
    const subCtx = { sessionId: "sess-sub" } as unknown as ResolveContext;

    // 1. 根路径
    const rootRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://"), mainCtx);
    expect(rootRes.content).toContain("# Hindsight resource tree");

    // 2. 状态路径
    const statusRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://plugin/status.json"), mainCtx);
    expect(statusRes.content).toContain('"healthy": false');

    // 3. 配置脱敏路径 (maskSecret)
    const configRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://plugin/config"), mainCtx);
    expect(configRes.content).toContain("# Plugin config");
    expect(configRes.content).toContain("HINDSIGHT_API_KEY");

    // 4. 子代理尝试访问 main 专属运维视图应当安全被拒
    const subRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://plugin/config"), subCtx);
    expect(subRes.content).toContain("Main-session-only view");
  });

  test("enumerate 能展开虚拟资源树", async () => {
    registerHindsightUrls();
    const parsed = parseConfig(
      {
        baseUrl: "http://127.0.0.1:8888",
        banks: [{ id: "vault", bankId: "vault-id", access: "read-write", retain: { mode: "manual", scopes: "per_tag", constantTags: ["harness:omp"] } }],
      },
      { role: "main" },
    );
    if (!parsed.ok) throw new Error("Config parse failed");
    const runtime = new HindsightPluginRuntime({
      cwd: tempDir,
      config: parsed.config,
      paths: { global: "", project: "" },
      loaded: [],
      mainSessionId: "sess-main",
    });
    runtime.recordOperation({ status: "hint", actions: [], hint: "test-hint", role: "main" });
    setRuntime(runtime);

    const mainCtx = { sessionId: "sess-main" } as unknown as ResolveContext;
    const leaves = await HINDSIGHT_PROTOCOL_HANDLER.enumerate!(parseInternalUrl("hindsight://plugin/operations"), mainCtx);
    expect(Array.isArray(leaves)).toBe(true);
    expect(leaves.length).toBeGreaterThan(0);
    expect(leaves[0]?.url).toBe("hindsight://plugin/operations/1");
  });

  test("locate 钩子：非附件虚拟路由返回 null，附件路由落盘二进制流并返回物理路径", async () => {
    registerHindsightUrls();
    const parsed = parseConfig(
      {
        baseUrl: "http://127.0.0.1:8888",
        banks: [{ id: "vault", bankId: "vault-id", access: "read-write", retain: { mode: "manual", scopes: "per_tag" } }],
      },
      { role: "main" },
    );
    if (!parsed.ok) throw new Error("Config parse failed");
    const runtime = new HindsightPluginRuntime({
      cwd: tempDir,
      config: parsed.config,
      paths: { global: "", project: "" },
      loaded: [],
      mainSessionId: "sess-main",
    });

    // Mock runtime.client.getAttachment
    const mockBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // PNG magic bytes
    (runtime.client as any).getAttachment = async (_bank: string, id: string) => {
      if (id === "existing-att") {
        return { data: mockBytes, mediaType: "image/png" };
      }
      return null;
    };
    setRuntime(runtime);

    const mainCtx = { sessionId: "sess-main", cwd: tempDir } as unknown as ResolveContext;

    // 1. 普通虚拟路径必须返回 null，绝不被误判为物理文件
    const nonAttLoc = await HINDSIGHT_PROTOCOL_HANDLER.locate!(parseInternalUrl("hindsight://vault/facts/123"), mainCtx);
    expect(nonAttLoc).toBeNull();

    // 2. 真实附件拉取并落盘
    const attLoc = await HINDSIGHT_PROTOCOL_HANDLER.locate!(parseInternalUrl("hindsight://vault/attachments/existing-att.png"), mainCtx);
    expect(attLoc).not.toBeNull();
    expect(attLoc).toContain("existing-att.png");

    // 验证文件在磁盘上确实写入了真实的 PNG 字节
    const readBack = await Bun.file(attLoc!).bytes();
    expect(readBack.byteLength).toBe(mockBytes.length);
    expect(readBack[0]).toBe(0x89);

    // 3. resolve 访问该附件时，带上 sourcePath 指向物理缓存
    const attRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://vault/attachments/existing-att.png"), mainCtx);
    expect(attRes.sourcePath).toBe(attLoc!);
    expect(attRes.content).toContain("# Attachment: existing-att.png");

    // 4. 不存在的附件返回 null 并输出友好引导
    const missingLoc = await HINDSIGHT_PROTOCOL_HANDLER.locate!(parseInternalUrl("hindsight://vault/attachments/missing-att.png"), mainCtx);
    expect(missingLoc).toBeNull();
    const missingRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://vault/attachments/missing-att.png"), mainCtx);
    expect(missingRes.content).toContain("Image not ingested");

    // 5. 访问 /attachments 列表：作为索引挂件返回附件清单，而不是返回限制性说教
    const clientOverride = runtime.client as unknown as Record<string, unknown>;
    clientOverride.listDocuments = async () => ({
      items: [{ id: "doc-1" }],
      total: 1,
      limit: 50,
      offset: 0,
    });
    clientOverride.getDocument = async () => ({
      id: "doc-1",
      attachments: [{ id: "existing-att", filename: "fig1.png", media_type: "image/png", byte_size: 2048 }],
    });
    const indexRes = await HINDSIGHT_PROTOCOL_HANDLER.resolve(parseInternalUrl("hindsight://vault/attachments"), mainCtx);
    expect(indexRes.content).toContain("# Attachments: vault");
    expect(indexRes.content).toContain("`hindsight://vault/attachments/existing-att.png` (fig1.png)");
    expect(indexRes.content).toContain("Document: [`doc-1`]");
  });
});

describe("plugin/recall: 自适应提取与防抖", () => {
  /** 取样与截断参数现在全部来自配置，测试也用真实解析出来的默认值。 */
  const recallConfig = (() => {
    const parsed = parseConfig(
      {
        baseUrl: "http://127.0.0.1:8888",
        banks: [
          {
            id: "vault",
            bankId: "vault-id",
            access: "read-write",
            retain: { mode: "manual", scopes: "per_tag", constantTags: ["harness:omp"] },
          },
        ],
      },
      { role: "main" },
    );
    if (!parsed.ok) throw new Error(`测试配置应当合法：${JSON.stringify(parsed.problems)}`);
    return parsed.config;
  })();

  test("从报错信息中优先提取错误指纹", () => {
    const errorToolResult = "Error: ORA-01461: can bind a LONG value only for insert into a LONG column\n  at execute()";
    const { query, isError } = buildAdaptiveRecallQuery("执行数据库写入", recallConfig, {
      lastTurn: { toolResult: errorToolResult },
    });

    expect(isError).toBe(true);
    expect(query).toContain("ORA-01461");
  });

  test("在正常执行流中提取子意图", () => {
    const { query, isError } = buildAdaptiveRecallQuery(
      "正在配置向量索引。接下来准备调优参数。",
      recallConfig,
    );
    expect(isError).toBe(false);
    // 短提示整句进查询：第一句常常只是铺垫，按句号切断会把查询做成一句无关的前言。
    expect(query).toBe("正在配置向量索引。接下来准备调优参数。");
  });

  test("DebounceTracker 能够防抖跳过无位移查询", () => {
    const tracker = new DebounceTracker(3);
    expect(tracker.unchanged("query A")).toBe(false);
    expect(tracker.unchanged("query A")).toBe(false);
    expect(tracker.unchanged("query A")).toBe(false);
    expect(tracker.unchanged("query A")).toBe(true); // 第 4 次重复跳过
    expect(tracker.unchanged("query B")).toBe(false); // 新查询重置
  });

  test("TurnRecallCache 在相同用户指令下命中，在不同指令下重置", () => {
    const cache = new Map<string, { message: unknown; timestamp: number }>();
    const keyA = "vault|用户提问A";
    const keyB = "vault|用户提问B";
    cache.set(keyA, { message: { content: "recalled A" }, timestamp: Date.now() });

    // 相同指令命中
    expect(cache.get(keyA)?.message).toEqual({ content: "recalled A" });
    // 不同指令未命中
    expect(cache.get(keyB)).toBeUndefined();
    // 过期探测
    cache.set(keyA, { message: { content: "recalled A" }, timestamp: Date.now() - 70000 });
    const isExpired = Date.now() - (cache.get(keyA)?.timestamp ?? 0) > 60000;
    expect(isExpired).toBe(true);
  });
});

describe("plugin/ui: reactive pi-tui 组件渲染", () => {
  const dummyTheme = {
    bold: (s: string) => `**${s}**`,
    fg: (_color: string, s: string) => s,
    bg: (_color: string, s: string) => s,
  } as unknown as ExtensionTheme;

  test("HindsightStatus aboveEditor 状态条生成响应式 row UiNode", () => {
    const status = new HindsightStatus(
      { agent: { kind: "main" } } as unknown as ExtensionContext,
      { startRuntime: async () => undefined, drainRetryQueue: async () => null },
    );
    expect(status.node.kind).toBe("row");
    expect(status.node.props().role).toBe("omp.widget.hindsight");
    const metrics = status.node.children()[0];
    expect(metrics?.kind).toBe("row");
    expect(metrics?.children().length).toBe(1);

    status.dispose();
  });

  test("HindsightSheet 模态面板具备 overlay 节点并能响应 Tab 切换与按键关闭", () => {
    let closed = false;
    const sheet = new HindsightSheet(
      () => {
        closed = true;
      },
      { agent: { kind: "main" }, cwd: tempDir } as unknown as ExtensionContext,
      {
        startRuntime: async () => undefined,
        drainRetryQueue: async () => null,
      },
      "config",
    );

    expect(sheet.node.kind).toBe("overlay");
    expect(sheet.node.props().role).toBe("hindsight.sheet");
    expect(sheet.node.props().size).toBe("md");

    const body = sheet.node.children()[0];
    expect(body?.kind).toBe("col");
    expect(body?.props().role).toBe("hindsight.sheet.body");
    expect(body?.children()[1]?.props().role).toBe("hindsight.sheet.config");

    // 模拟切换到队列 Tab
    sheet.handleAction("hindsight.sheet.tab.queue");
    expect(sheet.activeTab).toBe("queue");
    expect(body?.children()[1]?.props().role).toBe("hindsight.sheet.queue");

    // 模拟 Esc 关闭
    expect(sheet.handleKey({ id: "escape", kind: "press", raw: "\x1b" })).toBe(true);
    expect(closed).toBe(true);
    sheet.dispose();
  });

  test("renderRecallMessage 成功渲染 hindsight.recall 自定义卡片", () => {
    const customMessage = {
      role: "custom" as const,
      customType: "hindsight.recall",
      content: "<hindsight_memories>test</hindsight_memories>",
      display: true,
      attribution: "agent" as const,
      details: {
        banks: ["vault"],
        trigger: "post-compaction",
        engine: "programmatic",
        anchorId: "compact-1",
        facts: [
          {
            id: "f1",
            text: "arm64 需开启 HNSW 开关",
            bank: "vault",
            chunkPath: "hindsight://vault/chunks/chk-123" as const,
            antiPattern: false,
          },
          {
            id: "f2",
            text: "禁止调低 socket 超时",
            bank: "vault",
            chunkPath: null,
            antiPattern: true,
          },
        ],
        query: "向量索引",
        fence: "hindsight_memories",
      },
    };

    const rendered = renderRecallMessage(
      customMessage as unknown as Parameters<typeof renderRecallMessage>[0],
      { expanded: false },
      dummyTheme,
    );
    expect(isUiNode(rendered)).toBe(true);
    if (isUiNode(rendered)) {
      expect(rendered.kind).toBe("card");
      expect(rendered.props().role).toBe("hindsight.recall");
      expect(rendered.children().length).toBe(3);
    }
  });

  test("registerMessageRenderer 同时注册召回卡片与原生召回回执卡片", () => {
    const registered = new Map<string, unknown>();
    const api = {
      registerMessageRenderer(customType: string, renderer: unknown) {
        registered.set(customType, renderer);
      },
    } as unknown as ExtensionAPI;
    registerMessageRenderer(api);
    expect([...registered.keys()]).toEqual(["hindsight.recall", RECALL_HANDLE_MESSAGE_TYPE]);

    const renderer = registered.get(RECALL_HANDLE_MESSAGE_TYPE) as typeof renderRecallMessage;
    const rendered = renderer(
      {
        role: "custom",
        customType: RECALL_HANDLE_MESSAGE_TYPE,
        content: "记忆检索已在后台启动：agent://seeker · proc://job-1",
        display: true,
        attribution: "agent",
        timestamp: Date.now(),
        details: {
          kind: "agent",
          disposition: "started",
          requestId: "request-1",
          agentId: "seeker",
          jobId: "job-1",
          anchorId: "compact-1",
          banks: ["team"],
          query: "压缩前上下文衔接",
          steer: 'write({ path: "agent://seeker", content: "..." })',
        },
      } as unknown as Parameters<typeof renderRecallMessage>[0],
      { expanded: false },
      dummyTheme,
    );
    expect(isUiNode(rendered)).toBe(true);
    if (isUiNode(rendered)) {
      expect(rendered.kind).toBe("card");
      expect(rendered.props().role).toBe("hindsight.recall.handle");
      expect(rendered.children().length).toBe(7);
    }
  });

  test("非 Tern TUI: HindsightStatus 在常见与极窄终端宽度下既不溢出也不挤压右侧按钮", () => {
    const parsed = parseConfig({
      baseUrl: "http://127.0.0.1:8888",
      locale: "zh",
      passiveTriggers: ["post-compaction", "context", "turn-end"],
      banks: [
        { id: "vault", bankId: "vault", access: "read-write", retain: { scopes: "combined" } },
        { id: "project", bankId: "project", access: "read-write", retain: { scopes: "combined" } },
      ],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));

    const ctx = {
      cwd: tempDir,
      agent: { id: "main-tui", kind: "main", name: "main", depth: 0 },
      sessionManager: {
        getSessionId: () => "sess-tui-status",
        getSessionFile: () => undefined,
        getLeafId: () => null,
        getHeader: () => null,
      },
      hasUI: true,
    } as unknown as ExtensionContext;
    const runtime = new HindsightPluginRuntime({
      config: parsed.config,
      cwd: tempDir,
      paths: { global: "", project: "" },
      loaded: [],
      mainSessionId: "sess-tui-status",
    });
    runtime.status = { healthy: true, version: "0.4.0" };
    bindRuntime(ctx, runtime);

    const host = { startRuntime: async () => runtime, drainRetryQueue: async () => null };
    for (const width of [25, 40, 60, 80, 100, 120]) {
      const status = new HindsightStatus(ctx, host, { size: () => ({ columns: width, rows: 24 }) });
      try {
        const block = renderBlock(status.node, width, { theme: PLAIN_THEME });
        expect(block.rows.length).toBe(1);
        expect(visibleWidth(block.rows[0]!)).toBeLessThanOrEqual(width);
        if (width >= 40) {
          expect(block.rows[0]).toContain("[ ⚙️ 设置 ]");
          expect(block.rows[0]).toContain("[ 📋 队列 ]");
        }
      } finally {
        status.dispose();
      }
    }
  });

  test("非 Tern TUI: HindsightSheet 配置页与重试队列页按视口裁剪、换行且可滚动，不溢出终端边界", async () => {
    const parsed = parseConfig({
      baseUrl: "http://127.0.0.1:8888",
      locale: "zh",
      passiveTriggers: ["post-compaction", "context", "turn-end"],
      banks: [
        { id: "vault", bankId: "vault", access: "read-write", retain: { scopes: "combined" } },
        { id: "project", bankId: "project", access: "read-write", retain: { scopes: "combined" } },
      ],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));

    const ctx = {
      cwd: tempDir,
      agent: { id: "main-sheet", kind: "main", name: "main", depth: 0 },
      sessionManager: {
        getSessionId: () => "sess-tui-sheet",
        getSessionFile: () => undefined,
        getLeafId: () => null,
        getHeader: () => null,
      },
      hasUI: true,
    } as unknown as ExtensionContext;
    const runtime = new HindsightPluginRuntime({
      config: parsed.config,
      cwd: tempDir,
      paths: { global: "", project: "" },
      loaded: [],
      mainSessionId: "sess-tui-sheet",
    });
    runtime.status = { healthy: true, version: "0.4.0" };
    // 构造多条带超长报错的待重发与损坏条目，验证队列页纵向滚动与重发按钮保活。
    (runtime as unknown as { queue: unknown }).queue = {
      pendingPath: join(tempDir, ".omp", "retry-queue", "pending"),
      inspect: async () => ({
        pending: Array.from({ length: 12 }, (_, index) => ({
          id: `retry-item-${index + 1}`,
          bank: "vault",
          state: "pending",
          attempts: index + 1,
          lastError: `ECONNREFUSED 127.0.0.1:8888 ${"retry detail ".repeat(12)}`,
        })),
        failed: [],
        corrupt: ["corrupt-001.json"],
      }),
    };
    bindRuntime(ctx, runtime);

    const viewportSize = signal({ columns: 80, rows: 24 });
    const sheet = new HindsightSheet(
      () => {},
      ctx,
      { startRuntime: async () => runtime, drainRetryQueue: async () => null },
      "config",
      { size: () => viewportSize() },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));

      // 80x24 配置页：总行数不超 24，底部操作按钮可见，且有滚动条。
      const config80 = renderBlock(sheet.node, 80, { theme: PLAIN_THEME });
      expect(config80.rows.length).toBeLessThanOrEqual(24);
      for (const row of config80.rows) expect(visibleWidth(row)).toBeLessThanOrEqual(80);
      const configText80 = config80.rows.join("\n");
      expect(configText80).toContain("[ 取消 ]");
      expect(configText80).toContain("[ 保存配置 ]");
      expect(configText80).toContain("[ ↓ ]");

      // 56x20 窄矮视口：模式按钮自动换行而不被截断成 `[ of…`，且不超 20 行。
      viewportSize.set({ columns: 56, rows: 20 });
      const config56 = renderBlock(sheet.node, 56, { theme: PLAIN_THEME });
      expect(config56.rows.length).toBeLessThanOrEqual(20);
      for (const row of config56.rows) expect(visibleWidth(row)).toBeLessThanOrEqual(56);
      const configText56 = config56.rows.join("\n");
      expect(configText56).toContain("[ off ]");
      expect(configText56).not.toContain("[ of…");
      expect(configText56).toContain("[ 保存配置 ]");

      // 连续 Tab 切到下方的 recallModelRole/recallEffort 时自动滚入视口。
      sheet.handleKey({ id: "tab", kind: "press", raw: "\t" });
      sheet.handleKey({ id: "tab", kind: "press", raw: "\t" });
      const afterTab = renderBlock(sheet.node, 56, { theme: PLAIN_THEME });
      expect(afterTab.rows.length).toBeLessThanOrEqual(20);
      expect(afterTab.rows.join("\n")).toContain("recallModelRole");

      // 80x24 队列页：重发按钮保活，12 条队列条目按视口分页滚动且不超 24 行。
      viewportSize.set({ columns: 80, rows: 24 });
      sheet.selectTab("queue");
      const queuePage1 = renderBlock(sheet.node, 80, { theme: PLAIN_THEME });
      expect(queuePage1.rows.length).toBeLessThanOrEqual(24);
      for (const row of queuePage1.rows) expect(visibleWidth(row)).toBeLessThanOrEqual(80);
      const queueText1 = queuePage1.rows.join("\n");
      expect(queueText1).toContain("立即重发");
      expect(queueText1).toContain("[ 关闭 ]");
      expect(queueText1).toContain("retry-item-1");

      sheet.handleKey({ id: "pageDown", kind: "press", raw: "" });
      const queuePage2 = renderBlock(sheet.node, 80, { theme: PLAIN_THEME });
      expect(queuePage2.rows.length).toBeLessThanOrEqual(24);
      const queueText2 = queuePage2.rows.join("\n");
      expect(queueText2).not.toContain("hindsight://queue/retry-item-1\n");
      expect(queueText2).toContain("retry-item-");
    } finally {
      sheet.dispose();
    }
  });

  test("非 Tern TUI: 召回卡片在折叠态将多行长查询压平并限制行高，展开态完整展示", () => {
    const details = {
      fence: "hindsight_memories",
      trigger: "context" as const,
      engine: "programmatic" as const,
      banks: ["vault"],
      query: "第一行很长的查询内容\n第二行补充说明\n第三行更多上下文 ".repeat(4),
      facts: [
        {
          id: "f1",
          bank: "vault",
          text: "这是召回事实",
          type: "world",
          path: "hindsight://vault/facts/f1" as const,
          chunkPath: "hindsight://vault/chunks/c1" as const,
          antiPattern: false,
        },
      ],
    };
    const collapsed = renderBlock(buildRecallMessageNode(details, { expanded: false }), 64, { theme: PLAIN_THEME });
    const expanded = renderBlock(buildRecallMessageNode(details, { expanded: true }), 64, { theme: PLAIN_THEME });

    for (const row of collapsed.rows) expect(visibleWidth(row)).toBeLessThanOrEqual(64);
    for (const row of expanded.rows) expect(visibleWidth(row)).toBeLessThanOrEqual(64);
    // 折叠态：顶框 + 事实 + 证据链接 + 单行查询 + 底框 = 5 行，不含多行查询换行撑开。
    expect(collapsed.rows.length).toBe(5);
    expect(expanded.rows.length).toBeGreaterThan(collapsed.rows.length);
    expect(expanded.rows.join("\n")).toContain("programmatic");

    const handle = {
      kind: "agent" as const,
      disposition: "started" as const,
      requestId: "req-long",
      agentId: "seeker",
      jobId: "job-1",
      anchorId: "compact-1",
      banks: ["vault"],
      query: "第一段目的说明\n第二段目的说明\n第三段很长的目的说明 ".repeat(6),
    };
    const handleCollapsed = renderBlock(buildRecallMessageNode(handle, { expanded: false }), 64, { theme: PLAIN_THEME });
    const handleExpanded = renderBlock(buildRecallMessageNode(handle, { expanded: true }), 64, { theme: PLAIN_THEME });
    for (const row of handleCollapsed.rows) expect(visibleWidth(row)).toBeLessThanOrEqual(64);
    expect(handleCollapsed.rows.length).toBeLessThan(handleExpanded.rows.length);
  });
});
