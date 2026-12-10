// Errors: the most recent errors from every thread, in development builds only.
import type { ObsRecord } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';

/** Errors kept; older ones are dropped. */
export const ERRORS_KEPT = 20;

type ErrorRecord = Extract<ObsRecord, { k: 'error' }>;

export const ERRORS_STYLE_ID = 'aw-errors-style';

export const ERRORS_CSS = `
.aw-panel.aw-p-errors[hidden],
html.aw-clean .aw-panel.aw-p-errors,
body.aw-clean .aw-panel.aw-p-errors,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-errors,
.aw-ui.aw-clean .aw-panel.aw-p-errors {
  display: none;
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
    const kept: ErrorRecord[] = [];
    let total = 0;
    let shown = -1;
    const heading = h('h2', {});
    const list = h('ol', {});
    const clear = h('button', { type: 'button' }, 'Clear');
    clear.addEventListener('click', () => {
      if (destroyed) return;
      kept.length = 0;
      total = 0;
      shown = -1;
      invalidate();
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
        if (destroyed) return;
        let added = false;
        for (const r of records) {
          if (r.k !== 'error') continue;
          kept.push(r);
          total++;
          added = true;
        }
        if (kept.length > ERRORS_KEPT) kept.splice(0, kept.length - ERRORS_KEPT);
        if (added) invalidate();
      },
      render(changed) {
        if (destroyed || changed.size > 0) return;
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
