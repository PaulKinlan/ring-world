// AudioDirector-compatible host controller for `ShelterHearthProcessor`
// (`arcward-shelter-hearth`, 23rd registered procedural AudioWorklet, M5).
import { obs } from '@arcward/obs';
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

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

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
  opts: StartShelterHearthOptions = {},
): ShelterHearthHandle {
  const sample: ShelterHearthSample = sanitizeShelterHearthSample(
    opts.initialSample,
    emptyShelterHearthSample(),
  );
  let targets: ShelterHearthTargets = computeShelterHearthTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: ShelterHearthStats) => void>();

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
      const created = new WorkletCtor(ctx, SHELTER_HEARTH_PROCESSOR_NAME, {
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
          activeEmbers: typeof msg.activeEmbers === 'number' ? msg.activeEmbers : 0,
          emberCount: typeof msg.emberCount === 'number' ? msg.emberCount : 0,
          emberEnv: typeof msg.emberEnv === 'number' ? msg.emberEnv : 0,
          stormEnv: typeof msg.stormEnv === 'number' ? msg.stormEnv : 0,
          creakEnv: typeof msg.creakEnv === 'number' ? msg.creakEnv : 0,
          beaconEnv: typeof msg.beaconEnv === 'number' ? msg.beaconEnv : 0,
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
      if (stopped) return targets;
      mergeShelterHearthSample(sample, patch);
      targets = computeShelterHearthTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerEmberPop(strength = 0.72, pan = 0): void {
      if (stopped) return;
      postQuietly({ type: 'ember', strength, pan });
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
