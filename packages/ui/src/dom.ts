// A tiny element builder, so panels stay short and build their DOM once.

type Attrs = Record<string, string | number | boolean | undefined>;

/** Creates an element with attributes and children. `false`/`undefined` attributes are left off. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children);
  return el;
}

/** Sets text only when it changed, so an update pass costs no layout when nothing moved. */
export function setText(el: Node, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

let ids = 0;
/** A unique id for label/input pairs. */
export function uid(prefix: string): string {
  ids++;
  return `aw-${prefix}-${ids}`;
}
