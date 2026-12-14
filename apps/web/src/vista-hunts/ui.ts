// The vista hunt card (`?flags=vista-hunts`): the day's clue, the plainer clue on request, a
// live hint, the photo button and the last week's hunts. DOM built with createElement and
// textContent only.
import type { VistaListRow } from './model.ts';

const STYLE_ID = 'aw-vista-hunts-style';

export const VISTA_HUNTS_CSS = `
.aw-vista-hunt {
  position: fixed;
  left: 16px;
  bottom: 96px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(320px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(14, 12, 9, 0.86);
  color: #f6efe2;
  border: 1px solid rgba(255, 214, 150, 0.34);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  font: 13px/1.42 ui-sans-serif, system-ui, sans-serif;
  pointer-events: auto;
  max-height: min(64dvh, 460px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-vista-hunt[data-open='true'] { z-index: var(--aw-z-hud-popover, 50); }
.aw-vista-hunt[data-open='false'] .aw-vh-body { display: none; }
.aw-vista-hunt[hidden],
html.aw-clean .aw-vista-hunt,
body.aw-clean .aw-vista-hunt,
.aw-clean .aw-vista-hunt,
body:has(.aw-ui.aw-clean) .aw-vista-hunt { display: none; }
.aw-vh-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.aw-vh-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #ffd696;
}
.aw-vh-clue { margin: 8px 0 6px; font-size: 14px; }
.aw-vh-plain { margin: 0 0 6px; color: #d9cfbd; }
.aw-vh-hint { margin: 6px 0; min-height: 1.4em; color: #ffe7bd; }
.aw-vh-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.aw-vh-btn {
  appearance: none;
  border: 1px solid rgba(255, 214, 150, 0.42);
  background: rgba(255, 214, 150, 0.14);
  color: #fff3dc;
  border-radius: 999px;
  padding: 4px 11px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.aw-vh-btn:hover { background: rgba(255, 214, 150, 0.28); }
.aw-vh-btn:focus-visible { outline: 2px solid #ffd696; outline-offset: 2px; }
.aw-vh-btn[disabled] { opacity: 0.55; cursor: default; }
.aw-vh-btn[aria-pressed='true'] { background: rgba(255, 214, 150, 0.34); }
.aw-vh-week { margin: 8px 0 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.aw-vh-day {
  display: block;
  width: 100%;
  text-align: left;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: inherit;
  padding: 5px 8px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.aw-vh-day[aria-current='true'] { border-color: rgba(255, 214, 150, 0.6); }
.aw-vh-day:focus-visible { outline: 2px solid #ffd696; outline-offset: 2px; }
.aw-vh-day-meta { display: block; color: #cdbf9f; font-size: 11px; }
@media (forced-colors: active) {
  .aw-vista-hunt {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-vh-clue,
  .aw-vh-plain,
  .aw-vh-hint,
  .aw-vh-day-meta {
    color: CanvasText;
  }
  .aw-vh-btn,
  .aw-vh-btn:hover,
  .aw-vh-btn[disabled],
  .aw-vh-btn[aria-pressed='true'],
  .aw-vh-day,
  .aw-vh-day[aria-current='true'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-vh-btn[disabled] {
    color: GrayText;
    border-color: GrayText;
  }
  .aw-vh-btn[aria-pressed='true'],
  .aw-vh-day[aria-current='true'] {
    border-color: Highlight;
  }
  .aw-vh-btn:focus-visible,
  .aw-vh-day:focus-visible {
    outline-color: Highlight;
    border-color: Highlight;
  }
}
`;

export interface VistaCardView {
  /** Date of the hunt on show, `YYYY-MM-DD`. Empty while the day's hunt is being worked out. */
  readonly date: string;
  readonly today: boolean;
  readonly clue: string;
  readonly plainClue: string;
  readonly solved: boolean;
  readonly hint: string;
  readonly busy: boolean;
  readonly rows: readonly VistaListRow[];
}

export const VISTA_HUNTS_OPEN_EVENT = 'arcward:open-vista-hunts';

export interface VistaCardHandlers {
  onTakePhoto(): void;
  onSelect(date: string): void;
  /** The player asked for the plainer clue. */
  onPlainClue?(): void;
  /** Optional initial visibility (bare `/` default-on starts tucked until opened from Tools). */
  readonly initialVisible?: boolean;
  /** Optional hide/close handler shown when mounted in tucked bare-`/` mode. */
  onClose?(): void;
}

export interface VistaCardHandle {
  readonly root: HTMLElement;
  sync(view: VistaCardView): void;
  setOpen(open: boolean): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createVistaCard(doc: Document, handlers: VistaCardHandlers): VistaCardHandle {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  const ownsStyle = !style;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = VISTA_HUNTS_CSS;
    doc.head.appendChild(style);
  }

  const root = el(doc, 'section', 'aw-vista-hunt');
  root.setAttribute('aria-label', 'Vista hunt');
  if (handlers.initialVisible === false) root.hidden = true;
  // Open where there is room for it; a one-line pill on a small screen.
  const roomy = (doc.defaultView?.innerWidth ?? 1280) >= 900;
  root.dataset.open = roomy ? 'true' : 'false';

