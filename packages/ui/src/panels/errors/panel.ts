// Errors: the most recent errors from every thread, in development builds only.
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';

/** Errors kept; older ones are dropped. */
export const ERRORS_KEPT = 20;
export const MAX_ERROR_THREAD_LEN = 32;
export const MAX_ERROR_MSG_LEN = 320;

export interface NormalizedErrorEntry {
  readonly th: string;
  readonly msg: string;
}

function sanitizeErrorText(raw: unknown, maxLen: number, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' ';
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    if (code >= 0xd800 && code <= 0xdbff && out.length + 1 >= maxLen) break;
    out += raw[i];
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Validates and sanitizes an incoming observation error record without prototype leakage. */
export function normalizeErrorRecord(raw: unknown): NormalizedErrorEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (!Object.hasOwn(rec, 'k') || rec.k !== 'error') return null;
  const rawTh = Object.hasOwn(rec, 'th') ? rec.th : undefined;
  const rawMsg = Object.hasOwn(rec, 'msg') ? rec.msg : undefined;
  return {
    th: sanitizeErrorText(rawTh, MAX_ERROR_THREAD_LEN, 'unknown'),
    msg: sanitizeErrorText(rawMsg, MAX_ERROR_MSG_LEN, 'Unknown error'),
  };
}

export const ERRORS_STYLE_ID = 'aw-errors-style';

export const ERRORS_CSS = `
.aw-panel.aw-p-errors[hidden],
html.aw-clean .aw-panel.aw-p-errors,
body.aw-clean .aw-panel.aw-p-errors,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-errors,
.aw-ui.aw-clean .aw-panel.aw-p-errors,
.aw-clean .aw-panel.aw-p-errors {
  display: none;
}
.aw-p-errors li {
  overflow-wrap: anywhere;
}
.aw-p-errors button:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-errors,
  .aw-p-errors * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-errors,
  .aw-p-errors .aw-errors {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-errors button,
  .aw-p-errors button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-p-errors button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-errors button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(ERRORS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = ERRORS_STYLE_ID;
  style.textContent = ERRORS_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(ERRORS_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

const panel: Panel = {
  id: 'errors',
  area: 'bottom-right',
  order: 10,
  devOnly: true,
  mount({ el, invalidate }) {
    const doc = el.ownerDocument;
    let destroyed = false;
    let styleAcquired = false;
    const setStyleActive = (need: boolean) => {
      if (need === styleAcquired) return;
      styleAcquired = need;
      if (need) acquireStyle(doc);
      else releaseStyle(doc);
    };
    const kept: NormalizedErrorEntry[] = [];
    let total = 0;
    let shown = -1;
    const heading = h('h2', {});
    const list = h('ol', {});
    const safeInvalidate = () => {
      try {
        invalidate();
      } catch {
        // ignore host invalidation callback failures
      }
    };
    const clear = h('button', { type: 'button' }, 'Clear');
    clear.addEventListener('click', () => {
      if (destroyed) return;
      kept.length = 0;
      total = 0;
      shown = -1;
      safeInvalidate();
    });
    const body = h(
      'div',
      { class: 'aw-errors' },
      heading,
      list,
      h('div', { class: 'aw-row' }, clear),
    );
    return {
      records(records) {
        if (destroyed || !Array.isArray(records)) return;
        let added = false;
        for (const r of records) {
          const entry = normalizeErrorRecord(r);
          if (!entry) continue;
          if (kept.length >= ERRORS_KEPT) kept.shift();
          kept.push(entry);
          total++;
          added = true;
        }
        if (added) safeInvalidate();
      },
      render(changed) {
        if (destroyed || (changed && changed.size > 0)) return;
        if (total === shown) return;
        shown = total;
        if (total === 0) {
          setStyleActive(false);
          body.remove();
          return;
        }
        setStyleActive(true);
        if (!body.isConnected) el.append(body);
        setText(heading, total === 1 ? '1 error' : `${total} errors`);
        list.replaceChildren(
          ...kept
            .slice()
            .reverse()
            .map((r) => h('li', {}, h('small', {}, r.th), r.msg)),
        );
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        setStyleActive(false);
      },
    };
  },
};

export default panel;
