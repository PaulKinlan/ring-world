// The field note card (#4916): the note for the photo, under the photo mode controls. Built
// with DOM calls and `textContent` only.

export const FIELD_NOTE_STYLE_ID = 'aw-field-note-style';

export const FIELD_NOTE_CSS = `
.aw-field-note {
  display: grid;
  gap: 0.45rem;
  padding-top: 0.6rem;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  color: #f4eee2;
  font: 400 0.84rem/1.45 ui-sans-serif, system-ui, sans-serif;
}
.aw-field-note[data-floating='true'] {
  position: fixed;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  width: min(23.5rem, calc(100vw - 24px));
  padding: 0.85rem 1rem;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 10px;
  background: rgba(14, 18, 24, 0.92);
  pointer-events: auto;
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-fn-title {
  margin: 0;
  font: 600 0.72rem/1.2 ui-sans-serif, system-ui, sans-serif;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgba(244, 238, 226, 0.7);
}
.aw-fn-note {
  margin: 0;
  font: 400 0.9rem/1.5 ui-serif, Georgia, 'Times New Roman', serif;
}
.aw-fn-badge {
  margin: 0;
  font-size: 0.72rem;
  letter-spacing: 0.03em;
  color: rgba(244, 238, 226, 0.58);
}
.aw-fn-status {
  margin: 0;
  min-height: 1.2em;
  color: rgba(244, 238, 226, 0.7);
  font-size: 0.78rem;
}
.aw-fn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.aw-fn-btn {
  min-height: 2.25rem;
  padding: 0.35rem 0.7rem;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.aw-fn-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
.aw-fn-btn:focus-visible { outline: 2px solid #ffd696; outline-offset: 2px; }
.aw-fn-btn:disabled { opacity: 0.5; cursor: default; }
@media (pointer: coarse) {
  .aw-fn-btn { min-height: 2.75rem; }
}
`;

export interface FieldNoteCardView {
  /** The card shows while photo mode is open. */
  readonly visible: boolean;
  readonly note: string;
  /** True when phrased on the user's device by Chrome's built-in LanguageModel (#4917). */
  readonly deviceAuthored?: boolean;
  /** What just happened ("Saved with this photo."), or empty. */
  readonly status: string;
  /** A postcard is being made. */
  readonly busy: boolean;
  /** Whether a postcard can be made here (it needs the renderer). */
  readonly canPostcard: boolean;
}

export interface FieldNoteCardHandlers {
  onCopy(): void;
  onPostcard(): void;
}

export interface FieldNoteCardHandle {
  readonly root: HTMLElement;
  sync(view: FieldNoteCardView): void;
  /** Puts the card at the end of `host` (the photo mode drawer), or floating when there is none. */
  place(host: Element | null): void;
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

export function createFieldNoteCard(
  doc: Document,
  handlers: FieldNoteCardHandlers,
): FieldNoteCardHandle {
  let style = doc.getElementById(FIELD_NOTE_STYLE_ID) as HTMLStyleElement | null;
  const ownsStyle = !style;
  if (!style) {
    style = doc.createElement('style');
    style.id = FIELD_NOTE_STYLE_ID;
    style.textContent = FIELD_NOTE_CSS;
    doc.head.appendChild(style);
  }

  const root = el(doc, 'section', 'aw-field-note');
  root.setAttribute('aria-label', 'Field note');
  root.hidden = true;
  const title = el(doc, 'h3', 'aw-fn-title', 'Field note');
  const note = el(doc, 'p', 'aw-fn-note');
  const badge = el(doc, 'p', 'aw-fn-badge', 'written on your device');
  badge.hidden = true;
  const status = el(doc, 'p', 'aw-fn-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const row = el(doc, 'div', 'aw-fn-row');
  const copyBtn = el(doc, 'button', 'aw-fn-btn', 'Copy note');
  copyBtn.type = 'button';
  const postcardBtn = el(doc, 'button', 'aw-fn-btn', 'Save postcard with note');
  postcardBtn.type = 'button';
  row.append(copyBtn, postcardBtn);
  root.append(title, note, badge, status, row);

  copyBtn.addEventListener('click', () => handlers.onCopy());
  postcardBtn.addEventListener('click', () => handlers.onPostcard());

  const place = (host: Element | null): void => {
    const target = host ?? doc.body;
    root.dataset.floating = host ? 'false' : 'true';
    if (root.parentNode !== target || target.lastElementChild !== root) target.appendChild(root);
  };
  place(null);

  return {
    root,
    place,
    sync(view) {
      root.hidden = !view.visible || view.note.length === 0;
      if (note.textContent !== view.note) note.textContent = view.note;
      badge.hidden = view.deviceAuthored !== true || view.note.length === 0;
      if (status.textContent !== view.status) status.textContent = view.status;
      copyBtn.disabled = view.note.length === 0;
      postcardBtn.disabled = view.busy || !view.canPostcard || view.note.length === 0;
      postcardBtn.textContent = view.busy ? 'Saving…' : 'Save postcard with note';
    },
    dispose() {
      root.remove();
      if (ownsStyle) style?.remove();
    },
  };
}
