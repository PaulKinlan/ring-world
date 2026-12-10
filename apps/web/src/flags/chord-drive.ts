// ?flags=chord-drive (task sim-suborbital-chord-drive, Refs #331):
// Enables Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive targeting (KeyG) and launch/abort
// (KeyH) when flying a Personal Ship above the atmosphere slab (`>= craftAirThicknessM`),
// dynamically loading controller math only when the flag is enabled so default pages pay zero
// runtime CPU and negligible bundle bytes.
import { obs } from '@arcward/obs';
import type { ChordDriveController } from '../chord-drive/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CHORD_DRIVE_FLAG = 'chord-drive';

const flag: FeatureFlag = {
  name: CHORD_DRIVE_FLAG,
  task: 'sim-suborbital-chord-drive',
  defaultEnabled: true,
  turnsOn:
    'Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive above the air slab (KeyG lock, KeyH launch/abort)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: ChordDriveController | undefined;

    void import('../chord-drive/boot.ts').then(
      ({ attachChordDrive }) => {
        if (stopped) return;
        controller = attachChordDrive(app);
      },
      (err: unknown) => {
        obs.error(err, { source: 'chord-drive-flag' });
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
