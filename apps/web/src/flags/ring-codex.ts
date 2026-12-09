// ?flags=ring-codex (Refs #736, #1844): lazy-loaded 4-tab live Ringworld Field Codex
// (Engineering & Scale, Craft & Flight, Sky & Ecology, Lore & Landmarks) toggled via Alt+Shift+K.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RING_CODEX_FLAG = 'ring-codex';

const flag: FeatureFlag = {
  name: RING_CODEX_FLAG,
  task: 'feat-ring-field-codex',
  turnsOn: 'Live-indexed 4-tab Ringworld Field Codex with search & bookmarks via Alt+Shift+K',
  apply(app) {
    let stopped = false;
    let stopController: (() => void) | undefined;
    void import('../ring-codex/boot.ts').then(
      ({ attachRingCodex }) => {
        if (stopped) return;
        const controller = attachRingCodex(app);
        stopController = () => controller.stop();
      },
      (err) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.apply', flag: RING_CODEX_FLAG });
        }
      },
    );
    return () => {
      stopped = true;
      stopController?.();
      stopController = undefined;
    };
  },
};

export default flag;
