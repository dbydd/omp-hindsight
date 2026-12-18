/**
 * 配置与队列 Sheet：`ctx.ui.custom` 的 overlay，Tern 侧以 `overlay` 节点画成居中玻璃板，
 * 普通终端由 pi-tui 终端后端直接绘制同一份节点树。
 *
 * 交互是鼠标优先：Tab 是 `tabs` 节点，字段点击即激活并可原地编辑，动作全是按钮。
 * 键盘提供等价回退（Esc 关闭、Tab 换字段、⌃↩ 保存）。
 */

import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import {
  getOwner,
  type JSXNode,
  type KeyEvent,
  nativeRendering,
  onCleanup,
  type PasteEvent,
  type Signal,
  signal,
  type TextEdit,
  type UiNode,
} from "@oh-my-pi/pi-tui";
import { CONFIG_KEYS, type PassiveTrigger } from "../../../ssot/spec.ts";
import { resolveLocale, t, type Locale, type LocaleSetting } from "../../core/i18n.ts";
import { buildPath } from "../../core/paths.ts";
import type { QueuedRetry, QueueRunReport, QueueSnapshot } from "../../core/queue.ts";
import type { HindsightConfig } from "../../core/types.ts";
import {
  loadConfig,
  runtimeFor,
  saveProjectConfig,
  type HindsightPluginRuntime,
} from "../runtime.ts";
import {
  actionBar,
  actionButton,
  applyLineEdit,
  buttonWidth,
  displayWidth,
  editLineKey,
  el,
  flattenInlineText,
  type LineValue,
  segmentedTabs,
  span,
  type TerminalViewport,
  textNode,
  wrappedLines,
} from "./overlay-helpers.ts";

/** overlay 的角色名：Tern 按它挑玻璃板的样式。 */
const SHEET_ROLE = "hindsight.sheet";
const TERMINAL_NOTICE_MAX_LINES = 2;
const TERMINAL_HINT_MAX_LINES = 2;
const TERMINAL_PATHS_MAX_LINES = 3;
const TERMINAL_ERROR_MAX_LINES = 2;

interface ScrollItem {
  readonly key: string;
  readonly rows: number;
  readonly node: JSXNode;
  readonly field?: TextFieldName;
}

interface ChoiceButtonSpec {
  readonly label: string;
  readonly node: JSXNode;
}

/**
 * 保存与重发都要动会话级运行时，而运行时归生命周期装配；这两件事由入口注入，
 * 免得 UI 反向依赖 lifecycle（依赖只允许 entry → adapter → core）。
 */
export interface SheetHost {
  /** 按磁盘配置重建运行时；配置缺失、非法或 enabled=false 时返回 undefined。 */
  startRuntime(ctx: ExtensionContext): Promise<HindsightPluginRuntime | undefined>;
  /** 立刻重放本地重试队列；运行时未装配时返回 null。 */
  drainRetryQueue(ctx: ExtensionContext): Promise<QueueRunReport | null>;
}

export type SheetTab = "config" | "queue";

const CONNECTION_FIELDS = ["baseUrl", "apiKeyEnvVar"] as const;
const SUBAGENT_FIELDS = ["recallModelRole", "recallEffort"] as const;

const FIELDS = [...CONNECTION_FIELDS, ...SUBAGENT_FIELDS, "recallBudget"] as const;
type FieldName = (typeof FIELDS)[number];

/** 有输入框的字段；`recallBudget` 用三个按钮选，不是文本。 */
const TEXT_FIELDS = [...CONNECTION_FIELDS, ...SUBAGENT_FIELDS] as const;
type TextFieldName = (typeof TEXT_FIELDS)[number];

const EFFORTS = ["lo", "med", "hi"] as const;

const BUDGETS = ["low", "mid", "high"] as const;
const BUDGET_LABEL_KEYS = {
  low: "ui.sheet.budget.low",
  mid: "ui.sheet.budget.mid",
  high: "ui.sheet.budget.high",
} as const;

const FIELD_SPEC_KEYS = {
  baseUrl: { label: "ui.sheet.field.baseUrl.label", hint: "ui.sheet.field.baseUrl.hint" },
  apiKeyEnvVar: { label: "ui.sheet.field.apiKeyEnvVar.label", hint: "ui.sheet.field.apiKeyEnvVar.hint" },
  recallModelRole: { label: "ui.sheet.field.recallModelRole.label", hint: "ui.sheet.field.recallModelRole.hint" },
  recallEffort: { label: "ui.sheet.field.recallEffort.label", hint: "ui.sheet.field.recallEffort.hint" },
  recallBudget: { label: "ui.sheet.field.recallBudget.label", hint: "ui.sheet.field.recallBudget.hint" },
} as const;

/** UI 语言：优先用当前会话运行时的配置，没有运行时则按环境变量检测。 */
const uiLocale = (ctx?: ExtensionContext): Locale =>
  resolveLocale(ctx ? runtimeFor(ctx)?.config.locale : undefined);

const defaultOf = (name: FieldName): string => String(CONFIG_KEYS[name]?.default ?? "");

function toLine(text: string): LineValue {
  return { text, cursor: text.length };
}

function initialTextFields(config: HindsightConfig | undefined): Record<TextFieldName, LineValue> {
  return {
    baseUrl: toLine(config?.baseUrl ?? defaultOf("baseUrl")),
    apiKeyEnvVar: toLine(config?.apiKeyEnvVar ?? defaultOf("apiKeyEnvVar")),
    recallModelRole: toLine(config?.recallModelRole ?? defaultOf("recallModelRole")),
    recallEffort: toLine(config?.recallEffort ?? ""),
  };
}

function isTextField(name: string): name is TextFieldName {
  return (TEXT_FIELDS as readonly string[]).includes(name);
}

/** 同一时刻只开一块板：挂件的两个按钮与命令都走这里。 */
let sheetOpen = false;

export async function openHindsightSheet(
  ctx: ExtensionContext,
  host: SheetHost,
  tab: SheetTab = "config",
): Promise<void> {
  if (sheetOpen || !ctx.hasUI) return;
  sheetOpen = true;
  try {
    await ctx.ui.custom<void>(
      (ui, _theme, _keybindings, done) => {
        const sheet = new HindsightSheet(() => done(), ctx, host, tab, ui);
        if (getOwner()) onCleanup(() => sheet.dispose());
        return sheet.node;
      },
      { overlay: true },
    );
  } catch (error) {
    ctx.ui.notify(t("ui.sheet.openFailed", { error: describeError(error) }, uiLocale(ctx)), "error");
  } finally {
    sheetOpen = false;
  }
}

interface NoticeState {
  readonly text: string;
  readonly tone: "success" | "warning" | "error";
}

export class HindsightSheet {
  readonly node: UiNode<"overlay">;

