// Walk or fly (sim `setMode`).
import { h, setAttr } from '../../dom.ts';
import type { Panel } from '../../types.ts';

const MODES = ['walk', 'fly'] as const;
const LABELS = { walk: 'Walk', fly: 'Fly' } as const;

const panel: Panel = {
  id: 'mode',
  area: 'bottom-left',
  order: 10,
  mount({ api, state, el, set }) {
    const buttons = MODES.map((m) => {
      const b = h('button', { type: 'button', 'aria-pressed': 'false' }, LABELS[m]);
      b.addEventListener('click', () => {
        if (state.mode === m) return;
        api.setMode(m);
        set({ mode: m });
      });
      return b;
    });
    el.append(h('div', { class: 'aw-row', role: 'group', 'aria-label': 'Movement' }, ...buttons));
    return {
      render(changed) {
        if (changed.size > 0 && !changed.has('mode')) return;
        MODES.forEach((m, i) => {
          const btn = buttons[i];
          if (btn) setAttr(btn, 'aria-pressed', String(state.mode === m));
        });
      },
    };
  },
};

export default panel;
