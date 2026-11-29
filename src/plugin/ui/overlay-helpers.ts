/**
 * Local replacements for the removed `@oh-my-pi/pi-tui/native/overlay` helpers.
 * Built solely from top-level `@oh-my-pi/pi-tui` primitives (`node`, `text`).
 */

import { type NativeChild, type NativeNode, node, text } from "@oh-my-pi/pi-tui";

export interface ActionButtonOptions {
  readonly key?: string;
  readonly tone?: "accent" | "error";
  readonly title?: string;
  readonly href?: string;
  readonly disabled?: string;
  readonly busy?: boolean;
  readonly icon?: string;
}

export function actionButton(label: string, act: string, options: ActionButtonOptions = {}): NativeNode {
  const { href, disabled, busy, icon } = options;
  const title = options.title ?? label;
  const tone = disabled === undefined ? options.tone : "muted";
  const key = options.key ?? act;
  const children: NativeChild[] = [];
  if (busy) children.push(node("spinner", { style: "dots" }));
  children.push(text(label));
  if (icon) children.push(node("icon", { name: icon }, undefined, "icon"));
  return node(
    "row",
    {
      role: "omp.btn",
      gap: "xs",
      align: "center",
      ...(disabled === undefined ? { actions: { click: act } } : {}),
      title,
      ...(tone ? { tone } : {}),
      ...(href ? { href } : {}),
    },
    children,
    key,
  );
}

export function segmentedTabs(
  props: { items: ReadonlyArray<{ id: string; label: string }>; active: string },
  key: string,
): NativeNode {
  return node("tabs", props, undefined, key);
}

export function actionBar(buttons: readonly (NativeNode | null)[], key = "actions"): NativeNode {
  const children = buttons.map((button) => button ?? node("spacer", { grow: 1 }));
  return node("row", { role: "omp.actions", gap: "sm", align: "center" }, children, key);
}
