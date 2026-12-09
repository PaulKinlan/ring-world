// AudioDirector-compatible host controller for `CylinderResonanceProcessor` (`arcward-cylinder-resonance`).
import { obs } from '@arcward/obs';
import {
  CYLINDER_RESONANCE_PROCESSOR_NAME,
  type CylinderResonanceSample,
  type CylinderResonanceStats,
  type CylinderResonanceTargets,
  computeCylinderResonanceTargets,
  emptyCylinderResonanceSample,
  mergeCylinderResonanceSample,
  sanitizeCylinderResonanceSample,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartCylinderResonanceOptions {
  readonly initialSample?: Readonly<Partial<CylinderResonanceSample>>;
  readonly workletUrl?: string;
}

export interface CylinderResonanceHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<CylinderResonanceSample>;
  readonly targets: Readonly<CylinderResonanceTargets>;
  setSample(patch: Readonly<Partial<CylinderResonanceSample>>): CylinderResonanceTargets;
  reset(): void;
  stats(): Promise<CylinderResonanceStats>;
  stop(): void;
}

/**
 * Starts `CylinderResonanceProcessor` (`arcward-cylinder-resonance`) on `ctx` and connects directly
 * into `destination` (e.g. `director.categoryInput('soundscape')` or `ctx.destination`). Never closes `ctx`.
 */
export function startCylinderResonance(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartCylinderResonanceOptions = {},
): CylinderResonanceHandle {
  const sample: CylinderResonanceSample = sanitizeCylinderResonanceSample(
    opts.initialSample,
    emptyCylinderResonanceSample(),
  );
  let targets: CylinderResonanceTargets = computeCylinderResonanceTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: CylinderResonanceStats) => void>();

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
      const created = new WorkletCtor(ctx, CYLINDER_RESONANCE_PROCESSOR_NAME, {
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
          coriolisEnv: typeof msg.coriolisEnv === 'number' ? msg.coriolisEnv : 0,
          windowEnv: typeof msg.windowEnv === 'number' ? msg.windowEnv : 0,
          axialEnv: typeof msg.axialEnv === 'number' ? msg.axialEnv : 0,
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
        obs.event('audio.cylinder_resonance.init', {
          ends: sample.ends,
          bands: sample.bands,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.cylinder_resonance.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<CylinderResonanceSample> {
      return sample;
    },
    get targets(): Readonly<CylinderResonanceTargets> {
      return targets;
    },
    setSample(patch): CylinderResonanceTargets {
      if (stopped) return targets;
      mergeCylinderResonanceSample(sample, patch);
      targets = computeCylinderResonanceTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<CylinderResonanceStats> {
      if (stopped || !node) {
        return Promise.resolve({
          blocks: 0,
          coriolisEnv: 0,
          windowEnv: 0,
          axialEnv: 0,
          peakAbs: 0,
        });
      }
      const id = nextStatsId++;
      return new Promise<CylinderResonanceStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({
            blocks: 0,
            coriolisEnv: 0,
            windowEnv: 0,
            axialEnv: 0,
            peakAbs: 0,
          });
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve({
          blocks: 0,
          coriolisEnv: 0,
          windowEnv: 0,
          axialEnv: 0,
          peakAbs: 0,
        });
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
