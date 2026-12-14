/**
 * i18n 契约：目录对称性、源码零散中文、语言解析优先级、异步上下文隔离，
 * 以及 core / plugin / UI 三层全链路的中英双语输出。
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@oh-my-pi/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { read } from "@oh-my-pi/pi-tui";
import { parseConfig } from "../src/core/config.ts";
import { planToolInput, planningPolicy } from "../src/core/direct.ts";
import {
  EN_MESSAGES,
  ZH_MESSAGES,
  currentLocale,
  parseLocaleTag,
  resolveLocale,
  withLocale,
} from "../src/core/i18n.ts";
import { renderRecallList } from "../src/core/render.ts";
import type { HindsightConfig, HindsightToolInput } from "../src/core/types.ts";
import { buildRecallTaskPrompt } from "../src/plugin/recall-host.ts";
import { createRecallService } from "../src/plugin/recall-service.ts";
import { HindsightPluginRuntime, bindRuntime, setRuntime, stopRuntime } from "../src/plugin/runtime.ts";
import { buildRecallMessageNode } from "../src/plugin/ui/message.ts";
import { HindsightSheet } from "../src/plugin/ui/sheet.ts";
import { HindsightStatus } from "../src/plugin/ui/status.ts";
import { readHindsightResource } from "../src/plugin/url.ts";

const HAN = /[\u4e00-\u9fff]/;

/** 输入侧 NLP 解析器：匹配的是用户原话，不是输出文案，允许出现汉字。 */
const HAN_INPUT_PARSERS = new Set([
  "src/core/decomposer.ts",
  "src/core/rank.ts",
  "src/core/payload.ts",
  "src/core/slots.ts",
  "src/core/direct.ts",
  "src/plugin/lifecycle.ts",
]);

function bankSpec(id = "vault"): Record<string, unknown> {
  return {
    id,
    bankId: `${id}-id`,
    access: "read-write",
    recall: { enabled: true, maxTokens: 1200 },
    retain: { mode: "manual", scopes: "per_tag" },
  };
}

function parseOk(raw: Record<string, unknown>, options: Parameters<typeof parseConfig>[1] = { role: "main" }): HindsightConfig {
  const parsed = parseConfig({ baseUrl: "http://127.0.0.1:9", banks: [bankSpec()], ...raw }, options);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.config;
}

function placeholders(template: string): string[] {
  return [...template.matchAll(/\{([A-Za-z_][A-Za-z0-9_.]*)\}/g)].map((match) => match[1]!).sort();
}


/** 收集一棵 UiNode / JSX 树里的全部可见文本。 */
function nodeText(node: unknown): string {
  if (node === null || node === undefined) return "";
  if (typeof node === "function") return nodeText((node as () => unknown)());
  if (Array.isArray(node)) return node.map(nodeText).join(" ");
  if (typeof node !== "object") return "";
  const candidate = node as {
    props?: () => Record<string, unknown>;
    children?: () => unknown;
  };
  if (typeof candidate.props !== "function") return "";
  const props = candidate.props();
  const parts: string[] = [];
  const collectSpans = (value: unknown): string => {
    if (typeof value === "string") return value;
    const resolved: unknown = read(value as never);
    if (typeof resolved === "string") return resolved;
    if (!Array.isArray(resolved)) return "";
    return resolved
      .map((span: unknown) => (span !== null && typeof span === "object" && "t" in span ? String((span as { t: unknown }).t) : String(span)))
      .join("");
  };
  parts.push(collectSpans(props.head));
  if (typeof props.label === "string") parts.push(props.label);
  parts.push(collectSpans(props.spans));
  if (typeof candidate.children === "function") {
    try {
      parts.push(nodeText(candidate.children()));
    } catch {
      // 响应式节点在缺少 owner 时可能取不到子节点；文本部分已足够判断语言。
    }
  }
  return parts.join(" ");
}

// ─────────────────────────────────────────────────────────────
// 目录
// ─────────────────────────────────────────────────────────────

