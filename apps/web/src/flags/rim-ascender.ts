// ?flags=rim-ascender (Refs #173 Mechanic #3):
// Enables the live rim-wall barometric atmosphere, magnetic funicular climb, vacuum sky-track,
// and controlled re-entry telemetry bridge (`Alt+Shift+'` toggle, `Alt+Shift+\`` 3-phase preview)
// behind a lazy dynamic import so bare `/` startup pays zero bundle bytes and zero CPU cost.
import { obs } from '@arcward/obs';
import type { RimAscenderController } from '../rim-ascender/boot.ts';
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

export const RIM_ASCENDER_FLAG = 'rim-ascender';

const flag: FeatureFlag = {
  name: RIM_ASCENDER_FLAG,
  task: 'sim-rim-ascender',
  defaultEnabled: true,
  turnsOn:
    "Rim-wall barometric atmosphere, vacuum sky-track & ascender telemetry bridge (Alt+Shift+' toggle, Alt+Shift+` 3-phase preview)",
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: RimAscenderController | undefined;

    void import('../rim-ascender/boot.ts').then(
      ({ attachRimAscender }) => {
        if (stopped) return;
        const mounted = attachRimAscender(app, {
          initialVisible: isExplicitFlag(app, RIM_ASCENDER_FLAG),
        });
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      },
      (err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.rim-ascender.load' });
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
