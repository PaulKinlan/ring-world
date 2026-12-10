// ?flags=survival (Wave 20 M5-A/B integration, #1379):
// Lazy-loads the opt-in survival vitals & inventory HUD bridge only when `?flags=survival`
// is enabled so Explore mode pays zero startup bytes and zero runtime ticks.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SurvivalBridgeController } from '../survival/boot.ts';

/** Canonical flag name matching `SIM_SURVIVAL_FLAG` / `INVENTORY_FLAG`. */
export const SURVIVAL_FLAG = 'survival';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const flag: FeatureFlag = {
  name: SURVIVAL_FLAG,
  task: 'web-survival-flag',
  turnsOn: 'Opt-in survival vitals, thermal/hypoxia hazards, shelter respawn, and pack HUD (KeyB)',
  apply(app) {
    if (!isPlainRecord(app) || !isPlainRecord(app.spec)) return undefined;
    let stopped = false;
    let controller: SurvivalBridgeController | undefined;

    void import('../survival/boot.ts').then(
      ({ attachSurvivalBridge }) => {
        if (stopped) return;
        try {
          controller = attachSurvivalBridge(app);
        } catch {
          return;
        }
        if (stopped && controller) {
          const active = controller;
          controller = undefined;
          try {
            active.stop();
          } catch {
            // Ignore teardown failure on late re-entrant stop.
          }
        }
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks Explore boot.
      },
    );

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      stopped = true;
      const active = controller;
      controller = undefined;
      if (!active) return;
      try {
        active.stop();
      } catch {
        // Never allow optional flag teardown errors to crash caller cleanup.
      }
    };
  },
};

export default flag;
