// ?flags=chord-drive (task sim-suborbital-chord-drive, Refs #331, #4765):
// Explicit `?flags=chord-drive` loads eagerly; bare `/` defers until Personal Ship tier or Chord Drive actions fire.
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export const CHORD_DRIVE_FLAG = 'chord-drive';

const flag: FeatureFlag = {
  name: CHORD_DRIVE_FLAG,
  task: 'sim-suborbital-chord-drive',
  hub: {
    label: 'Chord Drive',
    milestone: 'm2-craft-audio',
    description: 'Harmonic chord-drive arc and thrust resonance HUD (KeyG/KeyH).',
    implies: ['craft'],
  },
  defaultEnabled: true,
  turnsOn:
    'Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive above the air slab (KeyG lock, KeyH launch/abort)',
  apply(app: App) {
    if (!app.spec) return undefined;
    let stopped = false;
    let dispose: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(CHORD_DRIVE_FLAG);

    if (explicit) {
      void import('../chord-drive/boot.ts')
        .then(({ attachChordDrive }) => {
          if (stopped) return;
          const ctrl = attachChordDrive(app);
          dispose = () => ctrl.stop();
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'chord-drive-flag');
        });
    } else {
      void import('../chord-drive/stub.ts')
        .then(({ attachChordDriveStub }) => {
          if (stopped) return;
          dispose = attachChordDriveStub(app);
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'chord-drive-flag');
        });
    }

    return () => {
      if (stopped) return;
      stopped = true;
      dispose?.();
      dispose = undefined;
    };
  },
};

export default flag;
