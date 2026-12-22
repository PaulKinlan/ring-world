// web-compat-level-offer (#7360): on a page started at the compatibility level (render flag
// `compat-level-render`), says once the game has drawn that this is a simpler picture, with
// a link back to the help page, and records `web.gpu.compat_level`.
import { COMPAT_LEVEL_EVENT } from './level.ts';

/** The help page (`GPU_HELP_PAGE` in `gpu-help/classify.ts`; a test holds the two equal). */
export const COMPAT_LEVEL_HELP_PAGE = '/help/webgpu.html';
export const COMPAT_LEVEL_NOTE_ID = 'aw-compat-level-note';
export const COMPAT_LEVEL_NOTE_TEXT =
  'Simpler picture: this browser offers only a basic kind of WebGPU here, so some effects are off.';

export interface CompatLevelNoteDeps {
  readonly obs: { event(name: string, data?: Record<string, unknown>): void };
  /** Resolves with ms since navigation start when the first frame is drawn. */
  readonly drawn: Promise<number>;
  /** Default: the browser's document. Undefined: record the event, show nothing. */
  readonly doc?: Document | undefined;
}

/** Starts the note. Returns a function that removes it. */
export function startCompatLevelNote(deps: CompatLevelNoteDeps): () => void {
  const doc = 'doc' in deps ? deps.doc : globalThis.document;
  let stopped = false;
  let el: HTMLElement | undefined;

  void deps.drawn.then(
    (ms) => {
      if (stopped) return;
      deps.obs.event(COMPAT_LEVEL_EVENT, { ms: Math.round(ms) });
      if (!doc?.body || doc.getElementById(COMPAT_LEVEL_NOTE_ID)) return;
      el = buildNote(doc, () => {
        el?.remove();
        el = undefined;
      });
      doc.body.append(el);
    },
    () => {},
  );

  return () => {
    stopped = true;
    el?.remove();
    el = undefined;
  };
}

function buildNote(doc: Document, close: () => void): HTMLElement {
  const box = doc.createElement('div');
  box.id = COMPAT_LEVEL_NOTE_ID;
  box.setAttribute('role', 'status');
  Object.assign(box.style, {
    position: 'fixed',
    left: '50%',
    bottom: '16px',
    transform: 'translateX(-50%)',
    maxWidth: 'min(92vw, 520px)',
    padding: '8px 12px',
    borderRadius: '8px',
    background: 'rgba(12, 16, 24, 0.82)',
    color: '#e8eef6',
    font: '13px/1.4 system-ui, sans-serif',
    display: 'flex',
    gap: '10px',
    alignItems: 'center',
    zIndex: '40',
  });
  const text = doc.createElement('span');
  text.textContent = `${COMPAT_LEVEL_NOTE_TEXT} `;
  const link = doc.createElement('a');
  link.href = COMPAT_LEVEL_HELP_PAGE;
  link.textContent = 'Why?';
  link.style.color = '#9fd0ff';
  text.append(link);
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.textContent = 'OK';
  btn.setAttribute('aria-label', 'Close the simpler picture note');
  Object.assign(btn.style, {
    font: 'inherit',
    padding: '2px 10px',
    borderRadius: '6px',
    border: '1px solid rgba(255,255,255,0.3)',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
  });
  btn.addEventListener('click', close);
  box.append(text, btn);
  return box;
}
