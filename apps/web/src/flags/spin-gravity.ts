// ?flags=spin-gravity (task spin-gravity, design 36): the ring picker's spin and gravity controls.
// The sim owns the spin; this file passes its live value to the picker and the player's choice back.
import { PROTOCOL_VERSION } from '@arcward/core';
import { hydrateSpinUi, type SpinReport } from '@arcward/ui';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SPIN_GRAVITY_FLAG = 'spin-gravity';

const flag: FeatureFlag = {
  name: SPIN_GRAVITY_FLAG,
  stage: 'opt-in',
  task: 'spin-gravity',
  hub: {
    label: 'Spin Gravity',
    milestone: 'm6-beyond-ring',
    description: 'Change how fast the ring or cylinder turns, and feel its gravity change with it.',
  },
  turnsOn:
    'spin and gravity controls in the Ring panel: change how fast the world turns, from 0 to 4 g',
  apply(app) {
    const doc = globalThis.document;
    const sim = app.sim;
    if (!doc || !sim) return;
    const report = (detail: SpinReport | null) =>
      doc.dispatchEvent(new CustomEvent('arcward:spin-state', { detail }));

    const offView = sim.on('view', ({ spinMps, effectiveG }) => {
      const spec = app.spec;
      if (!spec || spinMps === undefined || effectiveG === undefined) return;
      report({
        radiusM: spec.radiusM,
        circumferenceM: spec.circumferenceM,
        nominalSpinMps: spec.spinMps,
        spinMps,
        effectiveG,
        hydrate: hydrateSpinUi,
      });
    });
    const setSpin = (spinMps: number) =>
      sim.send({ v: PROTOCOL_VERSION, type: 'setSpin', spinMps });
    const onSetSpin = (ev: Event) => {
      setSpin((ev as CustomEvent<{ spinMps: number }>).detail.spinMps);
    };
    doc.addEventListener('arcward:set-spin', onSetSpin);

    return () => {
      offView();
      doc.removeEventListener('arcward:set-spin', onSetSpin);
      if (app.spec) setSpin(app.spec.spinMps);
      report(null);
    };
  },
};

export default flag;