  readonly #tab;
  readonly #locale = signal<LocaleSetting>("auto");
  readonly #active = signal<TextFieldName>("baseUrl");
  readonly #fields;
  readonly #budget;
  readonly #routingMode = signal<string>(String(CONFIG_KEYS.routingMode?.default ?? "direct"));
  readonly #recallMode = signal<string>(String(CONFIG_KEYS.recallMode?.default ?? "subagent"));
  readonly #passiveTriggers = signal<readonly PassiveTrigger[]>([...(CONFIG_KEYS.passiveTriggers?.default ?? []) as readonly PassiveTrigger[]]);
  readonly #passiveCadence = signal<string>(String(CONFIG_KEYS.passiveCadence?.default ?? "every-turn"));
  readonly #retainNudge = signal<boolean>(CONFIG_KEYS.retainNudge?.default === true);
  readonly #queue = signal<QueueSnapshot | null>(null);
  readonly #saving = signal(false);
  readonly #draining = signal(false);
  readonly #notice = signal<NoticeState | undefined>(undefined);
  readonly #configScroll = signal(0);
  readonly #queueScroll = signal(0);
  #lastMaxScroll = 0;
  #lastVisibleStart = 0;
  #lastVisibleEnd = 0;
  #lastVisibleCount = 1;
  #lastWindowBudget = 0;
  #lastItemHeights: readonly number[] = [];
  #lastFieldIndices = new Map<TextFieldName, number>();
  #disposed = false;

  constructor(
    private readonly done: () => void,
    private readonly ctx: ExtensionContext,
    private readonly host: SheetHost,
    tab: SheetTab,
    private readonly viewport?: TerminalViewport,
  ) {
    const config = runtimeFor(this.ctx)?.config;
    this.#tab = signal<SheetTab>(tab);
    this.#locale.set(config?.locale ?? "auto");
    this.#fields = signal<Record<TextFieldName, LineValue>>(initialTextFields(config));
    this.#budget = signal<string>(config?.recallBudget ?? defaultOf("recallBudget"));
    this.#routingMode.set(config?.routingMode ?? String(CONFIG_KEYS.routingMode?.default));
    this.#recallMode.set(config?.recallMode ?? String(CONFIG_KEYS.recallMode?.default));
    this.#passiveTriggers.set(config?.passiveTriggers ?? [...(CONFIG_KEYS.passiveTriggers?.default ?? []) as readonly PassiveTrigger[]]);
    this.#passiveCadence.set(config?.passiveCadence ?? String(CONFIG_KEYS.passiveCadence?.default));
    this.#retainNudge.set(config?.retainNudge ?? CONFIG_KEYS.retainNudge?.default === true);
    this.node = this.#buildNode();
    void this.#load();
  }

  get activeTab(): SheetTab {
    return this.#tab.peek();
  }

  /** 当前预览语言：`auto` 跟随环境，`en`/`zh` 立刻改写整块 Sheet 的文案。 */
  #uiLocale(): Locale {
    return resolveLocale(this.#locale());
  }

  // ── 状态 ──────────────────────────────────────────────────

  async #load(): Promise<void> {
    const runtime = runtimeFor(this.ctx);
    if (runtime === undefined) {
      try {
        const discovery = await loadConfig(this.ctx.cwd, this.ctx.agent.name);
        if (!this.#disposed && discovery.status === "ok") this.#applyConfig(discovery.config);
      } catch {
        // 读不到磁盘配置就保留 CONFIG_KEYS 的默认值：表单仍然能填，保存会写出一份新的。
      }
    }
    if (this.#disposed) return;
    await this.#loadQueue();
  }

  #applyConfig(config: HindsightConfig): void {
    this.#fields.set(initialTextFields(config));
    this.#budget.set(config.recallBudget);
    this.#routingMode.set(config.routingMode);
    this.#recallMode.set(config.recallMode);
    this.#passiveTriggers.set(config.passiveTriggers);
    this.#passiveCadence.set(config.passiveCadence);
    this.#retainNudge.set(config.retainNudge);
  }

