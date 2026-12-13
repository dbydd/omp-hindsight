/** Read-only renderer for inline, delegated and native-subagent `hindsight.recall` custom messages. */

import type { MessageRenderer } from "@oh-my-pi/pi-coding-agent";
import type { UiNode } from "@oh-my-pi/pi-tui";
import type { RecallFactDetail, RecallMessageDetails } from "../recall.ts";
import { el, span, textNode } from "./overlay-helpers.ts";

/** `recall-service`'s passive delivery receipt; the payload emitted as `hindsight.recall.handle`. */
export interface RecallHandleDetails {
  readonly kind: "agent";
  readonly disposition: "started" | "joined" | "reused";
  readonly requestId: string;
  readonly agentId: string;
  readonly jobId?: string;
  readonly anchorId: string | null;
  readonly banks?: readonly string[];
  readonly query?: string;
  readonly steer?: string;
}

export type RecallCardDetails = RecallMessageDetails | RecallHandleDetails;

export function buildRecallMessageNode(details: RecallCardDetails): UiNode<"card"> {
  if (isHandle(details)) {
    return buildHandleMessageNode({
      role: "hindsight.recall.handle",
      disposition: details.disposition,
      requestId: details.requestId,
      agentId: details.agentId,
      jobId: details.jobId,
      anchor: details.anchorId,
      banks: details.banks,
      query: details.query,
      steer: details.steer,
    });
  }
  if (details.delegation !== undefined) {
    const delegation = details.delegation;
    return buildHandleMessageNode({
      role: "hindsight.recall.delegated",
      disposition: delegation.disposition,
      requestId: delegation.requestId,
      agentId: delegation.agentId,
      jobId: delegation.jobId,
      anchor: details.trigger ?? delegation.anchorId,
    });
  }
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
                fact.antiPattern ? "反模式：" : `${fact.type ?? "unknown"} · `,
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
        ...(details.trigger === undefined ? [] : [span(` · ${details.trigger}`, "dim")]),
        ...(details.engine === undefined ? [] : [span(` · ${details.engine}`, "dim")]),
      ],
      { truncate: "end" },
    ),
  );
  return el("card", {
    role: "hindsight.recall",
    tone: "accent",
    head: [span("◈ ", "accent"), span("Hindsight memory", "strong accent"), span(` · bank: ${banks}`, "muted")],
    children,
  });
}

export const renderRecallMessage: MessageRenderer<RecallCardDetails> = (message) => {
  const details = message.details;
  return details === undefined ? undefined : buildRecallMessageNode(details);
};

function isHandle(details: RecallCardDetails): details is RecallHandleDetails {
  return "kind" in details && details.kind === "agent";
}

function buildHandleMessageNode(card: {
  readonly role: "hindsight.recall.delegated" | "hindsight.recall.handle";
  readonly disposition: string;
  readonly requestId: string;
  readonly agentId: string;
  readonly jobId?: string;
  readonly anchor: string | null | undefined;
  readonly banks?: readonly string[];
  readonly query?: string;
  readonly steer?: string;
}): UiNode<"card"> {
  const steer = card.steer ?? `write({ path: "agent://${card.agentId}", content: "..." })`;
  return el("card", {
    role: card.role,
    tone: "accent",
    head: [span("◈ ", "accent"), span("Hindsight recall", "strong accent"), span(` · ${card.anchor ?? "recall"}`, "muted")],
    children: [
      textNode([span(card.disposition, "accent strong"), span(` · request ${card.requestId}`, "muted")], { wrap: "word" }),
      textNode([span(`agent://${card.agentId}`, "link mono", { href: `agent://${card.agentId}` })], { truncate: "end" }),
      ...(card.jobId === undefined ? [] : [textNode([span(`proc://${card.jobId}`, "link mono", { href: `proc://${card.jobId}` })], { truncate: "end" })]),
      ...(card.banks === undefined || card.banks.length === 0 ? [] : [textNode([span(`banks: ${card.banks.join(", ")}`, "muted")], { truncate: "end" })]),
      ...(card.query === undefined || card.query.length === 0 ? [] : [textNode([span(`purpose: ${card.query}`, "dim")], { wrap: "word" })]),
      textNode([span(`steer: ${steer}`, "dim")], { wrap: "word" }),
      textNode([span("Keep working; call wait only if the memory answer blocks you.", "dim")], { wrap: "word" }),
    ],
  });
}

function evidencePath(fact: RecallFactDetail): string {
  return fact.chunkPath ?? fact.path;
}
