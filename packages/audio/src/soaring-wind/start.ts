// AudioDirector-compatible host controller for `SoaringWindProcessor`
// (`arcward-soaring-wind`, 26th procedural AudioWorklet, M2/M6 High-Altitude Soaring).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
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
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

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
  opts: StartSoaringWindOptions | null = {},
): SoaringWindHandle {
  const safeOpts: StartSoaringWindOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: SoaringWindSample = sanitizeSoaringWindSample(
    safeOpts.initialSample,
    emptySoaringWindSample(),
  );
  let targets: SoaringWindTargets = computeSoaringWindTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: SoaringWindStats) => void>();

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
      const created = new WorkletCtor(ctx, SOARING_WIND_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.soaring_wind.processor' });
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
        const data = (ev as { data?: { type?: string; id?: number; stats?: SoaringWindStats } })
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
          obs.error(err, { where: 'audio.soaring_wind.init' });
        } catch {
          // Isolate telemetry errors.
        }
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
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeSoaringWindSample(sample, patch);
      targets = computeSoaringWindTargets(sample);
      postQuietly({ type: 'sample', sample: { ...sample } });
      return targets;
    },
    triggerThermalGust(strength = 0.75, pan = 0) {
      if (stopped || targets.vacuumSilent) return;
      const safeStrength = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0.75;
      const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
      postQuietly({ type: 'gust', strength: safeStrength, pan: safePan });
    },
    reset() {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats() {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const activeNode = node;
      const id = nextStatsId++;
      return new Promise<SoaringWindStats>((resolve) => {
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
