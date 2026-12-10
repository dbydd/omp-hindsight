/**
 * `hindsight.recall` 消息的展示：注入内容是自定义消息（role "custom"），不是 user 消息，
 * 所以它有自己的卡片样式，而不是混进用户气泡里。
 *
 * 卡片只读：没有按钮、没有焦点。每条记忆后面的门牌是插件自己提供的只读路径，
 * 点开就是那条证据，用户不需要回到物理文件系统去核对。
 */

import type { MessageRenderer } from "@oh-my-pi/pi-coding-agent";
import type { UiNode } from "@oh-my-pi/pi-tui";
import type { RecallFactDetail, RecallMessageDetails } from "../recall.ts";
import { el, span, textNode } from "./overlay-helpers.ts";

const HEADER = "HINDSIGHT CONTEXT GUIDELINES";

export function buildRecallMessageNode(details: RecallMessageDetails): UiNode<"card"> {
  const banks = details.banks.length === 0 ? "—" : details.banks.join(", ");
  const children: UiNode[] = details.facts.map((fact) =>
    el(
      "col",
      {
        gap: "xs",
        role: fact.antiPattern ? "hindsight.recall.antiPattern" : "hindsight.recall.fact",
        tone: fact.antiPattern ? "warning" : undefined,
        children: [
          textNode(
            [
              span(
                fact.antiPattern ? "⚠ 反模式：" : `${fact.type ?? "unknown"} · `,
                fact.antiPattern ? "warning strong" : "muted mono",
              ),
              span(fact.text.replace(/\s+/g, " ").trim(), fact.antiPattern ? "warning" : undefined),
            ],
            { wrap: "word" },
          ),
          textNode([span(evidencePath(fact), "link mono", { href: evidencePath(fact) })], { truncate: "end" }),
        ],
      },
      `${fact.bank}/${fact.id}`,
    ),
  );
  children.push(
    textNode(
      [
        span("查询：", "muted"),
        span(details.query, "dim"),
        span(` · 围栏：${details.fence}`, "dim"),
      ],
      { truncate: "end" },
    ),
  );
  return el("card", {
    role: "hindsight.recall",
    tone: "accent",
    head: [span("◈ ", "accent"), span(HEADER, "strong accent"), span(` · bank: ${banks}`, "muted")],
    children,
  });
}

export const renderRecallMessage: MessageRenderer<RecallMessageDetails> = (message) => {
  const details = message.details;
  if (details === undefined) return undefined;
  return buildRecallMessageNode(details);
};

function evidencePath(fact: RecallFactDetail): string {
  return fact.chunkPath ?? fact.path;
}
