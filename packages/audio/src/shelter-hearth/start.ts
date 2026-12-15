// AudioDirector-compatible host controller for `ShelterHearthProcessor`
// (`arcward-shelter-hearth`, 23rd registered procedural AudioWorklet, M5).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeShelterHearthTargets,
  emptyShelterHearthSample,
  mergeShelterHearthSample,
  SHELTER_HEARTH_PROCESSOR_NAME,
  type ShelterHearthSample,
  type ShelterHearthSampleInput,
  type ShelterHearthStats,
  type ShelterHearthTargets,
  sanitizeShelterHearthSample,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartShelterHearthOptions {
  readonly initialSample?: Readonly<ShelterHearthSampleInput>;
  readonly workletUrl?: string;
}

export interface ShelterHearthHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<ShelterHearthSample>;
  readonly targets: Readonly<ShelterHearthTargets>;
  setSample(patch: Readonly<ShelterHearthSampleInput>): ShelterHearthTargets;
  triggerEmberPop(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<ShelterHearthStats>;
  stop(): void;
}

const EMPTY_STATS: ShelterHearthStats = {
  blocks: 0,
  activeEmbers: 0,
  emberCount: 0,
  emberEnv: 0,
  stormEnv: 0,
  creakEnv: 0,
  beaconEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `ShelterHearthProcessor` (`arcward-shelter-hearth`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startShelterHearth(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartShelterHearthOptions | null = {},
): ShelterHearthHandle {
  const safeOpts: StartShelterHearthOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: ShelterHearthSample = sanitizeShelterHearthSample(
    safeOpts.initialSample,
    emptyShelterHearthSample(),
  );
  let targets: ShelterHearthTargets = computeShelterHearthTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: ShelterHearthStats) => void>();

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
      const created = new WorkletCtor(ctx, SHELTER_HEARTH_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.shelter_hearth.processor' });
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
          activeEmbers:
            typeof msg.activeEmbers === 'number' && Number.isFinite(msg.activeEmbers)
              ? msg.activeEmbers
              : 0,
          emberCount:
            typeof msg.emberCount === 'number' && Number.isFinite(msg.emberCount)
              ? msg.emberCount
              : 0,
          emberEnv:
            typeof msg.emberEnv === 'number' && Number.isFinite(msg.emberEnv) ? msg.emberEnv : 0,
          stormEnv:
            typeof msg.stormEnv === 'number' && Number.isFinite(msg.stormEnv) ? msg.stormEnv : 0,
          creakEnv:
            typeof msg.creakEnv === 'number' && Number.isFinite(msg.creakEnv) ? msg.creakEnv : 0,
          beaconEnv:
            typeof msg.beaconEnv === 'number' && Number.isFinite(msg.beaconEnv) ? msg.beaconEnv : 0,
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
        obs.event('audio.shelter_hearth.init', {
          material: sample.material,
          hearthLit: sample.hearthLit,
          pressurized: sample.pressurized,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.shelter_hearth.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<ShelterHearthSample> {
      return sample;
    },
    get targets(): Readonly<ShelterHearthTargets> {
      return targets;
    },
    setSample(patch): ShelterHearthTargets {
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeShelterHearthSample(sample, patch);
      targets = computeShelterHearthTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerEmberPop(strength = 0.72, pan = 0): void {
      if (stopped) return;
      const safeStrength = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0.72;
      const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
      postQuietly({ type: 'ember', strength: safeStrength, pan: safePan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<ShelterHearthStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<ShelterHearthStats>((resolve) => {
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
