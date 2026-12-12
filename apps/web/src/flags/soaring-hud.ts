// ?flags=soaring-hud — Sailplane Total-Energy Variometer & Cross-Country Soaring HUD.
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SoaringHudController } from '../soaring-hud/boot.ts';

/** Canonical query flag enabling the sailplane soaring HUD (`?flags=soaring-hud`). */
export const SOARING_HUD_FLAG = 'soaring-hud';

const flag: FeatureFlag = {
  name: SOARING_HUD_FLAG,
  task: 'feat-web-soaring-hud',
  hub: {
    label: 'Soaring Hud',
    milestone: 'other',
    description:
      'Soaring HUD v2: Total-Energy variometer, O’Neill gravity & ceiling envelope, m/s|km/h toggle & Option B strip banner (Alt+Shift+6).',
  },
  turnsOn:
    'Sailplane Total-Energy variometer bar, thermal-core centering hint, O’Neill low-g L/D ratio & cross-country best distance (Alt+Shift+6)',
  apply(app) {
    let stopped = false;
    let ctrl: SoaringHudController | null = null;

    void import('../soaring-hud/boot.ts')
      .then(({ attachSoaringHud }) => {
        if (stopped) return;
        ctrl = attachSoaringHud(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'soaring-hud-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
