/**
 * Reactive `@oh-my-pi/pi-tui` (omp 19.4+) UI primitives shared by the Hindsight
 * status bar, configuration/queue sheet, and recall message card.
 */

import {
  type JSX,
  type JSXNode,
  type KeyEvent,
  nativeRendering,
  nativeSupports,
  type Reactive,
  read,
  type TextEdit,
  UiNode,
} from "@oh-my-pi/pi-tui";

/** Minimal styled text span compatible with `@oh-my-pi/pi-wire`'s `TspSpan`. */
export interface TextSpan {
  readonly t: string;
  readonly s?: string;
  readonly href?: string;
}

export function span(t: string, s?: string, extra?: { readonly href?: string }): TextSpan {
  return {
    t,
    ...(s !== undefined ? { s } : {}),
    ...(extra?.href !== undefined ? { href: extra.href } : {}),
  };
}

/** Create a typed reactive `UiNode` without requiring TSX transpilation. */
export function el<K extends keyof JSX.IntrinsicElements>(
  kind: K,
  attrs: JSX.IntrinsicElements[K] = {} as JSX.IntrinsicElements[K],
  key?: string,
): UiNode<K> {
  return new UiNode(kind, attrs as Readonly<Record<string, unknown>>, key);
}

export function textNode(
  spans: Reactive<readonly TextSpan[]>,
  attrs: Omit<JSX.IntrinsicElements["text"], "spans"> = {},
  key?: string,
): UiNode<"text"> {
  return el("text", { ...attrs, spans }, key);
}

export interface TerminalViewport {
  size(): { readonly columns: number; readonly rows: number };
}

/** Terminal display width of plain text (ASCII, CJK, emoji) without deep pi-tui subpath imports. */
export function displayWidth(text: string): number {
  if (text.length === 0) return 0;
  if (typeof Bun !== "undefined" && typeof Bun.stringWidth === "function") return Bun.stringWidth(text);
  return text.length;
}

/** Collapse newlines and runs of whitespace into a single space for single-line terminal cells. */
export function flattenInlineText(text: string | null | undefined): string {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

/** Terminal cell width of a `<button>` painted as `[ <icon?> <label> ]`. */
export function buttonWidth(label: string, icon?: string): number {
  const iconCols = icon !== undefined && icon.length > 0 ? 2 : 0;
  return displayWidth(label) + iconCols + 4;
}

/** Conservative wrapped row count of `text` inside `width` terminal columns. */
export function wrappedLines(text: string, width: number): number {
  const maxCols = Math.max(1, Math.floor(width));
  if (text.length === 0) return 0;
  let total = 0;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\t/g, "    ");
    if (line.length === 0) {
      total += 1;
      continue;
    }
    let rows = 1;
    let col = 0;
    for (const token of line.match(/\s+|[^\s]+/g) ?? []) {
      const tokenWidth = displayWidth(token);
      if (col > 0 && col + tokenWidth > maxCols) {
        rows += 1;
        col = 0;
        if (/^\s+$/.test(token)) continue;
      }
      if (tokenWidth <= maxCols) {
        col += tokenWidth;
        continue;
      }
      for (const ch of token) {
        const chWidth = displayWidth(ch);
        if (col > 0 && col + chWidth > maxCols) {
          rows += 1;
          col = chWidth;
        } else {
          col += chWidth;
        }
      }
    }
    total += rows;
  }
  return total;
}

export interface ActionButtonOptions {
  readonly key?: string;
  readonly tone?: Reactive<"accent" | "error" | undefined>;
  readonly title?: Reactive<string | undefined>;
  readonly href?: string;
  readonly disabled?: Reactive<string | boolean | undefined>;
  readonly busy?: Reactive<boolean | undefined>;
  readonly icon?: string;
  readonly shrink?: Reactive<number | undefined>;
  readonly onAction?: () => void;
}

