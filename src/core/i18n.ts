/**
 * 插件的唯一 i18n 入口：目录合并、语言解析、会话级隔离与占位符插值。
 *
 * - 文案按层拆分在 `i18n/core.ts`、`i18n/plugin.ts`、`i18n/ui.ts`，这里只做合并。
 * - 语言来自显式设置 → 环境变量检测 → 英文兜底；`AsyncLocalStorage` 让同一进程内
 *   多个会话各自持有语言，异步回调读到的始终是发起它的那个会话的语言。
 * - 无外部依赖：检测规则、插值、目录查找全部走 Bun 自带能力。
 */

import { AsyncLocalStorage } from "node:async_hooks";

import { coreEn, coreZh } from "./i18n/core.ts";
import { pluginEn, pluginZh } from "./i18n/plugin.ts";
import { uiEn, uiZh } from "./i18n/ui.ts";
import type { Locale, LocaleSetting } from "./types.ts";

export type { Locale, LocaleSetting };

export const EN_MESSAGES = { ...coreEn, ...pluginEn, ...uiEn } as const;
export const ZH_MESSAGES = { ...coreZh, ...pluginZh, ...uiZh } as const;

export type MessageKey = keyof typeof EN_MESSAGES;
export type MessageParams = Readonly<Record<string, string | number>>;

const localeStorage = new AsyncLocalStorage<Locale>();

/** 进程级兜底：没有显式设置时按环境变量检测。 */
let defaultLocaleOverride: Locale | undefined;

/** 自动检测顺序：专用变量优先，其次 POSIX 本地化变量。 */
const LOCALE_ENV_VARS = ["OMP_HINDSIGHT_LOCALE", "LC_ALL", "LC_MESSAGES", "LANG"] as const;

/** 这些 tag 表示「未指定语言」，不能作为检测结果。 */
const NEUTRAL_TAGS: Readonly<Record<string, true>> = {
  "": true,
  auto: true,
  c: true,
  posix: true,
  "c.utf-8": true,
  "c.utf8": true,
};

/**
 * 把单个 locale tag 归一成受支持的语言。
 * 中立值（空、auto、C、POSIX）返回 undefined 表示「继续看下一个来源」。
 */
export function parseLocaleTag(raw: string | undefined): Locale | undefined {
  if (raw === undefined) return undefined;
  const tag = raw.trim().toLowerCase();
  if (NEUTRAL_TAGS[tag] === true) return undefined;
  return tag.startsWith("zh") ? "zh" : "en";
}

/** 显式设置优先；否则按环境变量顺序探测；最终兜底英文。 */
export function resolveLocale(
  setting?: LocaleSetting | string | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Locale {
  if (setting === "en" || setting === "zh") return setting;
  for (const name of LOCALE_ENV_VARS) {
    const detected = parseLocaleTag(env[name]);
    if (detected !== undefined) return detected;
  }
  return "en";
}

/** 当前异步上下文的语言；没有上下文时用进程级设置或环境检测。 */
export function currentLocale(): Locale {
  return localeStorage.getStore() ?? defaultLocaleOverride ?? resolveLocale("auto");
}

/** 设置进程级默认语言；`undefined` 清除设置并回到环境检测。 */
export function setLocale(locale: Locale | undefined): void {
  defaultLocaleOverride = locale;
}

/** 在给定的异步上下文中执行，覆盖期间所有同步与异步调用都读到该语言。 */
export function withLocale<T>(locale: Locale, fn: () => T): T {
  return localeStorage.run(locale, fn);
}

/** 单次扫描替换 `{key}`；没有对应参数时原样保留占位符。 */
export function formatMessage(template: string, params?: MessageParams): string {
  if (params === undefined) return template;
  return template.replace(/\{([^{}]+)\}/g, (placeholder, key: string) => {
    const value = params[key];
    return value === undefined ? placeholder : String(value);
  });
}

/** 查一条文案：显式语言 > 当前上下文语言 > 环境检测。 */
export function t(key: MessageKey, params?: MessageParams, locale?: Locale): string {
  const template: string = (locale ?? currentLocale()) === "zh" ? ZH_MESSAGES[key] : EN_MESSAGES[key];
  return formatMessage(template, params);
}

/** 绑定语言的翻译函数，适合跨模块传递而不必每次传 locale。 */
export function createTranslator(locale?: Locale): (key: MessageKey, params?: MessageParams) => string {
  return (key, params) => t(key, params, locale);
}
