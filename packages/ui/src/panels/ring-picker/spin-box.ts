// The place in `panels/ring-picker` for the spin controls (`?flags=spin-gravity`): empty and hidden
// until the host reports a live spin with `arcward:spin-state`, which builds the controls.
import { h } from '../../dom.ts';
import { type HydratedSpinUi, hydrateSpinUi, type SpinState } from './spin-ui.ts';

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
  let state: SpinState | null = null;

  const onSpinState = (ev: Event) => {
    state = (ev as CustomEvent<SpinState | null>).detail;
    el.hidden = !state;
    if (!state) return;
    if (!ui) {
      ensureStyle();
      ui = hydrateSpinUi(el, (spinMps) => {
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
