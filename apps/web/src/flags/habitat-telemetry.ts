// ?flags=habitat-telemetry (Live Habitat & Microgravity Flight Telemetry Pill):
// Lazy-loaded real-time O'Neill Cylinder gravity/microgravity/end-cap/strip readout and
// Open Ringworld AGL/speed/Level-5 region/rim readout behind a zero-overlap WCAG 2.2 AA pill
// (`Alt+Shift+Y`). Zero eager `@arcward/{audio,light,worldgen,ui,sim,render,terrain}` imports.
import { obs } from '@arcward/obs';
import type { HabitatTelemetryController } from '../habitat-telemetry/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling Live Habitat & Microgravity Flight Telemetry. */
export const HABITAT_TELEMETRY_FLAG = 'habitat-telemetry';

const flag: FeatureFlag = {
  name: HABITAT_TELEMETRY_FLAG,
  task: 'feat-web-habitat-telemetry',
  hub: {
    label: 'Habitat Telemetry',
    milestone: 'other',
    description:
      'Habitat Telemetry v3: generator physics profile, Option B seam proximity, live tAt() solar clock & Copy Telemetry Snapshot (Alt+Shift+Y).',
  },
  turnsOn:
    "Live O'Neill Cylinder gravity/microgravity/end-cap/strip & Ringworld AGL/speed/Level-5 region telemetry pill (Alt+Shift+Y)",
  apply(app) {
    let stopped = false;
    let ctrl: HabitatTelemetryController | null = null;

    void import('../habitat-telemetry/boot.ts')
      .then(({ attachHabitatTelemetry }) => {
        if (stopped) return;
        ctrl = attachHabitatTelemetry(app);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { source: 'habitat-telemetry-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
