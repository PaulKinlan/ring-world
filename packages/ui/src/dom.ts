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
  if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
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
  if (!el) return;
  if (el.textContent !== text) el.textContent = text;
}

/** Sets an attribute only when it changed, avoiding needless DOM / tooltip churn. */
export function setAttr(el: Element, name: string, value: string): void {
  if (!el) return;
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

let ids = 0;
/** A unique id for label/input pairs. */
export function uid(prefix: string): string {
  ids++;
  const safePrefix =
    typeof prefix === 'string'
      ? prefix.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'id'
      : 'id';
  return `aw-${safePrefix}-${ids}`;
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
  const initOpen = Boolean(initialExpanded);
  if (!body.id) body.id = uid('body');
  const labelId = uid('head');
  const label = h(
    'span',
    { id: labelId, class: 'aw-head-label' },
    typeof title === 'string' ? title : '',
  );
  const summary = h('span', { class: 'aw-head-summary', 'aria-hidden': 'true' });
  const chev = h('span', { class: 'aw-chev', 'aria-hidden': 'true' });
  const button = h(
    'button',
    {
      type: 'button',
      class: 'aw-collapse',
      'aria-expanded': String(initOpen),
      'aria-controls': body.id,
      'aria-labelledby': labelId,
    },
    label,
    summary,
    chev,
  );
  const heading = h('h2', { class: 'aw-head' }, button);
  let expanded = initOpen;
  const setExpanded = (open: boolean) => {
    const next = Boolean(open);
    expanded = next;
    button.setAttribute('aria-expanded', String(next));
    body.hidden = !next;
  };
  setExpanded(initOpen);
  button.addEventListener('click', () => setExpanded(!expanded));
  return {
    heading,
    button,
    summary,
    setExpanded,
    isExpanded: () => expanded,
  };
}
