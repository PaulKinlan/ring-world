// ?flags=chord-arc (Lens 2 #4a):
// Enables the 3D Ringworld Chord-Drive Ballistic Arc Ribbon Pass (`ChordArcPass`, order 348)
// behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+C toggles).
import { obs } from '@arcward/obs';
import type { ChordArcController } from '../chord-arc/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const CHORD_ARC_FLAG = 'chord-arc';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardChordArcPort' }],
} as const;

const flag: FeatureFlag = {
  name: CHORD_ARC_FLAG,
  task: 'render-chord-arc',
  turnsOn:
    '3D luminous ballistic chord-drive trajectory ribbon, apex beacon & landing target ring (Alt+Shift+C)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardChordArcPort');

    let stopped = false;
    let controller: ChordArcController | undefined;

    void import('../chord-arc/boot.ts')
      .then(({ attachChordArc }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachChordArc(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.chord-arc.boot' });
        closeBootPortQuietly(renderPort);
      });

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
