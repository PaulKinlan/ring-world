// AudioDirector-compatible host controller for `ExcavationBedProcessor`
// (`arcward-excavation-bed`, 27th procedural AudioWorklet, M5 Excavation & Stratum Fracture).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeExcavationBedTargets,
  EXCAVATION_BED_PROCESSOR_NAME,
  type ExcavationBedSample,
  type ExcavationBedSampleInput,
  type ExcavationBedStats,
  type ExcavationBedTargets,
  type ExcavationStratum,
  emptyExcavationBedSample,
  mergeExcavationBedSample,
  sanitizeExcavationBedSample,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartExcavationBedOptions {
  readonly initialSample?: Readonly<ExcavationBedSampleInput>;
  readonly workletUrl?: string;
}

export interface ExcavationBedHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<ExcavationBedSample>;
  readonly targets: Readonly<ExcavationBedTargets>;
  setSample(patch: Readonly<ExcavationBedSampleInput>): ExcavationBedTargets;
  triggerFractureBurst(stratum?: ExcavationStratum, strength?: number, pan?: number): void;
  triggerGlassGuardPing(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<ExcavationBedStats>;
  stop(): void;
}

const EMPTY_STATS: ExcavationBedStats = {
  blocks: 0,
  activeVoices: 0,
  burstCount: 0,
  glassGuardCount: 0,
  crunchEnv: 0,
  dustEnv: 0,
  alloyEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `ExcavationBedProcessor` (`arcward-excavation-bed`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('survival')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startExcavationBed(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartExcavationBedOptions | null = {},
): ExcavationBedHandle {
  const safeOpts: StartExcavationBedOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: ExcavationBedSample = sanitizeExcavationBedSample(
    safeOpts.initialSample,
    emptyExcavationBedSample(),
  );
  let targets: ExcavationBedTargets = computeExcavationBedTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: ExcavationBedStats) => void>();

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
      // Ignore port close errors.
    }
    try {
      active.port.close?.();
    } catch {
      // Ignore port close errors.
    }
    try {
      active.disconnect();
    } catch {
      // Ignore disconnect errors.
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
      const created = new WorkletCtor(ctx, EXCAVATION_BED_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.excavation_bed.processor' });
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
      created.port.onmessage = (ev: MessageEvent) => {
        const data = (ev as { data?: { type?: string; id?: number; stats?: ExcavationBedStats } })
          ?.data;
        if (data?.type === 'stats' && typeof data.id === 'number' && Number.isFinite(data.id)) {
          const resolve = statsWaiters.get(data.id);
          if (resolve) {
            statsWaiters.delete(data.id);
            resolve(data.stats ?? { ...EMPTY_STATS });
          }
        }
      };
      try {
        created.connect(destination ?? ctx.destination);
      } catch (err) {
        teardownNode(created);
        throw err;
      }
      if (stopped || isClosed()) {
        teardownNode(created);
        return;
      }
      node = created;
      postQuietly({ type: 'sample', sample: { ...sample } });
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.excavation_bed.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  const handle: ExcavationBedHandle = {
    ready,
    get sample() {
      return sample;
    },
    get targets() {
      return targets;
    },
    setSample(patch) {
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeExcavationBedSample(sample, patch);
      targets = computeExcavationBedTargets(sample);
      postQuietly({ type: 'sample', sample: { ...sample } });
      return targets;
    },
    triggerFractureBurst(stratum = sample.stratum, strength = 0.8, pan = sample.pan) {
      if (stopped) return;
      const safeStrength = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0.8;
      const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
      postQuietly({ type: 'burst', stratum, strength: safeStrength, pan: safePan });
    },
    triggerGlassGuardPing(strength = 0.85, pan = 0) {
      if (stopped) return;
      const safeStrength = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0.85;
      const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
      postQuietly({ type: 'glass-guard', strength: safeStrength, pan: safePan });
    },
    reset() {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats() {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const activeNode = node;
      const id = nextStatsId++;
      return new Promise<ExcavationBedStats>((resolve) => {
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
          activeNode.port.postMessage({ type: 'stats', id });
        } catch {
          clearTimeout(timeout);
          statsWaiters.delete(id);
          resolve({ ...EMPTY_STATS });
        }
      });
    },
    stop() {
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

  return handle;
}
