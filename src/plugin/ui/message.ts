/** Read-only renderer for inline, delegated and native-subagent `hindsight.recall` custom messages. */

import type { MessageRenderer } from "@oh-my-pi/pi-coding-agent";
import { nativeRendering, type UiNode } from "@oh-my-pi/pi-tui";
import { currentLocale, t, type Locale } from "../../core/i18n.ts";
import type { RecallFactDetail, RecallMessageDetails } from "../recall.ts";
import { el, flattenInlineText, span, textNode } from "./overlay-helpers.ts";

const COLLAPSED_FACT_MAX_LINES = 6;
const COLLAPSED_HANDLE_MAX_LINES = 2;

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

export interface RecallCardRenderOptions {
  readonly expanded?: boolean;
}

const DISPOSITION_KEYS = {
  started: "ui.message.disposition.started",
  joined: "ui.message.disposition.joined",
  reused: "ui.message.disposition.reused",
} as const;

export function buildRecallMessageNode(
  details: RecallCardDetails,
  options: RecallCardRenderOptions = {},
): UiNode<"card"> {
  const locale = currentLocale();
  const expanded = options.expanded === true;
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
      expanded,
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
      expanded,
    );
  }
  const banks = details.banks.length === 0 ? "—" : flattenInlineText(details.banks.join(", "));
  const clampTerminal = !nativeRendering() && !expanded;
  const children: UiNode[] = details.facts.map((fact) => {
    const path = flattenInlineText(evidencePath(fact));
    return el(
      "col",
      {
        gap: () => (nativeRendering() ? "xs" : "none"),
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
              span(flattenInlineText(fact.text), fact.antiPattern ? "warning" : undefined),
            ],
            clampTerminal ? { wrap: "word", lines: COLLAPSED_FACT_MAX_LINES } : { wrap: "word" },
          ),
          textNode([span(path, "link mono", { href: path })], { truncate: "end", lines: 1 }),
        ],
      },
      `${fact.bank}/${fact.id}`,
    );
  });
  const queryText = flattenInlineText(details.query);
  children.push(
    textNode(
      [
        span(t("ui.message.query", undefined, locale), "muted"),
        span(queryText, "dim"),
        ...(details.trigger === undefined ? [] : [span(` · ${details.trigger}`, "dim")]),
        ...(details.engine === undefined ? [] : [span(` · ${details.engine}`, "dim")]),
      ],
      expanded ? { wrap: "word" } : { truncate: "end", lines: 1 },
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

export const renderRecallMessage: MessageRenderer<RecallCardDetails> = (message, options) => {
  const details = message.details;
  return details === undefined ? undefined : buildRecallMessageNode(details, options);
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
  expanded: boolean,
): UiNode<"card"> {
  const agentId = flattenInlineText(card.agentId);
  const jobId = card.jobId === undefined ? undefined : flattenInlineText(card.jobId);
  const steer = flattenInlineText(card.steer ?? `write({ path: "agent://${agentId}", content: "..." })`);
  const anchor = flattenInlineText(card.anchor ?? t("ui.message.recallFallback", undefined, locale));
  const query = card.query === undefined ? undefined : flattenInlineText(card.query);
  const banks = card.banks === undefined ? undefined : flattenInlineText(card.banks.join(", "));
  const clampTerminal = !nativeRendering() && !expanded;
  const wrappedAttrs = clampTerminal ? { wrap: "word" as const, lines: COLLAPSED_HANDLE_MAX_LINES } : { wrap: "word" as const };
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
          span(t("ui.message.request", { id: flattenInlineText(card.requestId) }, locale), "muted"),
        ],
        { wrap: "word" },
      ),
      textNode([span(`agent://${agentId}`, "link mono", { href: `agent://${agentId}` })], { truncate: "end", lines: 1 }),
      ...(jobId === undefined ? [] : [textNode([span(`proc://${jobId}`, "link mono", { href: `proc://${jobId}` })], { truncate: "end", lines: 1 })]),
      ...(banks === undefined || banks.length === 0 ? [] : [textNode([span(t("ui.message.banks", { banks }, locale), "muted")], { truncate: "end", lines: 1 })]),
      ...(query === undefined || query.length === 0 ? [] : [textNode([span(t("ui.message.purpose", { query }, locale), "dim")], wrappedAttrs)]),
      textNode([span(t("ui.message.steer", { steer }, locale), "dim")], wrappedAttrs),
      textNode([span(t("ui.message.keepWorking", undefined, locale), "dim")], wrappedAttrs),
    ],
  });
}

function evidencePath(fact: RecallFactDetail): string {
  return fact.chunkPath ?? fact.path ?? "";
}