  const head = el(doc, 'div', 'aw-vh-head');
  const title = el(doc, 'h2', 'aw-vh-title', 'Vista hunt');
  const toggle = el(doc, 'button', 'aw-vh-btn', roomy ? 'Hide' : 'Show');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', roomy ? 'true' : 'false');
  head.append(title, toggle);
  if (handlers.onClose) {
    const closeBtn = el(doc, 'button', 'aw-vh-btn aw-vh-close', 'Close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Hide vista hunt');
    closeBtn.addEventListener('click', () => handlers.onClose?.());
    head.append(closeBtn);
  }

  const body = el(doc, 'div', 'aw-vh-body');
  const clue = el(doc, 'p', 'aw-vh-clue');
  const plain = el(doc, 'p', 'aw-vh-plain');
  plain.hidden = true;
  const hint = el(doc, 'p', 'aw-vh-hint');
  hint.setAttribute('role', 'status');
  hint.setAttribute('aria-live', 'polite');
  const row = el(doc, 'div', 'aw-vh-row');
  const photoBtn = el(doc, 'button', 'aw-vh-btn', 'Take the hunt photo');
  photoBtn.type = 'button';
  const plainBtn = el(doc, 'button', 'aw-vh-btn', 'Plainer clue');
  plainBtn.type = 'button';
  plainBtn.setAttribute('aria-pressed', 'false');
  const weekBtn = el(doc, 'button', 'aw-vh-btn', 'Last week');
  weekBtn.type = 'button';
  weekBtn.setAttribute('aria-expanded', 'false');
  row.append(photoBtn, plainBtn, weekBtn);
  const week = el(doc, 'ul', 'aw-vh-week');
  week.hidden = true;
  body.append(clue, plain, hint, row, week);
  root.append(head, body);
  doc.body.appendChild(root);

  let plainShownFor = '';
  let current: VistaCardView | null = null;
  let pendingSync: VistaCardView | null = null;
  let weekDirty = false;

  const setOpen = (open: boolean): void => {
    root.dataset.open = open ? 'true' : 'false';
    toggle.textContent = open ? 'Hide' : 'Show';
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  const renderPlain = (): void => {
    const shown = current !== null && plainShownFor === current.date && current.date !== '';
    plain.hidden = !shown;
    plain.textContent = shown && current ? current.plainClue : '';
    plainBtn.setAttribute('aria-pressed', shown ? 'true' : 'false');
  };

  const renderWeek = (view: VistaCardView): void => {
    weekDirty = false;
    week.replaceChildren(
      ...view.rows.map((r) => {
        const item = doc.createElement('li');
        const btn = el(doc, 'button', 'aw-vh-day');
        btn.type = 'button';
        btn.setAttribute('data-date', r.date);
        if (r.date === view.date) btn.setAttribute('aria-current', 'true');
        const meta = el(
          doc,
          'span',
          'aw-vh-day-meta',
          `${r.today ? 'Today' : r.date} · ${r.solved ? 'solved' : 'open'}`,
        );
        btn.append(meta, doc.createTextNode(r.clue));
        item.appendChild(btn);
        return item;
      }),
    );
  };

  const applySync = (view: VistaCardView): void => {
    current = view;
    title.textContent = view.date
      ? view.today
        ? `Vista hunt · today`
        : `Vista hunt · ${view.date}`
      : 'Vista hunt';
    clue.textContent = view.clue || 'Working out the day’s hunt…';
    hint.textContent = view.hint;
    photoBtn.disabled = view.busy || view.solved || view.date === '';
    photoBtn.textContent = view.solved ? 'Solved' : view.busy ? 'Taking…' : 'Take the hunt photo';
    plainBtn.disabled = view.date === '';
    renderPlain();
    if (week.hidden) {
      weekDirty = true;
    } else {
      renderWeek(view);
    }
  };

  toggle.addEventListener('click', () => setOpen(root.dataset.open !== 'true'));
  photoBtn.addEventListener('click', () => handlers.onTakePhoto());
  plainBtn.addEventListener('click', () => {
    if (!current || current.date === '') return;
    if (plainShownFor === current.date) {
      plainShownFor = '';
    } else {
      plainShownFor = current.date;
      handlers.onPlainClue?.();
    }
    renderPlain();
  });
  weekBtn.addEventListener('click', () => {
    week.hidden = !week.hidden;
    weekBtn.setAttribute('aria-expanded', week.hidden ? 'false' : 'true');
    if (!week.hidden && weekDirty && current) {
      renderWeek(current);
    }
  });
  week.addEventListener('click', (ev) => {
    const target = (ev.target as Element | null)?.closest?.('button[data-date]');
    const date = target?.getAttribute('data-date');
    if (date) handlers.onSelect(date);
  });

  return {
    root,
    setOpen,
    setVisible(visible) {
      root.hidden = !visible;
      if (visible && pendingSync) {
        const next = pendingSync;
        pendingSync = null;
        applySync(next);
      }
    },
    sync(view) {
      if (root.hidden) {
        pendingSync = view;
        current = view;
        return;
      }
      pendingSync = null;
      applySync(view);
    },
    dispose() {
      pendingSync = null;
      root.remove();
      if (ownsStyle) style?.remove();
    },
  };
}
