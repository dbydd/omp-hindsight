/**
 * aboveEditor 常驻状态条：一行说清连接状态、记忆库与待重发条数，右侧是两个入口按钮。
 *
 * 与 reactive `@oh-my-pi/pi-tui` 统一：一份 `UiNode` 树由 Tern 原生渲染与终端 painter
 * 共用，状态轮询只写 signal，由框架按需重绘。
 */

import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { getOwner, onCleanup, signal, type UiNode } from "@oh-my-pi/pi-tui";
import { probeRuntime, runtimeFor } from "../runtime.ts";
import { actionButton, el, span, textNode } from "./overlay-helpers.ts";
import { openHindsightSheet, type SheetHost } from "./sheet.ts";

const WIDGET_KEY = "hindsight";
const REFRESH_MS = 5_000;

interface StatusView {
  readonly label: "Connected" | "Degraded" | "Unconfigured";
  readonly tone: "success" | "warning";
  readonly banks: number;
  readonly names: string;
  readonly pending: number;
  readonly detail: string;
  readonly modes: string;
  readonly triggers: string;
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
  ) {
    this.#viewSignal = signal<StatusView>(this.#snapshot());
    this.node = this.#buildNode();
    void this.#refresh();
    this.#timer = setInterval(() => void this.#refresh(), REFRESH_MS);
  }

  #snapshot(): StatusView {
    const runtime = runtimeFor(this.ctx);
    if (runtime === undefined) {
      return {
        label: "Unconfigured",
        tone: "warning",
        banks: 0,
        names: "—",
        pending: 0,
        detail: "两份配置都不存在，或运行时尚未装配",
        modes: "—",
        triggers: "—",
      };
    }
    const status = runtime.status;
    return {
      label: status.healthy ? "Connected" : "Degraded",
      tone: status.healthy ? "success" : "warning",
      banks: runtime.config.banks.length,
      names: runtime.config.banks.map((bank) => bank.id).join(", ") || "—",
      pending: this.#pending,
      detail: status.healthy ? (status.version ?? "") : (status.error ?? "尚未探测"),
      modes: `${runtime.config.routingMode} / ${runtime.config.recallMode} / ${runtime.config.passiveCadence}`,
      triggers: runtime.config.passiveTriggers.join(", ") || "explicit-only",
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
    return el(
      "row",
      {
        role: "omp.widget.hindsight",
        justify: "between",
        align: "center",
        gap: "md",
        title: () => {
          const detail = view().detail;
          return detail.length > 0 ? detail : undefined;
        },
        onAction: (act) => this.handleAction(act),
        children: [
          el(
            "row",
            {
              gap: "md",
              align: "center",
              children: [
                textNode(
                  () => {
                    const current = view();
                    return [span("●", current.tone), span(" Hindsight", "strong"), span(`: ${current.label}`, current.tone)];
                  },
                  { truncate: "end" },
                ),
                textNode(
                  () => {
                    const current = view();
                    return [span(`Banks: ${current.banks}`, "muted"), span(` (${current.names})`, "dim")];
                  },
                  { truncate: "end" },
                ),
                textNode(
                  () => {
                    const current = view();
                    return [span(`Retain Queue: ${current.pending}`, current.pending > 0 ? "warning" : "muted")];
                  },
                  { truncate: "end" },
                ),
                textNode(
                  () => {
                    const current = view();
                    return [span(`Modes: ${current.modes}`, "muted"), span(` · Passive: ${current.triggers}`, "dim")];
                  },
                  { truncate: "end" },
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
              children: [
                actionButton("⚙️ 设置", "hindsight.status.config", {
                  title: "打开基础配置",
                  onAction: () => this.handleAction("hindsight.status.config"),
                }),
                actionButton("📋 队列", "hindsight.status.queue", {
                  title: "查看本地重试队列",
                  onAction: () => this.handleAction("hindsight.status.queue"),
                }),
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
    () => {
      component?.dispose();
      const status = new HindsightStatus(ctx, host);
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
