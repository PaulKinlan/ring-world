// AudioDirector-compatible host controller for `DesertCanyonProcessor`
// (`arcward-desert-canyon`, 22nd registered procedural AudioWorklet).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeDesertCanyonTargets,
  DESERT_CANYON_PROCESSOR_NAME,
  type DesertCanyonSample,
  type DesertCanyonSampleInput,
  type DesertCanyonStats,
  type DesertCanyonTargets,
  emptyDesertCanyonSample,
  mergeDesertCanyonSample,
  sanitizeDesertCanyonSample,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartDesertCanyonOptions {
  readonly initialSample?: Readonly<DesertCanyonSampleInput>;
  readonly workletUrl?: string;
}

export interface DesertCanyonHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<DesertCanyonSample>;
  readonly targets: Readonly<DesertCanyonTargets>;
  setSample(patch: Readonly<DesertCanyonSampleInput>): DesertCanyonTargets;
  triggerCrackle(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<DesertCanyonStats>;
  stop(): void;
}

const EMPTY_STATS: DesertCanyonStats = {
  blocks: 0,
  activeCrackles: 0,
  crackleCount: 0,
  duneEnv: 0,
  whistleEnv: 0,
  saltationEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `DesertCanyonProcessor` (`arcward-desert-canyon`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startDesertCanyon(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartDesertCanyonOptions | null = {},
): DesertCanyonHandle {
  const safeOpts: StartDesertCanyonOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: DesertCanyonSample = sanitizeDesertCanyonSample(
    safeOpts.initialSample,
    emptyDesertCanyonSample(),
  );
  let targets: DesertCanyonTargets = computeDesertCanyonTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: DesertCanyonStats) => void>();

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
      const created = new WorkletCtor(ctx, DESERT_CANYON_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.desert_canyon.processor' });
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
          activeCrackles:
            typeof msg.activeCrackles === 'number' && Number.isFinite(msg.activeCrackles)
              ? msg.activeCrackles
              : 0,
          crackleCount:
            typeof msg.crackleCount === 'number' && Number.isFinite(msg.crackleCount)
              ? msg.crackleCount
              : 0,
          duneEnv:
            typeof msg.duneEnv === 'number' && Number.isFinite(msg.duneEnv) ? msg.duneEnv : 0,
          whistleEnv:
            typeof msg.whistleEnv === 'number' && Number.isFinite(msg.whistleEnv)
              ? msg.whistleEnv
              : 0,
          saltationEnv:
            typeof msg.saltationEnv === 'number' && Number.isFinite(msg.saltationEnv)
              ? msg.saltationEnv
              : 0,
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
        obs.event('audio.desert_canyon.init', {
          generatorId: sample.generatorId,
          biomeMode: targets.biomeMode,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.desert_canyon.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<DesertCanyonSample> {
      return sample;
    },
    get targets(): Readonly<DesertCanyonTargets> {
      return targets;
    },
    setSample(patch): DesertCanyonTargets {
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeDesertCanyonSample(sample, patch);
      targets = computeDesertCanyonTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerCrackle(strength = 0.75, pan = 0): void {
      if (stopped) return;
      const safeStrength = Number.isFinite(strength) ? Math.max(0, Math.min(2, strength)) : 0.75;
      const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
      postQuietly({ type: 'crackle', strength: safeStrength, pan: safePan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<DesertCanyonStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<DesertCanyonStats>((resolve) => {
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
