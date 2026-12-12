// ?flags=survival (Wave 20 M5-A/B integration, #1379):
// Lazy-loads the opt-in survival vitals & inventory HUD bridge only when `?flags=survival`
// is enabled so Explore mode pays zero startup bytes and zero runtime ticks.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SurvivalBridgeController } from '../survival/boot.ts';

/** Canonical flag name matching `SIM_SURVIVAL_FLAG` / `INVENTORY_FLAG`. */
export const SURVIVAL_FLAG = 'survival';

const flag: FeatureFlag = {
  name: SURVIVAL_FLAG,
  task: 'web-survival-flag',
  hub: {
    label: 'Survival & Inventory',
    milestone: 'm5-survival-inventory',
    description: 'Visor breath & vitals audio, thermal/hypoxia hazards, shelter & pack HUD (KeyB).',
  },
  turnsOn: 'Opt-in survival vitals, thermal/hypoxia hazards, shelter respawn, and pack HUD (KeyB)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SurvivalBridgeController | undefined;

    void import('../survival/boot.ts').then(
      ({ attachSurvivalBridge }) => {
        if (stopped) return;
        controller = attachSurvivalBridge(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks Explore boot.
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
