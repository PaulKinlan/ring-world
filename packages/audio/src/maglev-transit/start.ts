// AudioDirector-compatible host controller for `TransitMaglevProcessor`
// (`arcward-transit-maglev`, M4 Under-Floor Tube & Rim-Wall Maglev Transit AudioWorklet).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeTransitMaglevTargets,
  emptyTransitMaglevSample,
  mergeTransitMaglevSample,
  sanitizeTransitMaglevSample,
  TRANSIT_MAGLEV_PROCESSOR_NAME,
  type TransitMaglevSample,
  type TransitMaglevSampleInput,
  type TransitMaglevStats,
  type TransitMaglevTargets,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartTransitMaglevOptions {
  readonly initialSample?: Readonly<TransitMaglevSampleInput>;
  readonly workletUrl?: string;
}

export interface TransitMaglevHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<TransitMaglevSample>;
  readonly targets: Readonly<TransitMaglevTargets>;
  setSample(patch: Readonly<TransitMaglevSampleInput>): TransitMaglevTargets;
  triggerStationDetent(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<TransitMaglevStats>;
  stop(): void;
}

const EMPTY_STATS: TransitMaglevStats = {
  blocks: 0,
  activeDetents: 0,
  detentCount: 0,
  coilEnv: 0,
  tubeEnv: 0,
  rimEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `TransitMaglevProcessor` (`arcward-transit-maglev`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('craft')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startTransitMaglev(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartTransitMaglevOptions | null = {},
): TransitMaglevHandle {
  const safeOpts: StartTransitMaglevOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: TransitMaglevSample = sanitizeTransitMaglevSample(
    safeOpts.initialSample,
    emptyTransitMaglevSample(),
  );
  let targets: TransitMaglevTargets = computeTransitMaglevTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: TransitMaglevStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const url =
    typeof safeOpts.workletUrl === 'string' && safeOpts.workletUrl.length > 0
      ? safeOpts.workletUrl
      : WORKLET_URL;
  const loadModule = (): Promise<void> => {
    if (isClosed()) {
      return Promise.reject(new Error('AudioContext is closed'));
    }
    if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      return Promise.reject(new Error('AudioWorklet unavailable on AudioContext'));
    }
    let byUrl = loadedModules.get(ctx);
    if (!byUrl) {
      byUrl = new Map<string, Promise<void>>();
      loadedModules.set(ctx, byUrl);
    }
    let promise = byUrl.get(url);
    if (!promise) {
      promise = Promise.resolve()
        .then(() => addTrustedAudioWorkletModule(ctx, url))
        .catch((err: unknown) => {
          byUrl?.delete(url);
          throw err;
        });
      byUrl.set(url, promise);
    }
    return promise;
  };

  const teardownNode = (active: AudioWorkletNode): void => {
    try {
      active.onprocessorerror = null;
    } catch {
      // Ignore handler cleanup error.
    }
    try {
      active.port.onmessage = null;
    } catch {
      // Ignore handler cleanup error.
    }
    try {
      active.port.postMessage({ type: 'stop' });
    } catch {
      // Ignore already-closed port.
    }
    try {
      active.port.close?.();
    } catch {
      // Ignore already-closed port.
    }
    try {
      active.disconnect();
    } catch {
      // Ignore already-disconnected node.
    }
  };

  const postQuietly = (msg: Record<string, unknown>): void => {
    if (!node || stopped) return;
    try {
      node.port.postMessage(msg);
    } catch {
      // Isolate closed-port errors.
    }
  };

  const ready = loadModule()
    .then(() => {
      if (stopped || isClosed()) return;
      const WorkletCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof WorkletCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor unavailable');
      }
      const created = new WorkletCtor(ctx, TRANSIT_MAGLEV_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.transit_maglev.processor' });
        } catch {
          // Isolate telemetry errors.
        }
        if (node === created) {
          node = null;
          for (const resolve of statsWaiters.values()) {
            resolve({ ...EMPTY_STATS });
          }
          statsWaiters.clear();
          teardownNode(created);
        }
      };
      created.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'stats') return;
        const id = typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0;
        const resolve = statsWaiters.get(id);
        if (!resolve) return;
        statsWaiters.delete(id);
        resolve({
          blocks: typeof msg.blocks === 'number' && Number.isFinite(msg.blocks) ? msg.blocks : 0,
          activeDetents:
            typeof msg.activeDetents === 'number' && Number.isFinite(msg.activeDetents)
              ? msg.activeDetents
              : 0,
          detentCount:
            typeof msg.detentCount === 'number' && Number.isFinite(msg.detentCount)
              ? msg.detentCount
              : 0,
          coilEnv:
            typeof msg.coilEnv === 'number' && Number.isFinite(msg.coilEnv) ? msg.coilEnv : 0,
          tubeEnv:
            typeof msg.tubeEnv === 'number' && Number.isFinite(msg.tubeEnv) ? msg.tubeEnv : 0,
          rimEnv: typeof msg.rimEnv === 'number' && Number.isFinite(msg.rimEnv) ? msg.rimEnv : 0,
          peakAbs:
            typeof msg.peakAbs === 'number' && Number.isFinite(msg.peakAbs) ? msg.peakAbs : 0,
        });
      };

      const target = destination ?? ctx.destination;
      try {
        created.connect(target);
      } catch (err: unknown) {
        teardownNode(created);
        throw err;
      }

      if (stopped || isClosed()) {
        teardownNode(created);
        return;
      }

      node = created;
      try {
        obs.event('audio.transit_maglev.init', {
          lineMode: sample.lineMode,
          cabinPressurized: sample.cabinPressurized,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.transit_maglev.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<TransitMaglevSample> {
      return sample;
    },
    get targets(): Readonly<TransitMaglevTargets> {
      return targets;
    },
    setSample(patch): TransitMaglevTargets {
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeTransitMaglevSample(sample, patch);
      targets = computeTransitMaglevTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerStationDetent(strength = 0.8, pan = 0): void {
      if (stopped) return;
      const safeStrength = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0.8;
      const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
      postQuietly({ type: 'detent', strength: safeStrength, pan: safePan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<TransitMaglevStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<TransitMaglevStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve({ ...EMPTY_STATS });
        }, STATS_TIMEOUT_MS);
        (timeout as { unref?: () => void }).unref?.();
        statsWaiters.set(id, (res) => {
          clearTimeout(timeout);
          resolve(res);
        });
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          clearTimeout(timeout);
          statsWaiters.delete(id);
          resolve({ ...EMPTY_STATS });
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve({ ...EMPTY_STATS });
      }
      statsWaiters.clear();
      const active = node;
      node = null;
      if (active) {
        teardownNode(active);
      }
    },
  };
}
