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
  editLineKey,
  el,
  type LineValue,
  segmentedTabs,
  span,
  textNode,
} from "./overlay-helpers.ts";

/** overlay 的角色名：Tern 按它挑玻璃板的样式。 */
const SHEET_ROLE = "hindsight.sheet";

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
      (_ui, _theme, _keybindings, done) => {
        const sheet = new HindsightSheet(() => done(), ctx, host, tab);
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
  #disposed = false;

  constructor(
    private readonly done: () => void,
    private readonly ctx: ExtensionContext,
    private readonly host: SheetHost,
    tab: SheetTab,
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
    if (act.startsWith("hindsight.sheet.field.")) {
      const name = act.slice("hindsight.sheet.field.".length);
      if (isTextField(name) && this.#visibleTextFields().includes(name)) this.#active.set(name);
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
    if (key.id === "tab" || key.id === "shift+tab") {
      if (this.#tab.peek() === "config") {
        const visible = this.#visibleTextFields();
        const step = key.id === "shift+tab" ? visible.length - 1 : 1;
        const current = this.#active.peek();
        const idx = Math.max(0, visible.indexOf(current));
        const next = visible[(idx + step) % visible.length];
        if (next !== undefined) this.#active.set(next);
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
        gap: "md",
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
            return notice === undefined ? null : textNode([span(notice.text, notice.tone)], { wrap: "word" });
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
        head: t("ui.sheet.title", undefined, this.#uiLocale()),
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
    const renderField = (name: TextFieldName): JSXNode => () =>
      this.#active() === name ? this.#buildActiveField(name) : this.#buildFieldRow(name);
    const children: JSXNode[] = [
      textNode([span(t("ui.sheet.configIntro", undefined, locale), "muted")], { wrap: "word" }),
      ...CONNECTION_FIELDS.map(renderField),
      this.#buildModes(),
    ];
    if (recallMode === "subagent") {
      children.push(...SUBAGENT_FIELDS.map(renderField));
    }

    if (recallMode !== "off") {
      children.push(this.#buildBudget());
    }
    children.push(this.#buildLocale());
    children.push(this.#buildPaths());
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
    return el("col", { gap: "sm", role: `${SHEET_ROLE}.config`, children }, "config");
  }

  #buildActiveField(name: TextFieldName): UiNode<"col"> {
    const locale = this.#uiLocale();
    const spec = FIELD_SPEC_KEYS[name];
    return el(
      "col",
      {
        gap: "xs",
        role: "omp.form.field",
        children: [
          textNode([span(t(spec.label, undefined, locale), "strong")], { truncate: "end" }),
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
          textNode([span(t(spec.hint, undefined, locale), "dim")], { wrap: "word" }),
        ],
      },
      `field.${name}`,
    );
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
        onAction: () => this.#active.set(name),
        children: textNode(
          () => [span(label, "strong"), span(`: ${this.#fields()[name].text || t("ui.sheet.empty", undefined, locale)}`, "muted")],
          { truncate: "end" },
        ),
      },
      name,
    );
  }

  #buildBudget(): UiNode<"col"> {
    const locale = this.#uiLocale();
    const spec = FIELD_SPEC_KEYS.recallBudget;
    const buttons = BUDGETS.map((value) =>
      actionButton(t(BUDGET_LABEL_KEYS[value], undefined, locale), `hindsight.sheet.budget.${value}`, {
        tone: () => (this.#budget() === value ? "accent" : undefined),
        title: t(spec.hint, undefined, locale),
        onAction: () => this.#budget.set(value),
      }),
    );
    return el(
      "col",
      {
        gap: "xs",
        role: `${SHEET_ROLE}.budget`,
        children: [
          textNode(
            () => [span(t(spec.label, undefined, locale), "strong"), span(`: ${this.#budget()}`, "muted")],
            { truncate: "end" },
          ),
          el("row", { gap: "sm", align: "center", children: buttons }),
          textNode([span(t(spec.hint, undefined, locale), "dim")], { wrap: "word" }),
        ],
      },
      "budget",
    );
  }

  #buildModes(): UiNode<"col"> {
    const locale = this.#uiLocale();
    const recallMode = this.#recallMode();
    const passiveTriggers = this.#passiveTriggers();
    const usesTurnCadence = this.#usesTurnCadence(recallMode, passiveTriggers);
    const choices = (values: readonly string[], prefix: string, active: () => string) => values.map((value) =>
      actionButton(value, `${prefix}.${value}`, {
        tone: () => active() === value ? "accent" : undefined,
        onAction: () => this.handleAction(`${prefix}.${value}`),
      }),
    );
    const triggers: PassiveTrigger[] = ["post-compaction", "context", "turn-end"];
    const hintKey = recallMode === "off"
      ? "ui.sheet.modes.hint.off"
      : usesTurnCadence
        ? "ui.sheet.modes.hint.turnBased"
        : passiveTriggers.includes("post-compaction")
          ? "ui.sheet.modes.hint.compactionOnly"
          : "ui.sheet.modes.hint.explicitOnly";
    const rows: JSXNode[] = [
      textNode([span(t("ui.sheet.modes.title", undefined, locale), "strong")], { truncate: "end" }),
      el("row", { gap: "sm", children: [textNode([span(t("ui.sheet.modes.routing", undefined, locale), "muted")]), ...choices(["direct", "hybrid", "judge"], "hindsight.sheet.mode.routing", this.#routingMode)] }),
      el("row", { gap: "sm", children: [textNode([span(t("ui.sheet.modes.recall", undefined, locale), "muted")]), ...choices(["subagent", "programmatic", "judge", "off"], "hindsight.sheet.mode.recall", this.#recallMode)] }),
    ];
    if (recallMode !== "off") {
      rows.push(
        el("row", { gap: "sm", children: [textNode([span(t("ui.sheet.modes.passive", undefined, locale), "muted")]), ...triggers.map((trigger) => actionButton(trigger, `hindsight.sheet.trigger.${trigger}`, {
          tone: () => this.#passiveTriggers().includes(trigger) ? "accent" : undefined,
          onAction: () => this.handleAction(`hindsight.sheet.trigger.${trigger}`),
        }))] }),
      );
    }
    if (usesTurnCadence) {
      rows.push(
        el("row", { gap: "sm", children: [textNode([span(t("ui.sheet.modes.cadence", undefined, locale), "muted")]), ...choices(["every-turn", "every-n-turns"], "hindsight.sheet.mode.cadence", this.#passiveCadence)] }),
      );
    }
    rows.push(
      actionButton(t("ui.sheet.modes.retainNudge", undefined, locale), "hindsight.sheet.retain-nudge", {
        tone: () => this.#retainNudge() ? "accent" : undefined,
        onAction: () => this.handleAction("hindsight.sheet.retain-nudge"),
      }),
      textNode([span(t(hintKey, undefined, locale), "dim")], { wrap: "word" }),
    );
    return el("col", { gap: "sm", role: `${SHEET_ROLE}.modes`, children: rows }, "modes");
  }

  /** 语言选择：点击即改预览语言，保存时写回项目配置。 */
  #buildLocale(): UiNode<"col"> {
    const locale = this.#uiLocale();
    const setting = this.#locale();
    const options: ReadonlyArray<{ readonly value: LocaleSetting; readonly tip: "ui.sheet.locale.autoTip" | "ui.sheet.locale.enTip" | "ui.sheet.locale.zhTip" }> = [
      { value: "auto", tip: "ui.sheet.locale.autoTip" },
      { value: "en", tip: "ui.sheet.locale.enTip" },
      { value: "zh", tip: "ui.sheet.locale.zhTip" },
    ];
    return el(
      "col",
      {
        gap: "xs",
        role: `${SHEET_ROLE}.locale`,
        children: [
          textNode([span(t("ui.sheet.locale.title", undefined, locale), "strong")], { truncate: "end" }),
          el(
            "row",
            {
              gap: "sm",
              align: "center",
              children: options.map((option) =>
                actionButton(option.value, `hindsight.sheet.locale.${option.value}`, {
                  tone: () => (setting === option.value ? "accent" : undefined),
                  title: t(option.tip, undefined, locale),
                  onAction: () => this.#locale.set(option.value),
                }),
              ),
            },
          ),
          textNode([span(t("ui.sheet.locale.hint", undefined, locale), "dim")], { wrap: "word" }),
        ],
      },
      "locale",
    );
  }

  /** 只读门牌：让用户知道这些配置与记忆库在资源树里对应哪几条路径。 */
  #buildPaths(): UiNode<"text"> {
    const locale = this.#uiLocale();
    const runtime = runtimeFor(this.ctx);
    const paths = ["hindsight://", "hindsight://plugin/config"];
    if (runtime !== undefined) {
      for (const bank of runtime.config.banks) paths.push(`hindsight://${bank.id}`);
    }
    return textNode([span(t("ui.sheet.paths", undefined, locale), "muted"), span(` ${paths.join("  ")}`, "mono dim")], {
      wrap: "word",
    });
  }

  #buildQueue(): UiNode<"col"> {
    const locale = this.#uiLocale();
    const runtime = runtimeFor(this.ctx);
    return el(
      "col",
      {
        gap: "sm",
        role: `${SHEET_ROLE}.queue`,
        children: [
          el("row", {
            gap: "md",
            align: "center",
            children: [
              textNode(
                [
                  span(t("ui.sheet.queue.heading", undefined, locale), "muted"),
                  span(` ${runtime?.queue.pendingPath ?? ".omp/retry-queue/pending"}`, "mono dim"),
                ],
                { truncate: "end", grow: 1 },
              ),
              actionButton(
                () =>
                  this.#draining()
                    ? t("ui.sheet.queue.resending", undefined, locale)
                    : t("ui.sheet.queue.resend", undefined, locale),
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
                  onAction: () => void this.#drain(),
                },
              ),
            ],
          }),
          () => this.#buildQueueBody(),
          actionBar([null, actionButton(t("ui.sheet.close", undefined, locale), "hindsight.sheet.cancel", { onAction: () => this.#close() })]),
        ],
      },
      "queue",
    );
  }

  #buildQueueBody(): JSXNode {
    const locale = this.#uiLocale();
    const snapshot = this.#queue();
    if (snapshot === null) {
      return textNode(
        [span(t("ui.sheet.queue.noRuntime", undefined, locale), "warning")],
        { wrap: "word" },
      );
    }
    if (snapshot.pending.length === 0 && snapshot.failed.length === 0 && snapshot.corrupt.length === 0) {
      return el("col", {
        gap: "xs",
        role: `${SHEET_ROLE}.queue.empty`,
        children: [
          textNode([span(t("ui.sheet.queue.emptyTitle", undefined, locale), "strong")]),
          textNode([span(t("ui.sheet.queue.emptyBody", undefined, locale), "muted")], { wrap: "word" }),
        ],
      });
    }
    const items: JSXNode[] = [];
    for (const entry of snapshot.pending) items.push(this.#buildQueueItem(entry, "pending"));
    if (snapshot.failed.length > 0) {
      items.push(textNode([span(t("ui.sheet.queue.failedHeader", undefined, locale), "warning strong")]));
      for (const entry of snapshot.failed) items.push(this.#buildQueueItem(entry, "failed"));
    }
    if (snapshot.corrupt.length > 0) {
      items.push(textNode([span(t("ui.sheet.queue.corruptHeader", undefined, locale), "warning strong")]));
      for (const name of snapshot.corrupt) {
        items.push(textNode([span(name, "mono")], { truncate: "middle" }));
      }
    }
    return items;
  }

  #buildQueueItem(entry: QueuedRetry, section: "pending" | "failed"): UiNode<"col"> {
    const locale = this.#uiLocale();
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
      textNode([span(path, "link mono", { href: path })], { truncate: "end" }),
    ];
    if (entry.lastError !== undefined && entry.lastError.length > 0) {
      children.push(textNode([span(entry.lastError, "warning")], { wrap: "word" }));
    }
    return el("col", { gap: "xs", role: `${SHEET_ROLE}.queue.${section}`, children }, entry.id);
  }

  dispose(): void {
    this.#disposed = true;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
