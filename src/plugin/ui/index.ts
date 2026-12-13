/**
 * UI 装配：状态条、控制台 Sheet 与 `hindsight.recall` / `hindsight.recall.handle` 卡片的注册入口。
 *
 * UI 不自己造运行时：保存配置与重发队列都要动会话级单例，所以这两件事由入口注入
 * （`SheetHost`），依赖方向保持 entry → adapter → core。
 */

import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { resolveLocale, t, type Locale } from "../../core/i18n.ts";
import { RECALL_HANDLE_MESSAGE_TYPE, RECALL_MESSAGE_TYPE } from "../recall.ts";
import { runtimeFor } from "../runtime.ts";
import { renderRecallMessage } from "./message.ts";
import { openHindsightSheet, type SheetHost, type SheetTab } from "./sheet.ts";

export { HindsightSheet, openHindsightSheet } from "./sheet.ts";
export type { SheetHost, SheetTab } from "./sheet.ts";
export { HindsightStatus, attachStatus } from "./status.ts";
export { buildRecallMessageNode, renderRecallMessage } from "./message.ts";

/** UI 语言：优先用当前会话运行时的配置，没有运行时则按环境变量检测。 */
const uiLocale = (ctx?: ExtensionContext): Locale =>
  resolveLocale(ctx ? runtimeFor(ctx)?.config.locale : undefined);

/** 注入消息走自定义消息通道（role "custom"），与用户 prompt 物理分离。 */
export function registerMessageRenderer(pi: ExtensionAPI): void {
  pi.registerMessageRenderer(RECALL_MESSAGE_TYPE, renderRecallMessage);
  pi.registerMessageRenderer(RECALL_HANDLE_MESSAGE_TYPE, renderRecallMessage);
}

export function registerUi(pi: ExtensionAPI, host: SheetHost): void {
  pi.registerCommand("hindsight", {
    description: t("ui.command.description"),
    getArgumentCompletions(argumentPrefix: string) {
      const prefix = argumentPrefix.trim().toLowerCase();
      const tabs: SheetTab[] = ["config", "queue"];
      const matches = tabs.filter((tab) => tab.startsWith(prefix));
      return matches.length === 0
        ? null
        : matches.map((tab) => ({
            label: tab,
            value: tab,
            description: tab === "queue" ? t("ui.command.tab.queue") : t("ui.command.tab.config"),
          }));
    },
    handler: async (args, ctx) => {
      const requested = args.trim().toLowerCase();
      const locale = uiLocale(ctx);
      if (requested.length > 0 && requested !== "config" && requested !== "queue") {
        ctx.ui.notify(t("ui.command.usage", undefined, locale), "warning");
        return;
      }
      if (!ctx.hasUI) {
        pi.sendMessage({
          customType: "hindsight.ui-unavailable",
          content: t("ui.command.noUi", undefined, locale),
          display: true,
          attribution: "agent",
        });
        return;
      }
      await openHindsightSheet(ctx, host, requested === "queue" ? "queue" : "config");
    },
  });
}
