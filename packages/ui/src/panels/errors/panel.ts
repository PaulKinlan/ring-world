// Errors: the most recent errors from every thread, in development builds only.
import type { ObsRecord } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';

/** Errors kept; older ones are dropped. */
export const ERRORS_KEPT = 20;

type ErrorRecord = Extract<ObsRecord, { k: 'error' }>;

const panel: Panel = {
  id: 'errors',
  area: 'bottom-right',
  order: 10,
  devOnly: true,
  mount({ el, invalidate }) {
    let destroyed = false;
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
          body.remove();
          return;
        }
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
        destroyed = true;
      },
    };
  },
};

export default panel;