export function actionButton(
  label: Reactive<string>,
  act: string,
  options: ActionButtonOptions = {},
): JSXNode {
  const key = options.key ?? act;
  const resolvedDisabled = () => {
    const d = read(options.disabled);
    return d === false ? undefined : d;
  };
  const resolvedBusy = () => read(options.busy) === true;
  const resolvedTone = () => (resolvedDisabled() === undefined ? read(options.tone) : "muted");
  const resolvedTitle = () => read(options.title) ?? read(label);
  const onAction = options.onAction
    ? (triggered: string) => {
        if (triggered === act || triggered === "click") options.onAction?.();
      }
    : undefined;

  return () => {
    if (!nativeRendering() || nativeSupports("button")) {
      return el(
        "button",
        {
          role: "omp.btn",
          text: label,
          actions: { click: act },
          title: resolvedTitle,
          icon: options.icon,
          variant: () => {
            const tone = resolvedTone();
            return tone === "accent" ? "primary" : tone === "error" ? "danger" : undefined;
          },
          tone: resolvedTone,
          disabled: () => resolvedDisabled(),
          busy: () => (resolvedBusy() ? true : undefined),
          href: options.href,
          shrink: options.shrink,
          onAction,
        },
        key,
      );
    }

    const children: JSXNode[] = [];
    if (resolvedBusy()) children.push(el("spinner", { style: "dots" }));
    children.push(el("text", { text: label }));
    if (options.icon) children.push(el("icon", { name: options.icon }, "icon"));
    return el(
      "row",
      {
        role: "omp.btn",
        gap: "xs",
        align: "center",
        actions: () => (resolvedDisabled() === undefined && !resolvedBusy() ? { click: act } : undefined),
        title: resolvedTitle,
        tone: resolvedTone,
        href: options.href,
        shrink: options.shrink,
        onAction,
        children,
      },
      key,
    );
  };
}

export function segmentedTabs(
  props: {
    readonly items: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly active: Reactive<string>;
    readonly onSelect?: (item: string) => void;
  },
  key: string,
): UiNode<"tabs"> {
  return el(
    "tabs",
    {
      items: props.items,
      active: props.active,
      variant: () => (nativeSupports("button") ? "segmented" : undefined),
      onSelect: props.onSelect,
    },
    key,
  );
}

export function actionBar(buttons: readonly (JSXNode | null)[], key = "actions"): UiNode<"row"> {
  const children = buttons.map((button) => button ?? el("spacer", { grow: 1 }));
  return el("row", { role: "omp.actions", gap: "sm", align: "center", children }, key);
}

/** Single-line text state and UTF-16 caret offset for `<input>` fields. */
export interface LineValue {
  readonly text: string;
  readonly cursor: number;
}

/** Apply a reactive pi-tui `TextEdit` to `line`; returns `undefined` if stale. */
export function applyLineEdit(line: LineValue, edit: TextEdit): LineValue | undefined {
  if (edit.len !== line.text.length) return undefined;
  const from = Math.max(0, Math.min(line.text.length, edit.from));
  const to = Math.max(from, Math.min(line.text.length, edit.to));
  const text = `${line.text.slice(0, from)}${edit.text}${line.text.slice(to)}`;
  const cursor = Math.max(0, Math.min(text.length, edit.cursor));
  return { text, cursor };
}

/** Apply a terminal `KeyEvent` to a single-line input state; returns `undefined` if unhandled. */
export function editLineKey(line: LineValue, key: KeyEvent): LineValue | undefined {
  const { text, cursor } = line;
  switch (key.id) {
    case "left":
    case "ctrl+b":
      return { text, cursor: Math.max(0, cursor - 1) };
    case "right":
    case "ctrl+f":
      return { text, cursor: Math.min(text.length, cursor + 1) };
    case "home":
    case "ctrl+a":
      return { text, cursor: 0 };
    case "end":
    case "ctrl+e":
      return { text, cursor: text.length };
    case "backspace":
    case "ctrl+h":
      return cursor === 0
        ? line
        : { text: `${text.slice(0, cursor - 1)}${text.slice(cursor)}`, cursor: cursor - 1 };
    case "delete":
    case "ctrl+d":
      return cursor >= text.length
        ? line
        : { text: `${text.slice(0, cursor)}${text.slice(cursor + 1)}`, cursor };
    case "ctrl+u":
      return { text: text.slice(cursor), cursor: 0 };
    case "ctrl+k":
      return { text: text.slice(0, cursor), cursor };
    default: {
      const typed = key.text;
      if (typed === undefined || typed.length === 0 || /[\x00-\x1f\x7f]/.test(typed)) return undefined;
      return {
        text: `${text.slice(0, cursor)}${typed}${text.slice(cursor)}`,
        cursor: cursor + typed.length,
      };
    }
  }
}
