/**
 * aboveEditor 常驻状态条：一行说清连接状态、记忆库与待重发条数，右侧是两个入口按钮。
 *
 * 与 reactive `@oh-my-pi/pi-tui` 统一：一份 `UiNode` 树由 Tern 原生渲染与终端 painter
 * 共用，状态轮询只写 signal，由框架按需重绘。
 */

import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { getOwner, nativeRendering, onCleanup, signal, type UiNode } from "@oh-my-pi/pi-tui";
import { resolveLocale, t, type Locale } from "../../core/i18n.ts";
import { probeRuntime, runtimeFor } from "../runtime.ts";
import {
  actionButton,
  buttonWidth,
  el,
  flattenInlineText,
  span,
  type TerminalViewport,
  textNode,
} from "./overlay-helpers.ts";
import { openHindsightSheet, type SheetHost } from "./sheet.ts";

const WIDGET_KEY = "hindsight";
const REFRESH_MS = 5_000;

/** UI 语言：优先用当前会话运行时的配置，没有运行时则按环境变量检测。 */
const uiLocale = (ctx?: ExtensionContext): Locale =>
  resolveLocale(ctx ? runtimeFor(ctx)?.config.locale : undefined);

const STATUS_LABEL_KEYS = {
  Connected: "ui.status.connected",
  Degraded: "ui.status.degraded",
  Unconfigured: "ui.status.unconfigured",
} as const;

const TRIGGER_LABEL_KEYS = {
  "post-compaction": "ui.status.trigger.postCompaction",
  context: "ui.status.trigger.context",
  "turn-end": "ui.status.trigger.turnEnd",
} as const;

type StatusLabel = keyof typeof STATUS_LABEL_KEYS;

interface StatusView {
  readonly label: StatusLabel;
  readonly tone: "success" | "warning";
  readonly banks: number;
  readonly names: string;
  readonly pending: number;
  readonly detail: string;
  readonly modes: string;
  readonly triggers: string;
  readonly rawTriggers: string;
}

export class HindsightStatus {
  readonly node: UiNode<"row">;
  #pending = 0;
  #timer: NodeJS.Timeout | undefined;
  #refreshing = false;
  #disposed = false;
  readonly #viewSignal;

  constructor(
    private readonly ctx: ExtensionContext,
    private readonly host: SheetHost,
    private readonly viewport?: TerminalViewport,
  ) {
    this.#viewSignal = signal<StatusView>(this.#snapshot());
    this.node = this.#buildNode();
    void this.#refresh();
    this.#timer = setInterval(() => void this.#refresh(), REFRESH_MS);
  }

