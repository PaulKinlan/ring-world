// The year row in photo mode's drawer, and the "Sit and watch the year" button (#4950).
// Text only (no innerHTML). Uses photo mode's own button and slider classes so it looks
// like one more row of that drawer.
import { YEAR_DEGREES } from './model.ts';

export const YEAR_SCRUB_STYLE_ID = 'aw-year-scrub-style';

const CSS = `
.aw-year-scrub{display:grid;gap:.35rem;border-top:1px solid rgba(255,255,255,.16);padding-top:.5rem;margin-top:.35rem}
.aw-year-title{font-weight:600}
.aw-year-date{margin-left:auto;font-size:.82rem;color:#d6e0ec;text-align:right}
.aw-year-status{font-size:.76rem;color:#d6e0ec;min-height:1.1em;overflow-wrap:anywhere}
.aw-year-sit{appearance:none;border:1px solid rgba(255,255,255,.24);border-radius:6px;background:rgba(8,12,18,.72);color:#f4f6f8;font:inherit;min-height:32px;padding:.35rem .6rem;cursor:pointer;pointer-events:auto}
.aw-year-sit:focus-visible,.aw-year-scrub button:focus-visible,.aw-year-scrub input:focus-visible{outline:2px solid #f2b33d;outline-offset:2px}
.aw-year-sit[hidden]{display:none}
html.aw-clean .aw-year-sit,body.aw-clean .aw-year-sit,body:has(.aw-ui.aw-clean) .aw-year-sit{display:none}
@media (forced-colors:active){.aw-year-sit{border-color:ButtonText;background:ButtonFace;color:ButtonText}.aw-year-date,.aw-year-status{color:CanvasText}.aw-year-sit:focus-visible,.aw-year-scrub button:focus-visible,.aw-year-scrub input:focus-visible{outline:2px solid Highlight}}
`;

export interface YearRowCallbacks {
  onDial(offsetDeg: number): void;
  onPlayToggle(): void;
  onSave(): void;
  onToday(): void;
}

export interface YearRowState {
  readonly offsetDeg: number;
  readonly dateText: string;
  readonly playing: boolean;
  readonly reducedMotion: boolean;
  readonly saving: boolean;
}

export interface YearRow {
  readonly root: HTMLElement;
  sync(state: YearRowState): void;
  say(message: string): void;
  dispose(): void;
}

function ensureStyle(doc: Document): void {
  if (doc.getElementById(YEAR_SCRUB_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = YEAR_SCRUB_STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

function button(doc: Document, text: string, onClick: () => void): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'aw-photo-btn';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

/** Adds the year row at the end of photo mode's drawer. */
export function mountYearRow(doc: Document, drawer: HTMLElement, cb: YearRowCallbacks): YearRow {
  ensureStyle(doc);
  const root = doc.createElement('div');
  root.className = 'aw-year-scrub';
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'The year');

  const head = doc.createElement('div');
  head.className = 'aw-photo-row';
  const title = doc.createElement('span');
  title.className = 'aw-year-title';
  title.textContent = 'Year';
  const date = doc.createElement('span');
  date.className = 'aw-year-date';
  date.setAttribute('aria-live', 'polite');
  head.append(title, date);

  const dial = doc.createElement('input');
  dial.type = 'range';
  dial.className = 'aw-photo-slider aw-year-dial';
  dial.min = '0';
  dial.max = String(YEAR_DEGREES - 1);
  dial.step = '1';
  dial.value = '0';
  dial.setAttribute('aria-label', 'Day of the year, starting from today');
  dial.addEventListener('input', () => cb.onDial(Number(dial.value)));

  const row = doc.createElement('div');
  row.className = 'aw-photo-row';
  const play = button(doc, 'Play the year', cb.onPlayToggle);
  const save = button(doc, 'Save the year', cb.onSave);
  const today = button(doc, 'Back to today', cb.onToday);
  row.append(play, save, today);

  const status = doc.createElement('div');
  status.className = 'aw-year-status';
  status.setAttribute('role', 'status');

  root.append(head, dial, row, status);
  drawer.append(root);

  return {
    root,
    sync(state) {
      const value = String(Math.round(state.offsetDeg) % YEAR_DEGREES);
      if (dial.value !== value) dial.value = value;
      dial.setAttribute('aria-valuetext', state.dateText);
      dial.disabled = state.saving;
      if (date.textContent !== state.dateText) date.textContent = state.dateText;
      play.textContent = state.playing ? 'Pause' : 'Play the year';
      play.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
      play.disabled = state.reducedMotion || state.saving;
      play.title = state.reducedMotion
        ? 'Off because your device asks for reduced motion. Use the slider to step through the year.'
        : '';
      save.disabled = state.saving;
      save.textContent = state.saving ? 'Saving…' : 'Save the year';
      today.disabled = state.saving || state.offsetDeg === 0;
    },
    say(message) {
      status.textContent = message;
    },
    dispose() {
      root.remove();
    },
  };
}

export interface SitButton {
  setHidden(hidden: boolean): void;
  dispose(): void;
}

/** A small button with the other play controls: sit down and watch the year go by. */
export function mountSitButton(doc: Document, onSit: () => void): SitButton {
  ensureStyle(doc);
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'aw-year-sit';
  b.textContent = 'Sit and watch the year';
  b.addEventListener('click', onSit);
  const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-right');
  (area ?? doc.body).append(b);
  return {
    setHidden(hidden) {
      b.hidden = hidden;
    },
    dispose() {
      b.remove();
    },
  };
}
