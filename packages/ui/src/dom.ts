// A tiny element builder, so panels stay short and build their DOM once.

/** Dispatched on `.aw-ui` when a panel invokes `UiApi.releaseGameInput()` to release held buttons. */
export const RELEASE_GAME_INPUT_EVENT = 'aw-release-game-input';

type Attrs = Record<string, string | number | boolean | undefined>;

/** Creates an element with attributes and children. `false`/`undefined` attributes are left off. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  el.append(...children);
  return el;
}

/** Sets text only when it changed, so an update pass costs no layout when nothing moved. */
export function setText(el: Node, text: string): void {
  if (!el || typeof el !== 'object') return;
  const s = typeof text === 'string' ? text : String(text);
  if (el.textContent !== s) el.textContent = s;
}

/** Sets an attribute only when it changed, avoiding needless DOM / tooltip churn. */
export function setAttr(el: Element, name: string, value: string): void {
  if (!el || typeof el.getAttribute !== 'function' || typeof el.setAttribute !== 'function') return;
  const s = typeof value === 'string' ? value : String(value);
  if (el.getAttribute(name) !== s) el.setAttribute(name, s);
}

let ids = 0;
/** A unique id for label/input pairs. */
export function uid(prefix: string): string {
  ids++;
  return `aw-${prefix}-${ids}`;
}

export interface CollapsibleHeader {
  heading: HTMLHeadingElement;
  button: HTMLButtonElement;
  summary: HTMLSpanElement;
  setExpanded(open: boolean): void;
  isExpanded(): boolean;
}

/**
 * Accessible disclosure heading: `<h2>` wrapping a native `<button>` with `aria-expanded`
 * and `aria-controls`. Screen readers read only the heading label (via `aria-labelledby`),
 * while sighted users also see a compact summary inline when collapsed.
 */
export function collapsibleHeader(
  title: string,
  body: HTMLElement,
  initialExpanded = true,
): CollapsibleHeader {
  if (!body.id) body.id = uid('body');
  const labelId = uid('head');
  const label = h('span', { id: labelId, class: 'aw-head-label' }, title);
  const summary = h('span', { class: 'aw-head-summary', 'aria-hidden': 'true' });
  const chev = h('span', { class: 'aw-chev', 'aria-hidden': 'true' });
  const button = h(
    'button',
    {
      type: 'button',
      class: 'aw-collapse',
      'aria-expanded': String(initialExpanded),
      'aria-controls': body.id,
      'aria-labelledby': labelId,
    },
    label,
    summary,
    chev,
  );
  const heading = h('h2', { class: 'aw-head' }, button);
  let expanded = initialExpanded;
  const setExpanded = (open: boolean) => {
    expanded = open;
    button.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
  };
  setExpanded(initialExpanded);
  button.addEventListener('click', () => setExpanded(!expanded));
  return {
    heading,
    button,
    summary,
    setExpanded,
    isExpanded: () => expanded,
  };
}
