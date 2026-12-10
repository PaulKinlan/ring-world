// AudioDirector-compatible host controller for `BuildersGateProcessor`
// (`arcward-builders-gate`, 24th registered procedural AudioWorklet, M6 Beyond the Ring).
import { obs } from '@arcward/obs';
import {
  BUILDERS_GATE_PROCESSOR_NAME,
  type BuildersGateSample,
  type BuildersGateSampleInput,
  type BuildersGateStats,
  type BuildersGateTargets,
  computeBuildersGateTargets,
  emptyBuildersGateSample,
  mergeBuildersGateSample,
  sanitizeBuildersGateSample,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartBuildersGateOptions {
  readonly initialSample?: Readonly<BuildersGateSampleInput>;
  readonly workletUrl?: string;
}

export interface BuildersGateHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<BuildersGateSample>;
  readonly targets: Readonly<BuildersGateTargets>;
  setSample(patch: Readonly<BuildersGateSampleInput>): BuildersGateTargets;
  triggerHarmonicSurge(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<BuildersGateStats>;
  stop(): void;
}

const EMPTY_STATS: BuildersGateStats = {
  blocks: 0,
  activeSurges: 0,
  surgeCount: 0,
  choirEnv: 0,
  hushEnv: 0,
  railEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `BuildersGateProcessor` (`arcward-builders-gate`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startBuildersGate(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartBuildersGateOptions = {},
): BuildersGateHandle {
  const sample: BuildersGateSample = sanitizeBuildersGateSample(
    opts.initialSample,
    emptyBuildersGateSample(),
  );
  let targets: BuildersGateTargets = computeBuildersGateTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: BuildersGateStats) => void>();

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
      const WorkletCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof WorkletCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor unavailable');
      }
      const created = new WorkletCtor(ctx, BUILDERS_GATE_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
        },
      });
      created.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'stats') return;
        const id = typeof msg.id === 'number' ? msg.id : 0;
        const resolve = statsWaiters.get(id);
        if (!resolve) return;
        statsWaiters.delete(id);
        resolve({
          blocks: typeof msg.blocks === 'number' ? msg.blocks : 0,
          activeSurges: typeof msg.activeSurges === 'number' ? msg.activeSurges : 0,
          surgeCount: typeof msg.surgeCount === 'number' ? msg.surgeCount : 0,
          choirEnv: typeof msg.choirEnv === 'number' ? msg.choirEnv : 0,
          hushEnv: typeof msg.hushEnv === 'number' ? msg.hushEnv : 0,
          railEnv: typeof msg.railEnv === 'number' ? msg.railEnv : 0,
          peakAbs: typeof msg.peakAbs === 'number' ? msg.peakAbs : 0,
        });
      };

      const target = destination ?? ctx.destination;
      try {
        created.connect(target);
      } catch (err: unknown) {
        try {
          created.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore close error.
        }
        throw err;
      }

      node = created;
      try {
        obs.event('audio.builders_gate.init', {
          phase: sample.phase,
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
          obs.error(err, { where: 'audio.builders_gate.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<BuildersGateSample> {
      return sample;
    },
    get targets(): Readonly<BuildersGateTargets> {
      return targets;
    },
    setSample(patch): BuildersGateTargets {
      if (stopped) return targets;
      mergeBuildersGateSample(sample, patch);
      targets = computeBuildersGateTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerHarmonicSurge(strength = 0.8, pan = 0): void {
      if (stopped) return;
      postQuietly({ type: 'surge', strength, pan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<BuildersGateStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<BuildersGateStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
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
      if (node) {
        try {
          node.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore already-closed port.
        }
        try {
          node.disconnect();
        } catch {
          // Ignore already-disconnected node.
        }
        node = null;
      }
    },
  };
}