  async #loadQueue(): Promise<void> {
    const runtime = runtimeFor(this.ctx);
    if (runtime === undefined) {
      this.#queue.set(null);
      return;
    }
    try {
      const snapshot = await runtime.queue.inspect();
      if (!this.#disposed) this.#queue.set(snapshot);
    } catch (error) {
      if (!this.#disposed) {
        this.#notice.set({
          text: t("ui.sheet.queue.readFailed", { error: describeError(error) }, this.#uiLocale()),
          tone: "error",
        });
      }
    }
  }

  #fail(message: string): void {
    this.#notice.set({ text: message, tone: "error" });
  }

  #usesTurnCadence(mode = this.#recallMode(), triggers = this.#passiveTriggers()): boolean {
    return mode !== "off" && (triggers.includes("context") || triggers.includes("turn-end"));
  }

  #visibleTextFields(): readonly TextFieldName[] {
    return this.#recallMode.peek() === "subagent" ? TEXT_FIELDS : CONNECTION_FIELDS;
  }

  #syncActiveField(): void {
    const visible = this.#visibleTextFields();
    if (!visible.includes(this.#active.peek())) this.#active.set(visible[0]!);
  }

  #setFieldLine(name: TextFieldName, next: LineValue): void {
    const current = this.#fields.peek();
    if (current[name].text === next.text && current[name].cursor === next.cursor) return;
    this.#fields.set({ ...current, [name]: next });
  }

  #applyEdit(name: TextFieldName, edit: TextEdit): void {
    if (this.#disposed) return;
    const next = applyLineEdit(this.#fields.peek()[name], edit);
    if (next !== undefined) this.#setFieldLine(name, next);
  }

  // ── 动作 ──────────────────────────────────────────────────

  async #save(): Promise<void> {
    if (this.#saving.peek()) return;
    const locale = this.#uiLocale();
    const fields = this.#fields.peek();
    const baseUrl = fields.baseUrl.text.trim();
    if (baseUrl.length === 0) return this.#fail(t("ui.sheet.error.baseUrl", undefined, locale));
    const apiKeyEnvVar = fields.apiKeyEnvVar.text.trim();
    if (apiKeyEnvVar.length === 0) {
      return this.#fail(t("ui.sheet.error.apiKeyEnvVar", undefined, locale));
    }
    const recallMode = this.#recallMode.peek();
    const passiveTriggers = this.#passiveTriggers.peek();
    const usesSubagent = recallMode === "subagent";
    const usesTurnCadence = this.#usesTurnCadence(recallMode, passiveTriggers);

    const recallModelRole = fields.recallModelRole.text.trim();
    const recallEffort = fields.recallEffort.text.trim();
    if (usesSubagent) {
      if (recallModelRole.length === 0) {
        return this.#fail(t("ui.sheet.error.recallModelRole", undefined, locale));
      }
      if (recallEffort.length > 0 && !(EFFORTS as readonly string[]).includes(recallEffort)) {
        return this.#fail(t("ui.sheet.error.recallEffort", undefined, locale));
      }
    }
    const recallBudget = this.#budget.peek();
    if (recallMode !== "off" && !(BUDGETS as readonly string[]).includes(recallBudget)) {
      return this.#fail(t("ui.sheet.error.recallBudget", undefined, locale));
    }

    this.#saving.set(true);
    this.#notice.set(undefined);
    try {
      await saveProjectConfig(this.ctx.cwd, {
        baseUrl,
        apiKeyEnvVar,
        routingMode: this.#routingMode.peek(),
        recallMode,
        ...(recallMode === "off"
          ? {}
          : {
              recallBudget,
              passiveTriggers,
              ...(usesTurnCadence ? { passiveCadence: this.#passiveCadence.peek() } : {}),
            }),
        ...(usesSubagent
          ? {
              recallModelRole,
              ...(recallEffort.length === 0 ? {} : { recallEffort }),
            }
          : {}),
        retainNudge: this.#retainNudge.peek(),
        locale: this.#locale.peek(),
      });
      const runtime = await this.host.startRuntime(this.ctx);
      if (this.#disposed) return;
      this.#notice.set({
        text:
          runtime === undefined
            ? t("ui.sheet.save.runtimeMissing", undefined, locale)
            : t("ui.sheet.save.ok", undefined, locale),
        tone: runtime === undefined ? "warning" : "success",
      });
      await this.#loadQueue();
    } catch (error) {
      if (!this.#disposed) this.#fail(t("ui.sheet.save.failed", { error: describeError(error) }, locale));
    } finally {
      if (!this.#disposed) this.#saving.set(false);
    }
  }

  async #drain(): Promise<void> {
    if (this.#draining.peek()) return;
    const locale = this.#uiLocale();
    this.#draining.set(true);
    this.#notice.set(undefined);
    try {
      const report = await this.host.drainRetryQueue(this.ctx);
      if (this.#disposed) return;
      this.#notice.set({
        text:
          report === null
            ? t("ui.sheet.drain.noRuntime", undefined, locale)
            : t(
                "ui.sheet.drain.report",
                {
                  sent: report.sent.length,
                  queued: report.queued.length,
                  failed: report.failed.length,
                  corrupt: report.corrupt.length,
                },
                locale,
              ),
        tone: report === null || report.failed.length > 0 ? "warning" : "success",
      });
      await this.#loadQueue();
    } catch (error) {
      if (!this.#disposed) this.#fail(t("ui.sheet.drain.failed", { error: describeError(error) }, locale));
    } finally {
      if (!this.#disposed) this.#draining.set(false);
    }
  }

  #close(): void {
    if (this.#disposed) return;
    this.done();
  }

  selectTab(tab: SheetTab): void {
    if (this.#disposed) return;
    this.#tab.set(tab);
  }

  handleAction(act: string): void {
    if (this.#disposed) return;
    if (act === "hindsight.sheet.save") {
      void this.#save();
      return;
    }
    if (act === "hindsight.sheet.cancel" || act === "close") {
      this.#close();
      return;
    }
    if (act === "hindsight.sheet.drain") {
      void this.#drain();
      return;
    }
    if (act === "hindsight.sheet.tab.queue" || act === "hindsight.sheet.tab.config") {
      this.selectTab(act.endsWith(".queue") ? "queue" : "config");
      return;
    }
    if (act.startsWith("hindsight.sheet.mode.routing.")) {
      this.#routingMode.set(act.slice("hindsight.sheet.mode.routing.".length));
      return;
    }
    if (act.startsWith("hindsight.sheet.mode.recall.")) {
      this.#recallMode.set(act.slice("hindsight.sheet.mode.recall.".length));
      this.#syncActiveField();
      return;
    }
    if (act.startsWith("hindsight.sheet.mode.cadence.")) {
      this.#passiveCadence.set(act.slice("hindsight.sheet.mode.cadence.".length));
      return;
    }
    if (act.startsWith("hindsight.sheet.trigger.")) {
      const trigger = act.slice("hindsight.sheet.trigger.".length) as PassiveTrigger;
      const enabled = this.#passiveTriggers();
      this.#passiveTriggers.set(enabled.includes(trigger) ? enabled.filter((item) => item !== trigger) : [...enabled, trigger]);
      return;
    }
    if (act === "hindsight.sheet.retain-nudge") {
      this.#retainNudge.set(!this.#retainNudge());
      return;
    }
    if (act.startsWith("hindsight.sheet.locale.")) {
      const value = act.slice("hindsight.sheet.locale.".length);
      if (value === "auto" || value === "en" || value === "zh") this.#locale.set(value);
      return;
    }
    if (act.startsWith("hindsight.sheet.budget.")) {
      const value = act.slice("hindsight.sheet.budget.".length);
      if ((BUDGETS as readonly string[]).includes(value)) {
        this.#budget.set(value);
      }
      return;
    }
    if (act === "hindsight.sheet.scroll.up") {
      this.#scrollBy(-1);
      return;
    }
    if (act === "hindsight.sheet.scroll.down") {
      this.#scrollBy(1);
      return;
    }
    if (act.startsWith("hindsight.sheet.field.")) {
      const name = act.slice("hindsight.sheet.field.".length);
      if (isTextField(name) && this.#visibleTextFields().includes(name)) {
        this.#active.set(name);
        this.#ensureFieldVisible(name);
      }
    }
  }

  handleKey(key: KeyEvent): boolean {
    if (this.#disposed || key.kind === "release") return false;
    if (key.id === "escape") {
      this.#close();
      return true;
    }
    if (key.id === "ctrl+enter") {
      void this.#save();
      return true;
    }
    if (!nativeRendering() && (key.id === "up" || key.id === "down" || key.id === "pageUp" || key.id === "pageDown")) {
      const page = Math.max(1, this.#lastVisibleCount);
      if (key.id === "up") this.#scrollBy(-1);
      else if (key.id === "down") this.#scrollBy(1);
      else if (key.id === "pageUp") this.#scrollBy(-page);
      else this.#scrollBy(page);
      return true;
    }
    if (key.id === "tab" || key.id === "shift+tab") {
      if (this.#tab.peek() === "config") {
        const visible = this.#visibleTextFields();
        const step = key.id === "shift+tab" ? visible.length - 1 : 1;
        const current = this.#active.peek();
        const idx = Math.max(0, visible.indexOf(current));
        const next = visible[(idx + step) % visible.length];
        if (next !== undefined) {
          this.#active.set(next);
          this.#ensureFieldVisible(next);
        }
      } else {
        this.#tab.set("config");
      }
      return true;
    }
    if (this.#tab.peek() !== "config" || nativeRendering()) return false;
    const active = this.#active.peek();
    const edited = editLineKey(this.#fields.peek()[active], key);
    if (edited === undefined) return false;
    this.#setFieldLine(active, edited);
    return true;
  }

  #scrollSignal() {
    return this.#tab.peek() === "queue" ? this.#queueScroll : this.#configScroll;
  }

  #scrollBy(delta: number): void {
    const scroll = this.#scrollSignal();
    const current = Math.min(scroll.peek(), this.#lastMaxScroll);
    const next = Math.max(0, Math.min(this.#lastMaxScroll, current + delta));
    if (next !== scroll.peek()) scroll.set(next);
  }

  #ensureFieldVisible(name: TextFieldName): void {
    if (nativeRendering() || this.viewport === undefined) return;
    const idx = this.#lastFieldIndices.get(name);
    if (idx === undefined) return;
    if (idx < this.#lastVisibleStart) {
      this.#configScroll.set(idx);
      return;
    }
    const budget = this.#lastWindowBudget;
    if (budget <= 0) return;
    // The newly activated field expands from 1 row to label + input + up to 2 hint lines.
    const activeRows = Math.min(budget, Math.max(4, this.#lastItemHeights[idx] ?? 4));
    let usedFromStart = 0;
    for (let i = this.#lastVisibleStart; i < idx; i += 1) {
      usedFromStart += this.#lastItemHeights[i] ?? 1;
    }
    if (idx >= this.#lastVisibleEnd || usedFromStart + activeRows > budget) {
      let used = activeRows;
      let start = idx;
      while (start > 0 && used + (this.#lastItemHeights[start - 1] ?? 1) <= budget) {
        start -= 1;
        used += this.#lastItemHeights[start] ?? 1;
      }
      this.#configScroll.set(start);
    }
  }

  #terminalSize(): { readonly columns: number; readonly rows: number } | undefined {
    if (nativeRendering() || this.viewport === undefined) return undefined;
    return this.viewport.size();
  }

  #innerWidth(): number {
    const size = this.#terminalSize();
    return Math.max(16, (size?.columns ?? 80) - 4);
  }

  #gap(native: "xs" | "sm" | "md"): "none" | "xs" | "sm" | "md" {
    return nativeRendering() ? native : "none";
  }

  /** Available scrollable rows in plain TUI (`undefined` in Tern or when no viewport handle exists). */
  #bodyBudget(locale: Locale, innerWidth: number, tabFixedRows: number): number | undefined {
    const size = this.#terminalSize();
    if (size === undefined) return undefined;
    const configTab = t("ui.sheet.tab.config", undefined, locale);
    const queueTab = t("ui.sheet.tab.queue", undefined, locale);
    const tabsRows = displayWidth(configTab) + displayWidth(queueTab) + 6 <= innerWidth ? 1 : 2;
    const notice = this.#notice();
    const noticeRows =
      notice === undefined ? 0 : Math.min(TERMINAL_NOTICE_MAX_LINES, Math.max(1, wrappedLines(notice.text, innerWidth)));
    // Top border (1) + tabs + tabFixedRows + notice + footer (1) + bottom border (1).
    const chrome = 3 + tabsRows + tabFixedRows + noticeRows;
    return Math.max(1, size.rows - chrome);
  }

  #windowItems(
    items: readonly ScrollItem[],
    budget: number | undefined,
    scrollSignal: Signal<number>,
    locale: Locale,
    innerWidth: number,
  ): { readonly nodes: JSXNode[]; readonly scrollBar?: UiNode<"row"> } {
    this.#lastFieldIndices = new Map();
    for (let i = 0; i < items.length; i += 1) {
      const field = items[i]!.field;
      if (field !== undefined) this.#lastFieldIndices.set(field, i);
    }
    const heights = items.map((item) => Math.max(1, item.rows));
    this.#lastItemHeights = heights;

    const totalRows = heights.reduce((sum, h) => sum + h, 0);
    if (budget === undefined || items.length === 0 || totalRows <= budget) {
      this.#lastMaxScroll = 0;
      this.#lastVisibleStart = 0;
      this.#lastVisibleEnd = items.length;
      this.#lastVisibleCount = Math.max(1, items.length);
      this.#lastWindowBudget = budget ?? totalRows;
      return { nodes: items.map((item) => item.node) };
    }

    const showBar = budget >= 2;
    const windowBudget = showBar ? budget - 1 : budget;

    // Earliest start index whose suffix fits completely inside `windowBudget`.
    let suffix = 0;
    let maxStart = items.length - 1;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (suffix + heights[i]! > windowBudget) break;
      suffix += heights[i]!;
      maxStart = i;
    }

    const rawStart = scrollSignal();
    const start = Math.max(0, Math.min(rawStart, maxStart));
    let used = 0;
    let end = start;
    while (end < items.length) {
      const h = heights[end]!;
      if (end > start && used + h > windowBudget) break;
      used += h;
      end += 1;
    }

    this.#lastMaxScroll = maxStart;
    this.#lastVisibleStart = start;
    this.#lastVisibleEnd = end;
    this.#lastVisibleCount = Math.max(1, end - start);
    this.#lastWindowBudget = windowBudget;

    const nodes = items.slice(start, end).map((item) => item.node);
    if (!showBar) return { nodes };

    const upCols = buttonWidth("↑");
    const downCols = buttonWidth("↓");
    const buttonsShrink = innerWidth >= upCols + 1 + downCols + 1 + 8 ? 0 : 1;
    const scrollBar = el(
      "row",
      {
        gap: "sm",
        align: "center",
        justify: "between",
        role: `${SHEET_ROLE}.scroll`,
        children: [
          textNode(
            [
              span(
                t("ui.sheet.scroll.range", { from: start + 1, to: end, total: items.length }, locale),
                "dim",
              ),
            ],
            { truncate: "end", grow: 1, shrink: 1 },
          ),
          el(
            "row",
            {
              gap: "sm",
              align: "center",
              shrink: buttonsShrink,
              children: [
                actionButton("↑", "hindsight.sheet.scroll.up", {
                  disabled: () => start <= 0,
                  title: t("ui.sheet.scroll.upTitle", undefined, locale),
                  onAction: () => this.#scrollBy(-1),
                }),
                actionButton("↓", "hindsight.sheet.scroll.down", {
                  disabled: () => end >= items.length,
                  title: t("ui.sheet.scroll.downTitle", undefined, locale),
                  onAction: () => this.#scrollBy(1),
                }),
              ],
            },
            "scroll-actions",
          ),
        ],
      },
      "scroll",
    );
    return { nodes, scrollBar };
  }

  #buildChoiceRows(
    label: string | undefined,
    buttons: readonly ChoiceButtonSpec[],
    innerWidth: number,
    keyPrefix: string,
  ): { readonly nodes: UiNode<"row">[]; readonly rows: number } {
    if (nativeRendering()) {
      const children: JSXNode[] = [];
      if (label !== undefined) children.push(textNode([span(label, "muted")]));
      children.push(...buttons.map((button) => button.node));
      return {
        nodes: [el("row", { gap: "sm", align: "center", children }, keyPrefix)],
        rows: 1,
      };
    }
    const rows: UiNode<"row">[] = [];
    let current: JSXNode[] = [];
    let used = 0;
    let rowIndex = 0;
    if (label !== undefined) {
      const labelWidth = displayWidth(label);
      current.push(textNode([span(label, "muted")], { shrink: labelWidth < innerWidth ? 0 : 1 }));
      used = labelWidth;
    }
    for (const button of buttons) {
      const width = buttonWidth(button.label);
      const gap = current.length > 0 ? 1 : 0;
      if (current.length > 0 && used + gap + width > innerWidth) {
        rows.push(el("row", { gap: "sm", align: "center", children: current }, `${keyPrefix}.${rowIndex++}`));
        current = [];
        used = 0;
      }
      current.push(button.node);
      used += (current.length > 1 ? 1 : 0) + width;
    }
    if (current.length > 0) {
      rows.push(el("row", { gap: "sm", align: "center", children: current }, `${keyPrefix}.${rowIndex++}`));
    }
    return { nodes: rows, rows: rows.length };
  }

  handlePaste(paste: PasteEvent): boolean {
    if (this.#disposed || this.#tab.peek() !== "config" || nativeRendering()) return false;
    const singleLine = paste.text.replace(/\r?\n/g, " ");
    const active = this.#active.peek();
    const current = this.#fields.peek()[active];
    const nextText = `${current.text.slice(0, current.cursor)}${singleLine}${current.text.slice(current.cursor)}`;
    this.#setFieldLine(active, { text: nextText, cursor: current.cursor + singleLine.length });
    return true;
  }

  // ── 节点树 ──────────────────────────────────────────────────

  #buildNode(): UiNode<"overlay"> {
    const body = el(
      "col",
      {
        gap: () => this.#gap("md"),
        role: `${SHEET_ROLE}.body`,
        children: [
          () => {
            const locale = this.#uiLocale();
            return segmentedTabs(
              {
                items: [
                  { id: "config", label: t("ui.sheet.tab.config", undefined, locale) },
                  { id: "queue", label: t("ui.sheet.tab.queue", undefined, locale) },
                ],
                active: () => this.#tab(),
                onSelect: (item) => this.selectTab(item === "queue" ? "queue" : "config"),
              },
              "tabs",
            );
          },
          () => {
            const tab = this.#tab();
            this.#locale(); // 语言变化时整块内容随之重绘（实时预览）。
            return tab === "config" ? this.#buildConfig() : this.#buildQueue();
          },
          () => {
            const notice = this.#notice();
            if (notice === undefined) return null;
            return textNode(
              [span(notice.text, notice.tone)],
              nativeRendering() ? { wrap: "word" } : { wrap: "word", lines: TERMINAL_NOTICE_MAX_LINES },
            );
          },
          () => textNode([span(t("ui.sheet.footer", undefined, this.#uiLocale()), "dim")], { truncate: "end" }),
        ],
      },
      "body",
    );

    return el(
      "overlay",
      {
        anchor: "center",
        size: "md",
        modal: true,
        role: SHEET_ROLE,
        head: () => t("ui.sheet.title", undefined, this.#uiLocale()),
        onAction: (act) => this.handleAction(act),
        onKey: (key) => this.handleKey(key),
        onPaste: (paste) => this.handlePaste(paste),
        children: body,
      },
      "sheet",
    );
  }

  #buildConfig(): UiNode<"col"> {
    const locale = this.#uiLocale();
    const recallMode = this.#recallMode();
    const innerWidth = this.#innerWidth();
    const budget = this.#bodyBudget(locale, innerWidth, 1);
    const maxItemRows = budget === undefined ? undefined : Math.max(1, budget >= 2 ? budget - 1 : budget);
    const active = this.#active();
    const isTerm = !nativeRendering();

    const fieldItem = (name: TextFieldName): ScrollItem => {
      if (active === name) {
        const built = this.#buildActiveField(name, innerWidth, maxItemRows);
        return { key: `field.${name}`, rows: built.rows, node: built.node, field: name };
      }
      return { key: name, rows: 1, node: this.#buildFieldRow(name), field: name };
    };

    const introText = t("ui.sheet.configIntro", undefined, locale);
    const introCap = isTerm
      ? Math.max(1, Math.min(TERMINAL_HINT_MAX_LINES, maxItemRows ?? TERMINAL_HINT_MAX_LINES))
      : undefined;
    const introRows = isTerm
      ? Math.min(introCap!, Math.max(1, wrappedLines(introText, innerWidth)))
      : 1;

    const items: ScrollItem[] = [
      {
        key: "intro",
        rows: introRows,
        node: textNode([span(introText, "muted")], introCap === undefined ? { wrap: "word" } : { wrap: "word", lines: introCap }),
      },
      ...CONNECTION_FIELDS.map(fieldItem),
      ...this.#buildModeItems(innerWidth, maxItemRows),
    ];
    if (recallMode === "subagent") {
      items.push(...SUBAGENT_FIELDS.map(fieldItem));
    }
    if (recallMode !== "off") {
      items.push(this.#buildBudgetItem(innerWidth, maxItemRows));
    }
    items.push(this.#buildLocaleItem(innerWidth, maxItemRows));
    items.push(this.#buildPathsItem(innerWidth, maxItemRows));

    const windowed = this.#windowItems(items, budget, this.#configScroll, locale, innerWidth);
    const children: JSXNode[] = [...windowed.nodes];
    if (windowed.scrollBar !== undefined) children.push(windowed.scrollBar);
    children.push(
      actionBar([
        actionButton(t("ui.sheet.cancel", undefined, locale), "hindsight.sheet.cancel", {
          onAction: () => this.#close(),
        }),
        null,
        actionButton(t("ui.sheet.save", undefined, locale), "hindsight.sheet.save", {
          tone: "accent",
          busy: () => this.#saving(),
          disabled: () => (this.#saving() ? t("ui.sheet.saving", undefined, locale) : undefined),
          onAction: () => void this.#save(),
        }),
      ]),
    );
    return el("col", { gap: () => this.#gap("sm"), role: `${SHEET_ROLE}.config`, children }, "config");
  }

  #buildActiveField(
    name: TextFieldName,
    innerWidth: number,
    maxRows: number | undefined,
  ): { readonly node: UiNode<"col">; readonly rows: number } {
    const locale = this.#uiLocale();
    const spec = FIELD_SPEC_KEYS[name];
    const isTerm = !nativeRendering();
    const hintText = t(spec.hint, undefined, locale);
    const children: JSXNode[] = [];
    let rows = 0;

    if (!isTerm || maxRows === undefined || maxRows >= 2) {
      children.push(textNode([span(t(spec.label, undefined, locale), "strong")], { truncate: "end" }));
      rows += 1;
    }
    children.push(
      el(
        "input",
        {
          prompt: "> ",
          sendable: false,
          text: () => this.#fields()[name].text,
          cursor: () => this.#fields()[name].cursor,
          onEdit: (edit) => this.#applyEdit(name, edit),
        },
        `input.${name}`,
      ),
    );
    rows += 1;

    if (!isTerm || maxRows === undefined || maxRows >= 3) {
      const hintCap = isTerm
        ? Math.max(1, Math.min(TERMINAL_HINT_MAX_LINES, maxRows === undefined ? TERMINAL_HINT_MAX_LINES : maxRows - 2))
        : undefined;
      children.push(
        textNode([span(hintText, "dim")], hintCap === undefined ? { wrap: "word" } : { wrap: "word", lines: hintCap }),
      );
      rows += isTerm ? Math.min(hintCap!, Math.max(1, wrappedLines(hintText, innerWidth))) : 1;
    }

    return {
      node: el(
        "col",
        {
          gap: () => this.#gap("xs"),
          // In plain TUI, omp's built-in `omp.form.field` role painter injects unconditional blank
          // spacer rows and ignores `lines` caps; keep the role for Tern native styling only.
          role: () => (nativeRendering() ? "omp.form.field" : `${SHEET_ROLE}.field`),
          children,
        },
        `field.${name}`,
      ),
      rows,
    };
  }

  #buildFieldRow(name: TextFieldName): UiNode<"row"> {
    const locale = this.#uiLocale();
    const spec = FIELD_SPEC_KEYS[name];
    const label = t(spec.label, undefined, locale);
    return el(
      "row",
      {
        role: "omp.btn",
        actions: { click: `hindsight.sheet.field.${name}` },
        title: label,
        onAction: () => {
          this.#active.set(name);
          this.#ensureFieldVisible(name);
        },
        children: textNode(
          () => [
            span(label, "strong"),
            span(`: ${flattenInlineText(this.#fields()[name].text) || t("ui.sheet.empty", undefined, locale)}`, "muted"),
          ],
          { truncate: "end" },
        ),
      },
      name,
    );
  }

  #buildBudgetItem(innerWidth: number, maxRows: number | undefined): ScrollItem {
    const locale = this.#uiLocale();
    const isTerm = !nativeRendering();
    const spec = FIELD_SPEC_KEYS.recallBudget;
    const hintText = t(spec.hint, undefined, locale);
    const buttons: ChoiceButtonSpec[] = BUDGETS.map((value) => {
      const label = t(BUDGET_LABEL_KEYS[value], undefined, locale);
      return {
        label,
        node: actionButton(label, `hindsight.sheet.budget.${value}`, {
          tone: () => (this.#budget() === value ? "accent" : undefined),
          title: hintText,
          onAction: () => this.#budget.set(value),
        }),
      };
    });
    const choiceRows = this.#buildChoiceRows(undefined, buttons, innerWidth, "budget-choices");
    const children: JSXNode[] = [
      textNode(
        () => [span(t(spec.label, undefined, locale), "strong"), span(`: ${this.#budget()}`, "muted")],
        { truncate: "end" },
      ),
      ...choiceRows.nodes,
    ];
    let rows = 1 + choiceRows.rows;
    if (!isTerm || maxRows === undefined || maxRows > rows) {
      const hintCap = isTerm
        ? Math.max(1, Math.min(TERMINAL_HINT_MAX_LINES, maxRows === undefined ? TERMINAL_HINT_MAX_LINES : maxRows - rows))
        : undefined;
      children.push(
        textNode([span(hintText, "dim")], hintCap === undefined ? { wrap: "word" } : { wrap: "word", lines: hintCap }),
      );
      rows += isTerm ? Math.min(hintCap!, Math.max(1, wrappedLines(hintText, innerWidth))) : 1;
    }
    return {
      key: "budget",
      rows,
      node: el(
        "col",
        {
          gap: () => this.#gap("xs"),
          role: `${SHEET_ROLE}.budget`,
          children,
        },
        "budget",
      ),
    };
  }

  #buildModeItems(innerWidth: number, maxRows: number | undefined): ScrollItem[] {
    const locale = this.#uiLocale();
    const isTerm = !nativeRendering();
    const recallMode = this.#recallMode();
    const passiveTriggers = this.#passiveTriggers();
    const usesTurnCadence = this.#usesTurnCadence(recallMode, passiveTriggers);
    const choiceSpecs = (values: readonly string[], prefix: string, active: () => string): ChoiceButtonSpec[] =>
      values.map((value) => ({
        label: value,
        node: actionButton(value, `${prefix}.${value}`, {
          tone: () => (active() === value ? "accent" : undefined),
          onAction: () => this.handleAction(`${prefix}.${value}`),
        }),
      }));
    const triggers: PassiveTrigger[] = ["post-compaction", "context", "turn-end"];
    const hintKey = recallMode === "off"
      ? "ui.sheet.modes.hint.off"
      : usesTurnCadence
        ? "ui.sheet.modes.hint.turnBased"
        : passiveTriggers.includes("post-compaction")
          ? "ui.sheet.modes.hint.compactionOnly"
          : "ui.sheet.modes.hint.explicitOnly";

    const routing = this.#buildChoiceRows(
      t("ui.sheet.modes.routing", undefined, locale),
      choiceSpecs(["direct", "hybrid", "judge"], "hindsight.sheet.mode.routing", this.#routingMode),
      innerWidth,
      "routing",
    );
    const recall = this.#buildChoiceRows(
      t("ui.sheet.modes.recall", undefined, locale),
      choiceSpecs(["subagent", "programmatic", "judge", "off"], "hindsight.sheet.mode.recall", this.#recallMode),
      innerWidth,
      "recall",
    );
    const passive = recallMode !== "off"
      ? this.#buildChoiceRows(
          t("ui.sheet.modes.passive", undefined, locale),
          triggers.map((trigger) => ({
            label: trigger,
            node: actionButton(trigger, `hindsight.sheet.trigger.${trigger}`, {
              tone: () => (this.#passiveTriggers().includes(trigger) ? "accent" : undefined),
              onAction: () => this.handleAction(`hindsight.sheet.trigger.${trigger}`),
            }),
          })),
          innerWidth,
          "passive",
        )
      : undefined;
    const cadence = usesTurnCadence
      ? this.#buildChoiceRows(
          t("ui.sheet.modes.cadence", undefined, locale),
          choiceSpecs(["every-turn", "every-n-turns"], "hindsight.sheet.mode.cadence", this.#passiveCadence),
          innerWidth,
          "cadence",
        )
      : undefined;
    const nudgeBtn = actionButton(t("ui.sheet.modes.retainNudge", undefined, locale), "hindsight.sheet.retain-nudge", {
      tone: () => (this.#retainNudge() ? "accent" : undefined),
      onAction: () => this.handleAction("hindsight.sheet.retain-nudge"),
    });
    const hintText = t(hintKey, undefined, locale);
    const hintCap = isTerm
      ? Math.max(1, Math.min(TERMINAL_HINT_MAX_LINES, maxRows ?? TERMINAL_HINT_MAX_LINES))
      : undefined;
    const hintNode = textNode(
      [span(hintText, "dim")],
      hintCap === undefined ? { wrap: "word" } : { wrap: "word", lines: hintCap },
    );

    if (!isTerm) {
      const rows: JSXNode[] = [
        textNode([span(t("ui.sheet.modes.title", undefined, locale), "strong")], { truncate: "end" }),
        ...routing.nodes,
        ...recall.nodes,
        ...(passive?.nodes ?? []),
        ...(cadence?.nodes ?? []),
        nudgeBtn,
        hintNode,
      ];
      return [
        {
          key: "modes",
          rows: rows.length,
          node: el("col", { gap: "sm", role: `${SHEET_ROLE}.modes`, children: rows }, "modes"),
        },
      ];
    }

    // In plain TUI, emit fine-grained mode rows so narrow/short viewports scroll smoothly without losing controls.
    const items: ScrollItem[] = [
      {
        key: "modes.title",
        rows: 1,
        node: textNode([span(t("ui.sheet.modes.title", undefined, locale), "strong")], { truncate: "end" }, "modes.title"),
      },
      ...routing.nodes.map((node, i) => ({ key: `modes.routing.${i}`, rows: 1, node })),
      ...recall.nodes.map((node, i) => ({ key: `modes.recall.${i}`, rows: 1, node })),
    ];
    if (passive !== undefined) {
      items.push(...passive.nodes.map((node, i) => ({ key: `modes.passive.${i}`, rows: 1, node })));
    }
    if (cadence !== undefined) {
      items.push(...cadence.nodes.map((node, i) => ({ key: `modes.cadence.${i}`, rows: 1, node })));
    }
    items.push(
      { key: "modes.nudge", rows: 1, node: nudgeBtn },
      {
        key: "modes.hint",
        rows: Math.min(hintCap!, Math.max(1, wrappedLines(hintText, innerWidth))),
        node: hintNode,
      },
    );
    return items;
  }

  /** 语言选择：点击即改预览语言，保存时写回项目配置。 */
  #buildLocaleItem(innerWidth: number, maxRows: number | undefined): ScrollItem {
    const locale = this.#uiLocale();
    const isTerm = !nativeRendering();
    const setting = this.#locale();
    const hintText = t("ui.sheet.locale.hint", undefined, locale);
    const options: ReadonlyArray<{ readonly value: LocaleSetting; readonly tip: "ui.sheet.locale.autoTip" | "ui.sheet.locale.enTip" | "ui.sheet.locale.zhTip" }> = [
      { value: "auto", tip: "ui.sheet.locale.autoTip" },
      { value: "en", tip: "ui.sheet.locale.enTip" },
      { value: "zh", tip: "ui.sheet.locale.zhTip" },
    ];
    const choiceRows = this.#buildChoiceRows(
      undefined,
      options.map((option) => ({
        label: option.value,
        node: actionButton(option.value, `hindsight.sheet.locale.${option.value}`, {
          tone: () => (setting === option.value ? "accent" : undefined),
          title: t(option.tip, undefined, locale),
          onAction: () => this.#locale.set(option.value),
        }),
      })),
      innerWidth,
      "locale-choices",
    );
    const children: JSXNode[] = [
      textNode([span(t("ui.sheet.locale.title", undefined, locale), "strong")], { truncate: "end" }),
      ...choiceRows.nodes,
    ];
    let rows = 1 + choiceRows.rows;
    if (!isTerm || maxRows === undefined || maxRows > rows) {
      const hintCap = isTerm
        ? Math.max(1, Math.min(TERMINAL_HINT_MAX_LINES, maxRows === undefined ? TERMINAL_HINT_MAX_LINES : maxRows - rows))
        : undefined;
      children.push(
        textNode([span(hintText, "dim")], hintCap === undefined ? { wrap: "word" } : { wrap: "word", lines: hintCap }),
      );
      rows += isTerm ? Math.min(hintCap!, Math.max(1, wrappedLines(hintText, innerWidth))) : 1;
    }
    return {
      key: "locale",
      rows,
      node: el(
        "col",
        {
          gap: () => this.#gap("xs"),
          role: `${SHEET_ROLE}.locale`,
          children,
        },
        "locale",
      ),
    };
  }

  /** 只读门牌：让用户知道这些配置与记忆库在资源树里对应哪几条路径。 */
  #buildPathsItem(innerWidth: number, maxRows: number | undefined): ScrollItem {
    const locale = this.#uiLocale();
    const isTerm = !nativeRendering();
    const runtime = runtimeFor(this.ctx);
    const paths = ["hindsight://", "hindsight://plugin/config"];
    if (runtime !== undefined) {
      for (const bank of runtime.config.banks) paths.push(`hindsight://${bank.id}`);
    }
    const label = t("ui.sheet.paths", undefined, locale);
    const joined = ` ${paths.join("  ")}`;
    const cap = isTerm
      ? Math.max(1, Math.min(TERMINAL_PATHS_MAX_LINES, maxRows ?? TERMINAL_PATHS_MAX_LINES))
      : undefined;
    const rows = isTerm ? Math.min(cap!, Math.max(1, wrappedLines(`${label}${joined}`, innerWidth))) : 1;
    return {
      key: "paths",
      rows,
      node: textNode(
        [span(label, "muted"), span(joined, "mono dim")],
        cap === undefined ? { wrap: "word" } : { wrap: "word", lines: cap },
      ),
    };
  }

  #buildQueue(): UiNode<"col"> {
    const locale = this.#uiLocale();
    const runtime = runtimeFor(this.ctx);
    const innerWidth = this.#innerWidth();
    const budget = this.#bodyBudget(locale, innerWidth, 2);
    const maxItemRows = budget === undefined ? undefined : Math.max(1, budget >= 2 ? budget - 1 : budget);
    const resendLabel = () =>
      this.#draining()
        ? t("ui.sheet.queue.resending", undefined, locale)
        : t("ui.sheet.queue.resend", undefined, locale);
    const resendShrink = () => {
      if (nativeRendering()) return 0;
      const needed = buttonWidth(resendLabel(), "refresh") + 1;
      return innerWidth >= needed + 8 ? 0 : 1;
    };

    const items = this.#buildQueueItems(locale, innerWidth, maxItemRows);
    const windowed = this.#windowItems(items, budget, this.#queueScroll, locale, innerWidth);
    const children: JSXNode[] = [
      el("row", {
        gap: () => (nativeRendering() ? "md" : "sm"),
        align: "center",
        children: [
          textNode(
            [
              span(t("ui.sheet.queue.heading", undefined, locale), "muted"),
              span(` ${flattenInlineText(runtime?.queue.pendingPath ?? ".omp/retry-queue/pending")}`, "mono dim"),
            ],
            { truncate: "end", grow: 1, shrink: 1 },
          ),
          actionButton(
            resendLabel,
            "hindsight.sheet.drain",
            {
              icon: "refresh",
              busy: () => this.#draining(),
              disabled: () =>
                runtimeFor(this.ctx) === undefined
                  ? t("ui.sheet.queue.runtimeMissing", undefined, locale)
                  : this.#draining()
                    ? t("ui.sheet.queue.resending", undefined, locale)
                    : undefined,
              shrink: resendShrink,
              onAction: () => void this.#drain(),
            },
          ),
        ],
      }),
      ...windowed.nodes,
    ];
    if (windowed.scrollBar !== undefined) children.push(windowed.scrollBar);
    children.push(
      actionBar([null, actionButton(t("ui.sheet.close", undefined, locale), "hindsight.sheet.cancel", { onAction: () => this.#close() })]),
    );

    return el(
      "col",
      {
        gap: () => this.#gap("sm"),
        role: `${SHEET_ROLE}.queue`,
        children,
      },
      "queue",
    );
  }

  #buildQueueItems(locale: Locale, innerWidth: number, maxItemRows: number | undefined): ScrollItem[] {
    const isTerm = !nativeRendering();
    const snapshot = this.#queue();
    if (snapshot === null) {
      const text = t("ui.sheet.queue.noRuntime", undefined, locale);
      const cap = isTerm && maxItemRows !== undefined ? Math.max(1, maxItemRows) : undefined;
      return [
        {
          key: "queue.noRuntime",
          rows: isTerm ? Math.min(cap ?? Number.MAX_SAFE_INTEGER, Math.max(1, wrappedLines(text, innerWidth))) : 1,
          node: textNode([span(text, "warning")], cap === undefined ? { wrap: "word" } : { wrap: "word", lines: cap }),
        },
      ];
    }
    if (snapshot.pending.length === 0 && snapshot.failed.length === 0 && snapshot.corrupt.length === 0) {
      const emptyBody = t("ui.sheet.queue.emptyBody", undefined, locale);
      const children: JSXNode[] = [
        textNode([span(t("ui.sheet.queue.emptyTitle", undefined, locale), "strong")], { truncate: "end" }),
      ];
      let rows = 1;
      if (!isTerm || maxItemRows === undefined || maxItemRows >= 2) {
        const bodyCap = isTerm && maxItemRows !== undefined ? Math.max(1, maxItemRows - 1) : undefined;
        children.push(
          textNode([span(emptyBody, "muted")], bodyCap === undefined ? { wrap: "word" } : { wrap: "word", lines: bodyCap }),
        );
        rows += isTerm ? Math.min(bodyCap ?? Number.MAX_SAFE_INTEGER, Math.max(1, wrappedLines(emptyBody, innerWidth))) : 1;
      }
      return [
        {
          key: "queue.empty",
          rows,
          node: el("col", {
            gap: () => this.#gap("xs"),
            role: `${SHEET_ROLE}.queue.empty`,
            children,
          }),
        },
      ];
    }
    const items: ScrollItem[] = [];
    for (const entry of snapshot.pending) items.push(this.#buildQueueItem(entry, "pending", innerWidth, maxItemRows));
    if (snapshot.failed.length > 0) {
      items.push({
        key: "queue.failed.header",
        rows: 1,
        node: textNode([span(t("ui.sheet.queue.failedHeader", undefined, locale), "warning strong")], { truncate: "end" }),
      });
      for (const entry of snapshot.failed) items.push(this.#buildQueueItem(entry, "failed", innerWidth, maxItemRows));
    }
    if (snapshot.corrupt.length > 0) {
      items.push({
        key: "queue.corrupt.header",
        rows: 1,
        node: textNode([span(t("ui.sheet.queue.corruptHeader", undefined, locale), "warning strong")], { truncate: "end" }),
      });
      for (const name of snapshot.corrupt) {
        items.push({
          key: `queue.corrupt.${name}`,
          rows: 1,
          node: textNode([span(flattenInlineText(name), "mono")], { truncate: "middle" }),
        });
      }
    }
    return items;
  }

  #buildQueueItem(
    entry: QueuedRetry,
    section: "pending" | "failed",
    innerWidth: number,
    maxRows: number | undefined,
  ): ScrollItem {
    const locale = this.#uiLocale();
    const isTerm = !nativeRendering();
    const path = buildPath("queue/:id", { id: entry.id });
    const children: JSXNode[] = [
      textNode(
        [
          span(t("ui.sheet.queue.bank", { bank: entry.bank }, locale), "muted mono"),
          span(` · ${entry.state}`, "muted"),
          span(t("ui.sheet.queue.attempts", { count: entry.attempts }, locale), "muted"),
        ],
        { truncate: "end" },
      ),
    ];
    let rows = 1;
    if (!isTerm || maxRows === undefined || maxRows >= 2) {
      children.push(textNode([span(path, "link mono", { href: path })], { truncate: "end" }));
      rows += 1;
    }
    if (entry.lastError !== undefined && entry.lastError.length > 0 && (!isTerm || maxRows === undefined || maxRows >= 3)) {
      const errorText = flattenInlineText(entry.lastError);
      const errCap = isTerm
        ? Math.max(1, Math.min(TERMINAL_ERROR_MAX_LINES, maxRows === undefined ? TERMINAL_ERROR_MAX_LINES : maxRows - 2))
        : undefined;
      children.push(
        textNode([span(errorText, "warning")], errCap === undefined ? { wrap: "word" } : { wrap: "word", lines: errCap }),
      );
      rows += isTerm ? Math.min(errCap!, Math.max(1, wrappedLines(errorText, innerWidth))) : 1;
    }
    return {
      key: `${section}.${entry.id}`,
      rows,
      node: el("col", { gap: () => this.#gap("xs"), role: `${SHEET_ROLE}.queue.${section}`, children }, entry.id),
    };
  }

  dispose(): void {
    this.#disposed = true;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
