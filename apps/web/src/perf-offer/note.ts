// The "where to change it" note (issue #4829). The lighter-graphics card goes away the moment
// it is answered, and a first-time player then could not tell where that choice lives. This
// short note says what the graphics are set to now and that ⚙ Options changes it, with a
// button that opens Options on the Graphics quality row. Plain DOM, no innerHTML. Shown as a
// manual popover, so it needs no z-index (tools/check hud-z-ladder).
//
// It is not tied to the card: anything that changes the level for the player (the automatic
// stepping down in #4603, say) can call `showGraphicsNote` too.

export const GRAPHICS_NOTE_ID = 'aw-graphics-note';
export const GRAPHICS_NOTE_STYLE_ID = 'aw-graphics-note-style';
/** How long the note stays before it goes away by itself. */
export const GRAPHICS_NOTE_MS = 14_000;
/** `OPTIONS_OPEN_EVENT` in `@arcward/ui`, spelled out so this file stays out of the UI chunk. */
const OPTIONS_OPEN_EVENT = 'arcward:options-open';

/** What happened: lighter graphics were switched on, or the current ones were kept. */
export type GraphicsNoteKind = 'lighter' | 'kept';

const WHERE = 'Change it any time in ⚙ Options, under Graphics quality.';

/** The sentence shown. It uses the row and level names Options shows. */
export function graphicsNoteText(kind: GraphicsNoteKind): string {
  return kind === 'lighter'
    ? `Graphics quality is now Low (lighter). ${WHERE}`
    : `Graphics quality stays on High. ${WHERE}`;
}

export const GRAPHICS_NOTE_CSS = `
#${GRAPHICS_NOTE_ID} {
  position: fixed;
  left: 50%;
  top: max(64px, env(safe-area-inset-top, 0px));
  right: auto;
  bottom: auto;
  margin: 0;
  transform: translateX(-50%);
  box-sizing: border-box;
  width: min(440px, calc(100vw - 24px));
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(16, 20, 28, 0.94);
  color: #f2f4f8;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${GRAPHICS_NOTE_ID}:not(:popover-open):not([data-inline]) { display: none; }
#${GRAPHICS_NOTE_ID} p { flex: 1 1 100%; margin: 0; }
#${GRAPHICS_NOTE_ID} button {
  font: inherit;
  font-weight: 600;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.4);
  background: transparent;
  color: #f2f4f8;
}
#${GRAPHICS_NOTE_ID} button[data-action="open-options"] {
  border-color: #8fc1ff;
  background: #8fc1ff;
  color: #0b1320;
}
#${GRAPHICS_NOTE_ID} button:focus-visible { outline: 2px solid #ffd58a; outline-offset: 2px; }
html.aw-clean #${GRAPHICS_NOTE_ID},
body.aw-clean #${GRAPHICS_NOTE_ID},
.aw-clean #${GRAPHICS_NOTE_ID},
body:has(.aw-ui.aw-clean) #${GRAPHICS_NOTE_ID} { display: none; }
/* While the note shows, the Options button it talks about is ringed. */
[data-panel="options"][data-aw-attention] {
  outline: 2px solid #ffd58a;
  outline-offset: 3px;
  border-radius: 999px;
  animation: aw-graphics-note-ring 1.2s ease-in-out 3;
}
@keyframes aw-graphics-note-ring {
  50% { outline-offset: 7px; outline-color: rgba(255, 213, 138, 0.35); }
}
@media (prefers-reduced-motion: reduce) {
  [data-panel="options"][data-aw-attention] { animation: none; }
}
@media (forced-colors: active) {
  #${GRAPHICS_NOTE_ID} { background: Canvas; color: CanvasText; border-color: CanvasText; }
  #${GRAPHICS_NOTE_ID} button { background: ButtonFace; color: ButtonText; border-color: ButtonText; }
  [data-panel="options"][data-aw-attention] { outline-color: Highlight; }
  #${GRAPHICS_NOTE_ID} button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
}
`;

const activeRemovers = new WeakMap<Document, () => void>();

/** Shows the note. Returns its remover; a second note replaces the first. */
export function showGraphicsNote(doc: Document, kind: GraphicsNoteKind): () => void {
  activeRemovers.get(doc)?.();
  if (!doc?.body || typeof doc.createElement !== 'function') return () => undefined;

  const style = doc.createElement('style');
  style.id = GRAPHICS_NOTE_STYLE_ID;
  style.textContent = GRAPHICS_NOTE_CSS;
  doc.head?.append(style);

  const el = doc.createElement('section');
  el.id = GRAPHICS_NOTE_ID;
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', 'Graphics quality');
  const text = doc.createElement('p');
  text.textContent = graphicsNoteText(kind);
  const open = doc.createElement('button');
  open.type = 'button';
  open.dataset.action = 'open-options';
  open.textContent = 'Open Options';
  const close = doc.createElement('button');
  close.type = 'button';
  close.dataset.action = 'close';
  close.textContent = 'Got it';
  el.append(text, open, close);

  const optionsPanel = doc.querySelector<HTMLElement>('[data-panel="options"]');
  optionsPanel?.setAttribute('data-aw-attention', '');

  let removed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    if (activeRemovers.get(doc) === remove) activeRemovers.delete(doc);
    clearTimeout(timer);
    optionsPanel?.removeAttribute('data-aw-attention');
    el.remove();
    style.remove();
  };
  activeRemovers.set(doc, remove);

  // The game listens for keys and clicks on the window: keep the note's own from reaching it.
  const quiet = (ev: Event): void => ev.stopPropagation();
  for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup']) {
    el.addEventListener(type, quiet);
  }
  open.addEventListener('click', () => {
    remove();
    doc.dispatchEvent(
      new CustomEvent(OPTIONS_OPEN_EVENT, { detail: { open: true, focus: 'quality' } }),
    );
  });
  close.addEventListener('click', remove);

  doc.body.append(el);
  try {
    el.setAttribute('popover', 'manual');
    el.showPopover();
  } catch {
    // No popover support: it still shows, in the page flow of fixed elements.
    el.removeAttribute('popover');
    el.dataset.inline = '';
  }
  timer = setTimeout(remove, GRAPHICS_NOTE_MS);
  return remove;
}
