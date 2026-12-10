// AudioDirector-compatible host controller for `SoaringWindProcessor`
// (`arcward-soaring-wind`, 26th procedural AudioWorklet, M2/M6 High-Altitude Soaring).
import { obs } from '@arcward/obs';
import {
  computeSoaringWindTargets,
  emptySoaringWindSample,
  mergeSoaringWindSample,
  SOARING_WIND_PROCESSOR_NAME,
  type SoaringWindSample,
  type SoaringWindSampleInput,
  type SoaringWindStats,
  type SoaringWindTargets,
  sanitizeSoaringWindSample,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartSoaringWindOptions {
  readonly initialSample?: Readonly<SoaringWindSampleInput>;
  readonly workletUrl?: string;
}

export interface SoaringWindHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<SoaringWindSample>;
  readonly targets: Readonly<SoaringWindTargets>;
  setSample(patch: Readonly<SoaringWindSampleInput>): SoaringWindTargets;
  triggerThermalGust(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<SoaringWindStats>;
  stop(): void;
}

const EMPTY_STATS: SoaringWindStats = {
  blocks: 0,
  activeGusts: 0,
  gustCount: 0,
  whistleEnv: 0,
  thermalEnv: 0,
  cloudEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `SoaringWindProcessor` (`arcward-soaring-wind`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startSoaringWind(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartSoaringWindOptions = {},
): SoaringWindHandle {
  const sample: SoaringWindSample = sanitizeSoaringWindSample(
    opts.initialSample,
    emptySoaringWindSample(),
  );
  let targets: SoaringWindTargets = computeSoaringWindTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: SoaringWindStats) => void>();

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
      const created = new AudioWorkletNode(ctx, SOARING_WIND_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = (ev as { data?: { type?: string; id?: number; stats?: SoaringWindStats } })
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
        obs.error(err, { where: 'audio.soaring_wind.init' });
      }
      throw err;
    });

  const handle: SoaringWindHandle = {
    ready,
    get sample() {
      return sample;
    },
    get targets() {
      return targets;
    },
    setSample(patch) {
      mergeSoaringWindSample(sample, patch);
      targets = computeSoaringWindTargets(sample);
      postQuietly({ type: 'sample', sample: { ...sample } });
      return targets;
    },
    triggerThermalGust(strength = 0.75, pan = 0) {
      if (stopped || targets.vacuumSilent) return;
      postQuietly({ type: 'gust', strength, pan });
    },
    reset() {
      postQuietly({ type: 'reset' });
    },
    stats() {
      if (stopped || !node) return Promise.resolve(EMPTY_STATS);
      const activeNode = node;
      const id = nextStatsId++;
      return new Promise<SoaringWindStats>((resolve) => {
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
