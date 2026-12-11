// One-line non-intrusive notice when CPU pressure steps quality down (#4903, Design 45 Choice CP2).
// Matches `perf-offer/note.ts`: plain DOM, zero innerHTML, manual popover (no z-index needed),
// hidden cleanly in Clean View (`aw-clean`).
import type { QualityPreset } from '@arcward/core';

export const PRESSURE_NOTE_ID = 'aw-pressure-note';
export const PRESSURE_NOTE_STYLE_ID = 'aw-pressure-note-style';
export const PRESSURE_NOTE_MS = 14_000;

const OPTIONS_OPEN_EVENT = 'arcward:options-open';

const PRESET_LABEL: Readonly<Record<QualityPreset, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  ultra: 'Ultra',
};

/** One-line sentence shown when the pressure governor steps graphics down. */
export function pressureNoteText(preset: QualityPreset): string {
  const label = PRESET_LABEL[preset] ?? 'Low';
  return `Graphics quality stepped down to ${label} while your device cools. Change it any time in ⚙ Options, under Graphics quality.`;
}

export const PRESSURE_NOTE_CSS = `
#${PRESSURE_NOTE_ID} {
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
#${PRESSURE_NOTE_ID}:not(:popover-open):not([data-inline]) { display: none; }
#${PRESSURE_NOTE_ID} p { flex: 1 1 100%; margin: 0; }
#${PRESSURE_NOTE_ID} button {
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
#${PRESSURE_NOTE_ID} button[data-action="open-options"] {
  border-color: #8fc1ff;
  background: #8fc1ff;
  color: #0b1320;
}
#${PRESSURE_NOTE_ID} button:focus-visible { outline: 2px solid #ffd58a; outline-offset: 2px; }
html.aw-clean #${PRESSURE_NOTE_ID},
body.aw-clean #${PRESSURE_NOTE_ID},
.aw-clean #${PRESSURE_NOTE_ID},
body:has(.aw-ui.aw-clean) #${PRESSURE_NOTE_ID} { display: none; }
[data-panel="options"][data-aw-attention] {
  outline: 2px solid #ffd58a;
  outline-offset: 3px;
  border-radius: 999px;
  animation: aw-pressure-note-ring 1.2s ease-in-out 3;
}
@keyframes aw-pressure-note-ring {
  50% { outline-offset: 7px; outline-color: rgba(255, 213, 138, 0.35); }
}
@media (prefers-reduced-motion: reduce) {
  [data-panel="options"][data-aw-attention] { animation: none; }
}
@media (forced-colors: active) {
  #${PRESSURE_NOTE_ID} { background: Canvas; color: CanvasText; border-color: CanvasText; }
  #${PRESSURE_NOTE_ID} button { background: ButtonFace; color: ButtonText; border-color: ButtonText; }
  [data-panel="options"][data-aw-attention] { outline-color: Highlight; }
  #${PRESSURE_NOTE_ID} button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
}
`;

const activeRemovers = new WeakMap<Document, () => void>();

/** Shows the note when quality stepped down; returns its remover. */
export function showPressureNote(doc: Document | undefined, preset: QualityPreset): () => void {
  if (!doc?.body || typeof doc.createElement !== 'function') return () => undefined;
  activeRemovers.get(doc)?.();

  const style = doc.createElement('style');
  style.id = PRESSURE_NOTE_STYLE_ID;
  style.textContent = PRESSURE_NOTE_CSS;
  doc.head?.append(style);

  const el = doc.createElement('section');
  el.id = PRESSURE_NOTE_ID;
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', 'Graphics quality');
  const text = doc.createElement('p');
  text.textContent = pressureNoteText(preset);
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
    el.removeAttribute('popover');
    el.dataset.inline = '';
  }
  timer = setTimeout(remove, PRESSURE_NOTE_MS);
  return remove;
}
