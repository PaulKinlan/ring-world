// ?flags=weather (docs/tasks/worldgen-weather.md, #1369):
// Activates synoptic weather telemetry, procedural rainfall + 343 m/s speed-of-sound delayed
// thunder audio, and a dedicated MessagePort live sample bridge to `WeatherPass.setWeatherSample`
// behind a lazy dynamic import so default page startup pays zero bundle bytes and zero CPU cost.
import { defaultWorkers } from '../app.ts';
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WeatherHudController } from '../weather/boot.ts';

/** Canonical flag name matching `WEATHER_FLAG` in `@arcward/worldgen`. */
export const WEATHER_FLAG = 'weather';

const WEATHER_PORT_FLAG = '__arcwardWeatherPort';

interface PendingRenderPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingRenderPort[] = [];

function closePortQuietly(port: MessagePort | null | undefined): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: WEATHER_FLAG,
  defaults: { group: 'living-ring', order: 2 },
  task: 'worldgen-weather',
  hub: {
    label: 'Weather',
    milestone: 'm3-living-ring',
    description: 'Synoptic Barometer & Forecast HUD (Shift+W), storm fronts & delayed thunder.',
  },
  turnsOn:
    'Synoptic weather telemetry HUD (Shift+W), live weather render bridge, and procedural rainfall & delayed thunder audio',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingRenderPort = {
      port1: channel.port1,
      port2: channel.port2,
      port2Transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.port2Transferred) {
        entry.port2Transferred = true;
        try {
          worker.postMessage({ [WEATHER_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
        } catch {
          // Fallback cleanly if a test double worker does not support transferables.
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) {
        closePortQuietly(entry.port1);
      }
      if (!entry.port2Transferred) {
        closePortQuietly(entry.port2);
      }
    };
  },
  apply(app) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    if (!app.spec) {
      closePortQuietly(renderPort);
      if (pending && !pending.port2Transferred) {
        closePortQuietly(pending.port2);
      }
      return undefined;
    }

    let stopped = false;
    let controller: WeatherHudController | undefined;

    mountLazyFlag(
      () => import('../weather/boot.ts'),
      ({ attachWeatherHud }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachWeatherHud(app, {
          renderPort,
          // On by default since 2026-12-11: the panel stays closed until its hotkey
          // unless the link names the flag.
          initialVisible: isExplicitFlag(app, flag.name),
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closePortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the page.
        },
      },
    );

    return () => {
      stopped = true;
      const hadController = controller !== undefined;
      controller?.stop();
      controller = undefined;
      if (!hadController) {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
