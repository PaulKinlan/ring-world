// ?flags=underground-caves (#1111, docs/design/16-caves-and-underground.md, 25-audio.md):
// Couples dug tunnels & subterranean caverns with the auto-discovered bioluminescent mineral/fungal
// render pass (`packages/render/src/underground-caves/pass.ts`) and dynamic `CaveReverb` acoustic
// impulse depth scaling. Strictly OFF by default with minimal bundle cost when inactive.
import { obs } from '@arcward/obs';
import { type App, defaultWorkers } from '../app.ts';
import { createAudioGestureUnlock } from '../audio/gesture-unlock.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export type {
  CaveAcousticInput,
  CaveAcousticState,
  CaveDensitySampler,
  CaveEnclosureProbeResult,
  NaturalCaveProbeResult,
  NaturalCaveWorldgenApi,
} from '../underground-caves/acoustics.ts';

export const UNDERGROUND_CAVES_FLAG = 'underground-caves';
export const UNDERGROUND_CAVE_ACOUSTICS_EVENT = 'arcward:underground-cave-acoustics';

interface PendingRenderPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingRenderPort[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: UNDERGROUND_CAVES_FLAG,
  defaults: { group: 'living-ring', order: 5 },
  task: 'underground-caves',
  hub: {
    label: 'Underground Caves',
    milestone: 'm4-transit-lore-building',
    description: 'Bioluminescent mineral/fungal caverns & dynamic CaveReverb acoustics.',
  },
  turnsOn:
    'subterranean bioluminescent mineral/fungal cavern glow pass and dynamic CaveReverb acoustic coupling',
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
          worker.postMessage({ __arcwardUndergroundCavesPort: true, port: entry.port2 }, [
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
  apply(app: App) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    if (typeof window === 'undefined') {
      if (renderPort) closePortQuietly(renderPort);
      return undefined;
    }

    // If `?flags=audio-soundscape` is already enabled, avoid spinning up a second AudioContext.
    const soundscapeAlreadyActive =
      typeof window.location?.search === 'string' &&
      new URLSearchParams(window.location.search)
        .getAll('flags')
        .some((v) => v.split(',').some((t) => t.trim() === 'audio-soundscape'));

    let stopped = false;
    let teardown: (() => void) | undefined;
    const gesture = soundscapeAlreadyActive
      ? null
      : createAudioGestureUnlock('flag.underground-caves');

    mountLazyFlag(
      () => import('../underground-caves/boot.ts'),
      ({ attachUndergroundCaves }) => {
        if (stopped) {
          if (renderPort) {
            closePortQuietly(renderPort);
            renderPort = null;
          }
          return;
        }
        const port = renderPort;
        renderPort = null;
        teardown = attachUndergroundCaves(app, port, gesture);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { where: 'flag.underground-caves' });
          if (renderPort) {
            closePortQuietly(renderPort);
            renderPort = null;
          }
          gesture?.dispose();
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
      if (renderPort) {
        closePortQuietly(renderPort);
        renderPort = null;
      }
      gesture?.dispose();
    };
  },
};

export default flag;
