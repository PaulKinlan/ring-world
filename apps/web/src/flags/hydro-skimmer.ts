// ?flags=hydro-skimmer (Refs #173 Mechanic #5):
// Enables the river hydro-skimmer hydrofoil lift physics, rim-cascade glider handoff
// preview, and optional procedural foil audio cues (`Alt+Shift+Home` toggle, `Alt+Shift+/`
// skim preview) behind a lazy dynamic import so bare `/` pays zero bundle bytes and zero CPU.
import { obs } from '@arcward/obs';
import type { HydroSkimmerController } from '../hydro-skimmer/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/**
 * Core default boots (Flag Graduation Wave 7) keep the gauge hidden until its hotkey; an explicit
 * `?flags=<name>` link shows it straight away, as before graduation.
 */
function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

export const HYDRO_SKIMMER_FLAG = 'hydro-skimmer';

const flag: FeatureFlag = {
  name: HYDRO_SKIMMER_FLAG,
  task: 'sim-hydro-skimmer',
  defaultEnabled: true,
  turnsOn:
    'River hydro-skimmer hydrofoil lift physics, rim-cascade glider handoff preview & foil audio cues (Alt+Shift+Home toggle, Alt+Shift+/ skim preview)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: HydroSkimmerController | undefined;

    void import('../hydro-skimmer/boot.ts').then(
      ({ attachHydroSkimmer }) => {
        if (stopped) return;
        controller = attachHydroSkimmer(app, {
          initialVisible: isExplicitFlag(app, HYDRO_SKIMMER_FLAG),
        });
      },
      (err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.hydro-skimmer.load' });
        }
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
