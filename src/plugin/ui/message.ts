/** Read-only renderer for inline, delegated and native-subagent `hindsight.recall` custom messages. */

import type { MessageRenderer } from "@oh-my-pi/pi-coding-agent";
import type { UiNode } from "@oh-my-pi/pi-tui";
import { currentLocale, t, type Locale } from "../../core/i18n.ts";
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

const DISPOSITION_KEYS = {
  started: "ui.message.disposition.started",
  joined: "ui.message.disposition.joined",
  reused: "ui.message.disposition.reused",
} as const;

export function buildRecallMessageNode(details: RecallCardDetails): UiNode<"card"> {
  const locale = currentLocale();
  if (isHandle(details)) {
    return buildHandleMessageNode(
      {
        role: "hindsight.recall.handle",
        disposition: details.disposition,
        requestId: details.requestId,
        agentId: details.agentId,
        jobId: details.jobId,
        anchor: details.anchorId,
        banks: details.banks,
        query: details.query,
        steer: details.steer,
      },
      locale,
    );
  }
  if (details.delegation !== undefined) {
    const delegation = details.delegation;
    return buildHandleMessageNode(
      {
        role: "hindsight.recall.delegated",
        disposition: delegation.disposition,
        requestId: delegation.requestId,
        agentId: delegation.agentId,
        jobId: delegation.jobId,
        anchor: details.trigger ?? delegation.anchorId,
      },
      locale,
    );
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
                fact.antiPattern
                  ? t("ui.message.antiPattern", undefined, locale)
                  : `${fact.type ?? t("ui.message.unknownType", undefined, locale)} · `,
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
        span(t("ui.message.query", undefined, locale), "muted"),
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
    head: [
      span("◈ ", "accent"),
      span(t("ui.message.memoryTitle", undefined, locale), "strong accent"),
      span(t("ui.message.bankSuffix", { banks }, locale), "muted"),
    ],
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

function buildHandleMessageNode(
  card: {
    readonly role: "hindsight.recall.delegated" | "hindsight.recall.handle";
    readonly disposition: "started" | "joined" | "reused";
    readonly requestId: string;
    readonly agentId: string;
    readonly jobId?: string;
    readonly anchor: string | null | undefined;
    readonly banks?: readonly string[];
    readonly query?: string;
    readonly steer?: string;
  },
  locale: Locale,
): UiNode<"card"> {
  const steer = card.steer ?? `write({ path: "agent://${card.agentId}", content: "..." })`;
  const anchor = card.anchor ?? t("ui.message.recallFallback", undefined, locale);
  return el("card", {
    role: card.role,
    tone: "accent",
    head: [
      span("◈ ", "accent"),
      span(t("ui.message.recallTitle", undefined, locale), "strong accent"),
      span(t("ui.message.anchorSuffix", { anchor }, locale), "muted"),
    ],
    children: [
      textNode(
        [
          span(t(DISPOSITION_KEYS[card.disposition], undefined, locale), "accent strong"),
          span(t("ui.message.request", { id: card.requestId }, locale), "muted"),
        ],
        { wrap: "word" },
      ),
      textNode([span(`agent://${card.agentId}`, "link mono", { href: `agent://${card.agentId}` })], { truncate: "end" }),
      ...(card.jobId === undefined ? [] : [textNode([span(`proc://${card.jobId}`, "link mono", { href: `proc://${card.jobId}` })], { truncate: "end" })]),
      ...(card.banks === undefined || card.banks.length === 0 ? [] : [textNode([span(t("ui.message.banks", { banks: card.banks.join(", ") }, locale), "muted")], { truncate: "end" })]),
      ...(card.query === undefined || card.query.length === 0 ? [] : [textNode([span(t("ui.message.purpose", { query: card.query }, locale), "dim")], { wrap: "word" })]),
      textNode([span(t("ui.message.steer", { steer }, locale), "dim")], { wrap: "word" }),
      textNode([span(t("ui.message.keepWorking", undefined, locale), "dim")], { wrap: "word" }),
    ],
  });
}

function evidencePath(fact: RecallFactDetail): string {
  return fact.chunkPath ?? fact.path;
}
