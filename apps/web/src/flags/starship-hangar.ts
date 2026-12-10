// ?flags=starship-hangar — Arcward Starship Hangar & Orbital Flight Deck (#3112).
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { StarshipHangarController } from '../starship-hangar/types.ts';

/** Canonical query flag enabling the Arcward Starship Hangar & Orbital Flight Deck. */
export const STARSHIP_HANGAR_FLAG = 'starship-hangar';

const flag: FeatureFlag = {
  name: STARSHIP_HANGAR_FLAG,
  task: 'feat-web-starship-hangar-deck',
  turnsOn:
    'Arcward Starship Hangar & Orbital Flight Deck: craft selector (Foot/Wing-Suit/Flycycle/Starship), Mach-cone & boost-overdrive telemetry, and orbital scenic jump bookmarks (Alt+Shift+;)',
  apply(app) {
    let stopped = false;
    let ctrl: StarshipHangarController | null = null;

    void import('../starship-hangar/boot.ts')
      .then(({ attachStarshipHangar }) => {
        if (stopped) return;
        ctrl = attachStarshipHangar(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'starship-hangar-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
