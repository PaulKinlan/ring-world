// ?flags=weather-coupled (Concept Sweep Lens 2 #1 — World-Coupled Living Storms):
// Lazy-loaded flag enabling 3D wind-slanted precipitation sheets, directional cloud-to-cloud
// sheet lightning around the live storm bearing, atmospheric storm-front horizon darkening,
// and wet-basin specular sheen modulation in `WeatherPass`.
// Zero static value imports from heavy packages (cold-boot bundle diet safe).
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WeatherCoupledController } from '../weather-coupled/boot.ts';

/** Canonical flag name enabling World-Coupled Living Storms (`?flags=weather-coupled`). */
export const WEATHER_COUPLED_FLAG = 'weather-coupled';

const WEATHER_PRECIP_FLAG = 'weather-precip';
const WEATHER_COUPLED_PORT_FLAG = '__arcwardWeatherCoupledPort';

interface PendingCoupledPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingCoupledPort[] = [];
let capturedInitialSearch: string | undefined;

function closePortQuietly(port: MessagePort | null | undefined): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: WEATHER_COUPLED_FLAG,
  defaults: { group: 'living-ring', order: 9 },
  task: 'weather-coupled-storms',
  hub: {
    label: 'Weather Coupled',
    milestone: 'other',
    description:
      'World-coupled living rainstorms, gusts, shifting cloud decks & localized downpours.',
  },
  turnsOn:
    'World-coupled living storms: 3D wind-slanted rain/snow/dust sheets, directional sheet lightning, storm-front horizon darkening, and wet-basin sheen',
  configure(boot) {
    capturedInitialSearch = boot.location?.search ?? globalThis.location?.search ?? '';
    const existing = boot.workerFlags ?? [];
    const hasOptOut =
      existing.includes(`no-${WEATHER_PRECIP_FLAG}`) ||
      existing.includes(`-${WEATHER_PRECIP_FLAG}`);
    const nextWorkerFlags = [...existing];
    if (!hasOptOut && !nextWorkerFlags.includes(WEATHER_PRECIP_FLAG)) {
      nextWorkerFlags.push(WEATHER_PRECIP_FLAG);
    }
    if (!nextWorkerFlags.includes(WEATHER_COUPLED_FLAG)) {
      nextWorkerFlags.push(WEATHER_COUPLED_FLAG);
    }
    boot.workerFlags = nextWorkerFlags;

    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingCoupledPort = {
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
          worker.postMessage({ [WEATHER_COUPLED_PORT_FLAG]: true, port: entry.port2 }, [
            entry.port2,
          ]);
        } catch {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app) {
    let stopped = false;
    let controller: WeatherCoupledController | undefined;
    const entry = pendingPorts.pop();
    if (entry) entry.claimed = true;
    const renderPort = entry?.port1;
    const search = capturedInitialSearch ?? globalThis.location?.search ?? '';

    mountLazyFlag(
      () => import('../weather-coupled/boot.ts'),
      ({ attachWeatherCoupled }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachWeatherCoupled(app, { renderPort, search });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closePortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
