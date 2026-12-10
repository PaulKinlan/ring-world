// AudioDirector-compatible host controller for `ExcavationBedProcessor`
// (`arcward-excavation-bed`, 27th procedural AudioWorklet, M5 Excavation & Stratum Fracture).
import { obs } from '@arcward/obs';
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

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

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
  opts: StartExcavationBedOptions = {},
): ExcavationBedHandle {
  const sample: ExcavationBedSample = sanitizeExcavationBedSample(
    opts.initialSample,
    emptyExcavationBedSample(),
  );
  let targets: ExcavationBedTargets = computeExcavationBedTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: ExcavationBedStats) => void>();

  const url = opts.workletUrl ?? WORKLET_URL;
  const loadModule = (): Promise<void> => {
    if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      return Promise.reject(new Error('AudioWorklet unavailable on AudioContext'));
    }
    let promise = loadedContexts.get(ctx);
    if (!promise) {
      promise = ctx.audioWorklet.addModule(url).catch((err: unknown) => {
        loadedContexts.delete(ctx);
        throw err;
      });
      loadedContexts.set(ctx, promise);
    }
    return promise;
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
      if (stopped) return;
      const created = new AudioWorkletNode(ctx, EXCAVATION_BED_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = (ev as { data?: { type?: string; id?: number; stats?: ExcavationBedStats } })
          ?.data;
        if (data?.type === 'stats' && typeof data.id === 'number') {
          const resolve = statsWaiters.get(data.id);
          if (resolve) {
            statsWaiters.delete(data.id);
            resolve(data.stats ?? EMPTY_STATS);
          }
        }
      };
      try {
        created.connect(destination ?? ctx.destination);
      } catch (err) {
        try {
          created.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore teardown errors.
        }
        try {
          created.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        throw err;
      }
      node = created;
      postQuietly({ type: 'sample', sample: { ...sample } });
    })
    .catch((err: unknown) => {
      if (!stopped) {
        obs.error(err, { where: 'audio.excavation_bed.init' });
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
      mergeExcavationBedSample(sample, patch);
      targets = computeExcavationBedTargets(sample);
      postQuietly({ type: 'sample', sample: { ...sample } });
      return targets;
    },
    triggerFractureBurst(stratum = sample.stratum, strength = 0.8, pan = sample.pan) {
      if (stopped) return;
      postQuietly({ type: 'burst', stratum, strength, pan });
    },
    triggerGlassGuardPing(strength = 0.85, pan = 0) {
      if (stopped) return;
      postQuietly({ type: 'glass-guard', strength, pan });
    },
    reset() {
      postQuietly({ type: 'reset' });
    },
    stats() {
      if (stopped || !node) return Promise.resolve(EMPTY_STATS);
      const activeNode = node;
      const id = nextStatsId++;
      return new Promise<ExcavationBedStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          activeNode.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve(EMPTY_STATS);
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve(EMPTY_STATS);
      }
      statsWaiters.clear();
      if (node) {
        const active = node;
        node = null;
        try {
          active.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore port close errors.
        }
        try {
          active.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        active.port.onmessage = null;
      }
    },
  };

  return handle;
}
