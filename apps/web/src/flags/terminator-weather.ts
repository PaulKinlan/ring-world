// ?flags=terminator-weather (docs/tasks/terminator-microclimate.md, #1106):
// Enables Ringworld Shadow-Square Terminator Microclimates: deterministic dawn mist,
// grazing specular ground dew glint, dusk cooling-front gusts, WCAG 2.2 AA directional
// phase captions, and a dedicated MessagePort bridge driving `TerminatorWeatherPass.setRepairedMask`.
// Heavy modules stay behind a dynamic import so default pages add zero bytes and zero CPU.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { TerminatorWeatherController } from '../weather-terminator/boot.ts';

export const TERMINATOR_WEATHER_FLAG = 'terminator-weather';

const TERMINATOR_WEATHER_PORT_FLAG = '__arcwardTerminatorWeatherPort';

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
  name: TERMINATOR_WEATHER_FLAG,
  defaults: { group: 'living-ring', order: 7 },
  task: 'terminator-microclimate',
  hub: {
    label: 'Terminator Weather',
    milestone: 'm3-living-ring',
    description: 'Shadow-square dawn mist, dew glint & dusk cooling gusts.',
  },
  turnsOn:
    'Ringworld shadow-square terminator microclimates: dawn mist, dew glint, dusk cooling gusts, and directional captions',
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
          worker.postMessage({ [TERMINATOR_WEATHER_PORT_FLAG]: true, port: entry.port2 }, [
            entry.port2,
          ]);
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
    let controller: TerminatorWeatherController | undefined;

    mountLazyFlag(
      () => import('../weather-terminator/boot.ts'),
      ({ attachTerminatorWeather }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachTerminatorWeather(app, { renderPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closePortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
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
