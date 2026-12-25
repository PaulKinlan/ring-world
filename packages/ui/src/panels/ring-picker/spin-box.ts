// The place in `panels/ring-picker` for the spin controls (`?flags=spin-gravity`): empty and hidden
// until the host reports a live spin with `arcward:spin-state`. The report brings the function that
// builds the controls, so their code loads with the host's flag and not with the picker.
import { h } from '../../dom.ts';
import type { HydratedSpinUi, SpinReport } from './spin-ui.ts';

interface SpinBox {
  readonly el: HTMLElement;
  destroy(): void;
}

/** Creates the box and listens on `doc`. `ensureStyle` loads the panel's full stylesheet. */
export function createSpinBox(doc: Document, ensureStyle: () => void): SpinBox {
  const el = h('div', {
    role: 'group',
    'aria-label': 'Spin and gravity',
    'data-role': 'spin-box',
  });
  el.hidden = true;
  let ui: HydratedSpinUi | null = null;
  
  const onSpinState = (ev: Event) => {
    const state = (ev as CustomEvent<SpinReport | null>).detail;
    el.hidden = !state;
    if (!state) return;
    if (!ui) {
      ensureStyle();
      ui = state.hydrate(el, (spinMps) => {
        doc.dispatchEvent(new CustomEvent('arcward:set-spin', { detail: { spinMps } }));
      });
    }
    ui.sync(state);
  };
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('arcward:spin-state', onSpinState);
  }

  return {
    el,
    destroy() {
      if (typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('arcward:spin-state', onSpinState);
      }
    },
  };
}