  #snapshot(): StatusView {
    const locale = uiLocale(this.ctx);
    const runtime = runtimeFor(this.ctx);
    if (runtime === undefined) {
      return {
        label: "Unconfigured",
        tone: "warning",
        banks: 0,
        names: "—",
        pending: 0,
        detail: t("ui.status.detail.unconfigured", undefined, locale),
        modes: "—",
        triggers: "—",
        rawTriggers: "—",
      };
    }
    const status = runtime.status;
    const { routingMode, recallMode, passiveTriggers, passiveCadence } = runtime.config;
    // passiveCadence only applies to context/turn-end triggers; omit it for compaction-only or explicit-only setups.
    const usesCadence = passiveTriggers.includes("context") || passiveTriggers.includes("turn-end");
    const modes = usesCadence
      ? `${routingMode}/${recallMode}/${passiveCadence}`
      : `${routingMode}/${recallMode}`;
    const triggerLabels = passiveTriggers.map((trigger) => {
      const key = TRIGGER_LABEL_KEYS[trigger as keyof typeof TRIGGER_LABEL_KEYS];
      return key === undefined ? trigger : t(key, undefined, locale);
    });
    return {
      label: status.healthy ? "Connected" : "Degraded",
      tone: status.healthy ? "success" : "warning",
      banks: runtime.config.banks.length,
      names: runtime.config.banks.map((bank) => bank.id).join(", ") || "—",
      pending: this.#pending,
      detail: status.healthy
        ? (status.version ?? t("ui.status.connected", undefined, locale))
        : (status.error ?? t("ui.status.detail.notProbed", undefined, locale)),
      modes,
      triggers: triggerLabels.join(" / ") || t("ui.status.explicitOnly", undefined, locale),
      rawTriggers: passiveTriggers.join(", ") || t("ui.status.explicitOnly", undefined, locale),
    };
  }

  /**
   * 本地队列每轮都读；状态还是 Degraded 时顺带探一次 `/version`，
   * 容器晚于会话就绪也能自己翻回 Connected，不必重启会话。
   */
  async #refresh(): Promise<void> {
    if (this.#disposed || this.#refreshing) return;
    const before = JSON.stringify(this.#viewSignal.peek());
    this.#refreshing = true;
    try {
      const runtime = runtimeFor(this.ctx);
      if (runtime !== undefined && !runtime.status.healthy) await probeRuntime(runtime);
      const snapshot = runtime === undefined ? null : await runtime.queue.inspect();
      this.#pending = snapshot?.pending.length ?? 0;
    } catch {
      // 队列目录读不到不影响状态条：保持上一次的计数，下一轮再试。
      // 探测自己吞掉失败，所以走到这里只可能是本地读盘。
    } finally {
      this.#refreshing = false;
    }
    if (this.#disposed) return;
    const next = this.#snapshot();
    if (JSON.stringify(next) === before) return;
    this.#viewSignal.set(next);
  }

  handleAction(act: string): void {
    if (this.#disposed) return;
    if (act === "hindsight.status.config" || act === "hindsight.status.queue") {
      const tab = act === "hindsight.status.queue" ? "queue" : "config";
      void openHindsightSheet(this.ctx, this.host, tab);
    }
  }

  #buildNode(): UiNode<"row"> {
    const view = this.#viewSignal;
    const settingsLabel = () => t("ui.status.settings", undefined, uiLocale(this.ctx));
    const queueLabel = () => {
      const pending = view().pending;
      const locale = uiLocale(this.ctx);
      return pending > 0
        ? t("ui.status.queueBadge", { count: pending }, locale)
        : t("ui.status.queue", undefined, locale);
    };
    // pi-tui's `row` painter shrinks children right-to-left when overflow occurs. Keep `actions`
    // unshrunk so `metrics` truncates first, except on ultra-narrow viewports where buttons alone
    // would exceed the terminal width.
    const actionsShrink = () => {
      if (nativeRendering()) return 0;
      if (this.viewport === undefined) return 0;
      const cols = this.viewport.size().columns;
      const needed = buttonWidth(settingsLabel()) + 1 + buttonWidth(queueLabel()) + 1;
      return cols >= needed + 8 ? 0 : 1;
    };
    return el(
      "row",
      {
        role: "omp.widget.hindsight",
        justify: "between",
        align: "center",
        gap: () => (nativeRendering() ? "md" : "sm"),
        title: () => {
          const current = view();
          const locale = uiLocale(this.ctx);
          if (current.label === "Unconfigured") return current.detail;
          return t(
            "ui.status.tooltip",
            {
              detail: current.detail,
              names: current.names,
              modes: current.modes,
              triggers: current.rawTriggers,
              pending: current.pending,
            },
            locale,
          );
        },
        onAction: (act) => this.handleAction(act),
        children: [
          el(
            "row",
            {
              gap: "sm",
              align: "center",
              grow: 1,
              shrink: 1,
              children: [
                textNode(
                  () => {
                    const current = view();
                    const locale = uiLocale(this.ctx);
                    const spans = [
                      span("●", current.tone),
                      span(" Hindsight ", "strong"),
                      span(t(STATUS_LABEL_KEYS[current.label], undefined, locale), current.tone),
                    ];
                    if (current.label === "Unconfigured") return spans;
                    spans.push(
                      span(" · ", "dim"),
                      span(t("ui.status.banks", { count: current.banks }, locale), "muted"),
                      span(" · ", "dim"),
                      span(flattenInlineText(t("ui.status.modes", { modes: current.modes }, locale)), "muted"),
                      span(" · ", "dim"),
                      span(flattenInlineText(t("ui.status.passive", { triggers: current.triggers }, locale)), "dim"),
                    );
                    if (current.pending > 0) {
                      spans.push(
                        span(" · ", "dim"),
                        span(t("ui.status.retainQueue", { count: current.pending }, locale), "warning"),
                      );
                    }
                    return spans;
                  },
                  { truncate: "end", grow: 1, shrink: 1 },
                ),
              ],
            },
            "metrics",
          ),
          el(
            "row",
            {
              gap: "sm",
              align: "center",
              shrink: actionsShrink,
              children: [
                actionButton(
                  settingsLabel,
                  "hindsight.status.config",
                  {
                    title: () => t("ui.status.settingsTitle", undefined, uiLocale(this.ctx)),
                    onAction: () => this.handleAction("hindsight.status.config"),
                  },
                ),
                actionButton(
                  queueLabel,
                  "hindsight.status.queue",
                  {
                    tone: () => (view().pending > 0 ? "accent" : undefined),
                    title: () => t("ui.status.queueTitle", undefined, uiLocale(this.ctx)),
                    onAction: () => this.handleAction("hindsight.status.queue"),
                  },
                ),
              ],
            },
            "actions",
          ),
        ],

      },
      "status",
    );
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }
}

/** 挂上状态条；返回的清理函数同时停掉轮询与组件本身。 */
export function attachStatus(ctx: ExtensionContext, host: SheetHost): () => void {
  let component: HindsightStatus | undefined;
  ctx.ui.setWidget(
    WIDGET_KEY,
    (ui) => {
      component?.dispose();
      const status = new HindsightStatus(ctx, host, ui);
      component = status;
      if (getOwner()) onCleanup(() => status.dispose());
      return status.node;
    },
    { placement: "aboveEditor" },
  );
  return () => {
    ctx.ui.setWidget(WIDGET_KEY, undefined);
    component?.dispose();
    component = undefined;
  };
}