describe("i18n catalogs", () => {
  test("zh 与 en 的键一一对应，且没有空文案", () => {
    const enKeys = Object.keys(EN_MESSAGES);
    const zhKeys = Object.keys(ZH_MESSAGES);
    expect(zhKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(700);
    for (const key of enKeys) {
      const en = (EN_MESSAGES as Record<string, string>)[key]!;
      const zh = (ZH_MESSAGES as Record<string, string>)[key]!;
      expect(typeof en).toBe("string");
      expect(typeof zh).toBe("string");
      expect(en.trim().length).toBeGreaterThan(0);
      expect(zh.trim().length).toBeGreaterThan(0);
    }
  });

  test("同一条文案在中英两侧使用完全相同的占位符集合", () => {
    const mismatched: string[] = [];
    for (const key of Object.keys(EN_MESSAGES) as Array<keyof typeof EN_MESSAGES>) {
      const en = placeholders(EN_MESSAGES[key]);
      const zh = placeholders(ZH_MESSAGES[key] as string);
      if (JSON.stringify(en) !== JSON.stringify(zh)) mismatched.push(`${String(key)}: ${en.join(",")} ≠ ${zh.join(",")}`);
    }
    expect(mismatched).toEqual([]);
  });

  test("源码里的汉字只出现在显式允许的输入解析器里", async () => {
    const offenders: string[] = [];
    const seenAllowed = new Set<string>();
    for await (const file of new Bun.Glob("src/**/*.ts").scan(".")) {
      if (file.startsWith("src/core/i18n")) continue;
      const code = new Bun.Transpiler({ loader: "ts" }).transformSync(await Bun.file(file).text());
      const hits = code.split("\n").filter((line) => HAN.test(line));
      if (hits.length === 0) continue;
      if (!HAN_INPUT_PARSERS.has(file)) {
        offenders.push(`${file}: ${hits.length} line(s) with Han characters`);
      } else {
        seenAllowed.add(file);
      }
    }
    expect(offenders).toEqual([]);
    expect([...seenAllowed].sort()).toEqual([...HAN_INPUT_PARSERS].sort());
  });
});

// ─────────────────────────────────────────────────────────────
// 语言解析
// ─────────────────────────────────────────────────────────────

describe("locale resolution", () => {
  test("parseLocaleTag 归一中文变体，并把中立环境标记当作未指定", () => {
    expect(parseLocaleTag("zh_CN.UTF-8")).toBe("zh");
    expect(parseLocaleTag("zh-TW")).toBe("zh");
    expect(parseLocaleTag("zh-Hans")).toBe("zh");
    expect(parseLocaleTag("en_US.UTF-8")).toBe("en");
    expect(parseLocaleTag("fr_FR.UTF-8")).toBe("en");
    for (const neutral of [undefined, "", "auto", "C", "POSIX", "C.UTF-8", "c.utf8"]) {
      expect(parseLocaleTag(neutral)).toBeUndefined();
    }
  });

  test("显式设置优先于环境，环境按 OMP_HINDSIGHT_LOCALE > LC_ALL > LC_MESSAGES > LANG 解析", () => {
    expect(resolveLocale("zh", { LC_ALL: "en_US.UTF-8" })).toBe("zh");
    expect(resolveLocale("en", { OMP_HINDSIGHT_LOCALE: "zh_CN.UTF-8" })).toBe("en");
    expect(resolveLocale("auto", { OMP_HINDSIGHT_LOCALE: "zh_CN.UTF-8", LC_ALL: "en_US.UTF-8" })).toBe("zh");
    expect(resolveLocale("auto", { LC_ALL: "C", LC_MESSAGES: "zh_CN.UTF-8" })).toBe("zh");
    expect(resolveLocale("auto", { LC_MESSAGES: "C.UTF-8", LANG: "zh_TW.UTF-8" })).toBe("zh");
    expect(resolveLocale("auto", { LANG: "en_US.UTF-8" })).toBe("en");
    expect(resolveLocale("auto", {})).toBe("en");
    expect(resolveLocale(undefined, {})).toBe("en");
  });

  test("异步任务之间不串语言，嵌套作用域结束后恢复外层语言", async () => {
    const seen: Record<"en" | "zh", string[]> = { en: [], zh: [] };
    await Promise.all([
      withLocale("en", async () => {
        for (let i = 0; i < 3; i += 1) {
          await Promise.resolve();
          seen.en.push(currentLocale());
        }
        expect(withLocale("zh", () => currentLocale())).toBe("zh");
        expect(currentLocale()).toBe("en");
      }),
      withLocale("zh", async () => {
        for (let i = 0; i < 3; i += 1) {
          await Promise.resolve();
          seen.zh.push(currentLocale());
        }
      }),
    ]);
    expect(seen.en).toEqual(["en", "en", "en"]);
    expect(seen.zh).toEqual(["zh", "zh", "zh"]);
  });
});

// ─────────────────────────────────────────────────────────────
// core：配置、规划、渲染
// ─────────────────────────────────────────────────────────────

describe("core bilingual output", () => {
  test("parseConfig 的校验错误跟随显式 locale（raw 配置与 options.locale）", () => {
    const broken = { baseUrl: 42, banks: [bankSpec()] };
    const zhRaw = parseConfig({ locale: "zh", ...broken }, { role: "main" });
    expect(zhRaw.ok).toBe(false);
    if (!zhRaw.ok) expect(zhRaw.problems.some((problem) => problem.message.includes("类型必须是 string"))).toBe(true);

    const zhOption = parseConfig(broken, { role: "main", locale: "zh" });
    expect(zhOption.ok).toBe(false);
    if (!zhOption.ok) expect(zhOption.problems.some((problem) => problem.message.includes("类型必须是 string"))).toBe(true);

    const enOption = parseConfig({ locale: "zh", ...broken }, { role: "main", locale: "en" });
    expect(enOption.ok).toBe(false);
    if (!enOption.ok) expect(enOption.problems.some((problem) => problem.message.includes("Type must be string"))).toBe(true);

    expect(parseOk({ locale: "zh" }).locale).toBe("zh");
  });

  test("planToolInput 的直接提示按当前语言生成", () => {
    const config = parseOk({});
    const policy = planningPolicy(config, false);
    const input = { action: "not.a.real.action" } as unknown as HindsightToolInput;
    const en = planToolInput(input, "direct", policy);
    expect(en.kind).toBe("hint");
    if (en.kind === "hint") expect(en.hint.diagnosis).toContain("Unknown action");
    const zh = withLocale("zh", () => planToolInput(input, "direct", policy));
    expect(zh.kind).toBe("hint");
    if (zh.kind === "hint") expect(zh.hint.diagnosis).toContain("未知的 action");
  });

  test("renderRecall 的标题与表头随语言变化", () => {
    const input = {
      bank: "vault",
      query: "why two passes",
      note: "relevance ranked",
      items: [],
      total: 0,
      offset: 0,
      limit: 20,
      selfUrl: "hindsight://vault/recall?query=why",
      nextUrl: null,
      prevUrl: null,
    };
    expect(withLocale("en", () => renderRecallList(input))).toContain("# Recall: why two passes");
    expect(withLocale("zh", () => renderRecallList(input))).toContain("# 召回：why two passes");
  });
});

describe("url bilingual output", () => {
  let root: string;
  afterEach(() => {
    stopRuntime();
  });
  test("readHindsightResource 根视图与 plugin/config 跟随运行时语言", async () => {
    root = await mkdtemp(join(tmpdir(), "hs-i18n-url-"));
    try {
      const build = (locale: "en" | "zh") => {
        const config = parseOk({ locale });
        return new HindsightPluginRuntime({
          cwd: root,
          config,
          paths: { global: "", project: "" },
          loaded: [],
          mainSessionId: "sess-main",
        });
      };

      setRuntime(build("en"));
      const enRoot = (await readHindsightResource("hindsight://", { sessionId: "sess-main", cwd: root } as never)).content;
      const enConfig = (await readHindsightResource("hindsight://plugin/config", { sessionId: "sess-main", cwd: root } as never)).content;
      expect(enRoot).toContain("# Hindsight resource tree");
      expect(enConfig).toContain("# Plugin config");
      stopRuntime();

      setRuntime(build("zh"));
      const zhRoot = (await readHindsightResource("hindsight://", { sessionId: "sess-main", cwd: root } as never)).content;
      const zhConfig = (await readHindsightResource("hindsight://plugin/config", { sessionId: "sess-main", cwd: root } as never)).content;
      expect(zhRoot).toContain("# Hindsight 资源树");
      expect(zhConfig).toContain("# 插件配置");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// ─────────────────────────────────────────────────────────────
// plugin：任务提示、召回回执、原生 UI
// ─────────────────────────────────────────────────────────────

describe("plugin bilingual output", () => {
  const banks = parseOk({}).banks;
  const request = { trigger: "explicit" as const, query: "why two passes", banks, anchorId: null };

  test("buildRecallTaskPrompt 的角色说明与任务行跟随语言", () => {
    const en = withLocale("en", () => buildRecallTaskPrompt(request, banks, "MainA", [], true));
    const zh = withLocale("zh", () => buildRecallTaskPrompt(request, banks, "MainA", [], true));
    expect(en).toContain("You are the Hindsight memory retrieval subagent");
    expect(en).toContain("Task (explicit): why two passes");
    expect(zh).toContain("你是 Hindsight 记忆检索子代理");
    expect(zh).toContain("任务（explicit）：why two passes");
  });

  test("RecallService 的后台回执使用运行时会话语言", async () => {
    for (const locale of ["en", "zh"] as const) {
      const harness = await makeRecallHarness(locale);
      try {
        const service = createRecallService(harness.pi, async () => ({ kind: "inline", engine: "programmatic", reached: [], failed: [] }));
        const dispatch = await service.request(harness.ctx, harness.runtime, {
          trigger: "post-compaction",
          query: "",
          banks: harness.runtime.config.banks,
          anchorId: `anchor-${locale}`,
        });
        expect(dispatch).toMatchObject({ kind: "agent" });
        expect(harness.sent).toHaveLength(0);
        await harness.emit("session_compact");
        expect(harness.sent).toHaveLength(1);
        const content = String(harness.sent[0]!.message.content);
        expect(content).toContain(locale === "en" ? "Memory recall started in the background" : "记忆检索已在后台启动");
        expect(content).toContain(locale === "en" ? "Purpose:" : "目的：");
      } finally {
        await harness.cleanup();
      }
    }
  });

  test("HindsightStatus 状态条与 HindsightSheet 文案随配置语言与 locale 动作实时切换", async () => {
    const root = await mkdtemp(join(tmpdir(), "hs-i18n-ui-"));
    const saved = process.env.OMP_HINDSIGHT_LOCALE;
    try {
      const ctx = fakeExtensionContext(root, "sess-ui");
      const runtime = new HindsightPluginRuntime({
        cwd: root,
        config: parseOk({ locale: "zh" }),
        paths: { global: "", project: "" },
        loaded: [],
        mainSessionId: "sess-ui",
      });
      runtime.status = { healthy: true, version: "1.2.3" };
      bindRuntime(ctx, runtime);

      const host = { startRuntime: async () => undefined, drainRetryQueue: async () => null };
      const status = new HindsightStatus(ctx, host);
      try {
        expect(nodeText(status.node)).toContain("已连接");
      } finally {
        status.dispose();
      }

      let closed = false;
      const sheet = new HindsightSheet(() => { closed = true; }, ctx, host, "config");
      try {
        const render = () => nodeText(sheet.node.children());
        expect(render()).toContain("保存后会写入项目配置 .omp/omp-hindsight.json");

        sheet.handleAction("hindsight.sheet.locale.en");
        expect(render()).toContain("Saving writes the project's .omp/omp-hindsight.json");

        sheet.handleAction("hindsight.sheet.locale.zh");
        expect(render()).toContain("保存后会写入项目配置 .omp/omp-hindsight.json");

        process.env.OMP_HINDSIGHT_LOCALE = "zh";
        sheet.handleAction("hindsight.sheet.locale.auto");
        expect(render()).toContain("保存后会写入项目配置 .omp/omp-hindsight.json");

        // Default subagent + post-compaction: shows subagent fields, hides cadence, uses bank root paths (not /stats).
        expect(render()).toContain("recallModelRole");
        expect(render()).toContain("recallEffort");
        expect(render()).toContain("被动：");
        expect(render()).not.toContain("频率：");
        expect(render()).toContain("平时由 Agent 主动召回");
        expect(render()).toContain("hindsight://plugin/config");
        expect(render()).not.toContain("/stats");

        // Enabling context trigger reveals cadence controls; disabling hides them again.
        sheet.handleAction("hindsight.sheet.trigger.context");
        expect(render()).toContain("频率：");
        expect(render()).toContain("已开启按轮自动召回");
        sheet.handleAction("hindsight.sheet.trigger.context");
        expect(render()).not.toContain("频率：");

        // Programmatic recall hides subagent-only model/effort fields but keeps budget and passive triggers.
        sheet.handleAction("hindsight.sheet.mode.recall.programmatic");
        expect(render()).not.toContain("recallModelRole");
        expect(render()).not.toContain("recallEffort");
        expect(render()).toContain("recallBudget");
        expect(render()).toContain("被动：");

        // Recall off hides subagent fields, budget, passive triggers, and cadence.
        sheet.handleAction("hindsight.sheet.mode.recall.off");
        expect(render()).not.toContain("recallModelRole");
        expect(render()).not.toContain("recallBudget");
        expect(render()).not.toContain("被动：");
        expect(render()).not.toContain("频率：");
        expect(render()).toContain("已关闭召回");
        expect(closed).toBe(false);
      } finally {
        sheet.dispose();
        if (saved === undefined) delete process.env.OMP_HINDSIGHT_LOCALE;
        else process.env.OMP_HINDSIGHT_LOCALE = saved;
      }
    } finally {
      stopRuntime();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("buildRecallMessageNode 的召回卡片跟随当前异步语言", () => {
    const details = {
      kind: "agent" as const,
      disposition: "started" as const,
      requestId: "req-1",
      agentId: "HindsightRecall_1",
      anchorId: null,
    };
    const en = withLocale("en", () => nodeText(buildRecallMessageNode(details)));
    const zh = withLocale("zh", () => nodeText(buildRecallMessageNode(details)));
    expect(en).toContain("Hindsight recall");
    expect(en).toContain("Started");
    expect(zh).toContain("Hindsight 召回");
    expect(zh).toContain("已启动");
  });
});

// ─────────────────────────────────────────────────────────────
// 召回回执夹具
// ─────────────────────────────────────────────────────────────

function fakeExtensionContext(cwd: string, sessionId: string): ExtensionContext {
  return {
    cwd,
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionFile: () => undefined,
      getHeader: () => undefined,
    },
    agent: { kind: "main", id: "Main-i18n", name: "main", depth: 0 },
  } as unknown as ExtensionContext;
}

interface RecallHarness {
  readonly ctx: ExtensionContext;
  readonly runtime: HindsightPluginRuntime;
  readonly pi: ExtensionAPI;
  readonly sent: Array<{ message: { content: unknown }; options: unknown }>;
  emit(event: string, payload?: unknown): Promise<void>;
  cleanup(): Promise<void>;
}

async function makeRecallHarness(locale: "en" | "zh"): Promise<RecallHarness> {
  const root = await mkdtemp(join(tmpdir(), "hs-i18n-recall-"));
  const cwd = join(root, "cwd");
  const sessions = join(root, "sessions");
  await Promise.all([mkdir(cwd), mkdir(sessions)]);
  const sm = SessionManager.create(cwd, sessions, undefined, { sessionId: `sess-${locale}` });
  sm.appendMessage({ role: "user", content: "investigate index migration", timestamp: 1 });
  const file = sm.getSessionFile()!;
  const config = parseOk(
    { locale, recallMode: "subagent" },
    { role: "main" },
  );
  const runtime = new HindsightPluginRuntime({
    config,
    cwd,
    paths: { global: "", project: "" },
    loaded: [],
    mainSessionId: `sess-${locale}`,
    sessionFile: file,
    agentId: "Main-i18n",
  });
  const task = {
    name: "task",
    label: "task",
    description: "task",
    parameters: {},
    execute: async () => ({
      content: [{ type: "text", text: "started" }],
      details: { async: { type: "task", jobId: "job-1" }, progress: [{ id: "HindsightRecall_1" }] },
    }),
  } as unknown as AgentTool;
  const api = {
    sessionManager: sm,
    settings: Settings.isolated(),
    asyncJobManager: {},
    getPlanModeState: () => undefined,
    getToolForEvalBridge: (name: string) => (name === "task" ? task : undefined),
    getToolByName: () => undefined,
  } as unknown as AgentSession;
  const ctx = {
    cwd,
    sessionManager: sm,
    agent: { kind: "main", id: "Main-i18n", name: "main", depth: 0 },
  } as unknown as ExtensionContext;
  AgentRegistry.global().register({
    id: "Main-i18n",
    displayName: "Main-i18n",
    kind: "main",
    session: api,
    sessionFile: file,
  });
  bindRuntime(ctx, runtime);
  const sent: RecallHarness["sent"] = [];
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const pi = {
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    sendMessage(message: unknown, options: unknown) {
      sent.push({ message: message as RecallHarness["sent"][number]["message"], options });
    },
    logger: { warn() {}, error() {}, info() {}, debug() {} },
  } as unknown as ExtensionAPI;
  return {
    ctx,
    runtime,
    pi,
    sent,
    async emit(event: string, payload: unknown = {}) {
      for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
    },
    async cleanup() {
      for (const handler of handlers.get("session_shutdown") ?? []) await handler({}, ctx);
      stopRuntime();
      AgentRegistry.resetGlobalForTests();
      await rm(root, { recursive: true, force: true });
    },
  };
}

afterAll(() => {
  stopRuntime();
  AgentRegistry.resetGlobalForTests();
});
