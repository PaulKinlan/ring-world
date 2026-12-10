// ?flags=weather (docs/tasks/worldgen-weather.md, #1369):
// Activates synoptic weather telemetry, procedural rainfall + 343 m/s speed-of-sound delayed
// thunder audio, and a dedicated MessagePort live sample bridge to `WeatherPass.setWeatherSample`
// behind a lazy dynamic import so default page startup pays zero bundle bytes and zero CPU cost.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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
  task: 'worldgen-weather',
  turnsOn:
    'Synoptic weather telemetry HUD (Shift+W), live weather render bridge, and procedural rainfall & delayed thunder audio',
  configure(boot) {
    if (!isPlainRecord(boot) || typeof MessageChannel !== 'function') return undefined;
    let channel: MessageChannel;
    try {
      channel = new MessageChannel();
    } catch {
      return undefined;
    }
    const baseWorkers = typeof boot.workers === 'function' ? boot.workers : defaultWorkers;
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
        if (worker && typeof worker.postMessage === 'function') {
          try {
            worker.postMessage({ [WEATHER_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
          } catch {
            // Fallback cleanly if a test double worker does not support transferables.
            closePortQuietly(entry.port2);
          }
        } else {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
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

    if (!isPlainRecord(app) || !isPlainRecord(app.spec)) {
      closePortQuietly(renderPort);
      if (pending && !pending.port2Transferred) {
        closePortQuietly(pending.port2);
      }
      return undefined;
    }

    let stopped = false;
    let controller: WeatherHudController | undefined;

    void import('../weather/boot.ts').then(
      ({ attachWeatherHud }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        try {
          controller = attachWeatherHud(app, { renderPort });
        } catch {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        if (stopped && controller) {
          const active = controller;
          controller = undefined;
          const port = renderPort;
          renderPort = null;
          try {
            active.stop();
          } catch {
            closePortQuietly(port);
          }
        }
      },
      () => {
        closePortQuietly(renderPort);
        renderPort = null;
        // Optional feature flag: dynamic load failure never blocks the page.
      },
    );

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      stopped = true;
      const active = controller;
      controller = undefined;
      const port = renderPort;
      renderPort = null;
      if (active) {
        try {
          active.stop();
        } catch {
          closePortQuietly(port);
        }
      } else {
        closePortQuietly(port);
      }
    };
  },
};

export default flag;
