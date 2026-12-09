// Host controller for the Habitat & Biome Micro-Soundscape AudioWorklet (`AudioDirector`-compatible).
import { obs } from '@arcward/obs';
import {
  emptyHabitatAcousticsParams,
  HABITAT_ACOUSTICS_PROCESSOR_NAME,
  type HabitatAcousticProfile,
  type HabitatAcousticsParams,
  type HabitatAcousticsStats,
  type HabitatRingInput,
  habitatProfileFromRing,
  sanitizeHabitatAcousticsParams,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartHabitatAcousticsOptions {
  readonly ring?: HabitatRingInput | null;
  readonly initialParams?: Readonly<Partial<HabitatAcousticsParams>>;
  readonly workletUrl?: string;
}

export interface HabitatAcousticsHandle {
  readonly ready: Promise<void>;
  readonly profile: Readonly<HabitatAcousticProfile>;
  setParams(patch: Readonly<Partial<HabitatAcousticsParams>>): void;
  setRing(ring: HabitatRingInput | null | undefined): HabitatAcousticProfile;
  stats(): Promise<HabitatAcousticsStats>;
  stop(): void;
}

/**
 * Starts `HabitatAcousticsProcessor` on `ctx` and connects directly into `destination`
 * (e.g. `director.categoryInput('ambience')` or `ctx.destination`). Never closes `ctx` on `stop()`.
 */
export function startHabitatAcoustics(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartHabitatAcousticsOptions = {},
): HabitatAcousticsHandle {
  let profile: HabitatAcousticProfile = habitatProfileFromRing(opts.ring);
  let params: HabitatAcousticsParams = sanitizeHabitatAcousticsParams(
    opts.initialParams,
    emptyHabitatAcousticsParams(),
  );
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: HabitatAcousticsStats) => void>();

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

  const ready = loadModule()
    .then(() => {
      if (stopped) return;
      const WorkletCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof WorkletCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor unavailable');
      }
      const created = new WorkletCtor(ctx, HABITAT_ACOUSTICS_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          profile,
          initialParams: params,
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
          isEnclosedCylinder: Boolean(msg.isEnclosedCylinder),
          rt60S: typeof msg.rt60S === 'number' ? msg.rt60S : profile.rt60S,
          activeChirps: typeof msg.activeChirps === 'number' ? msg.activeChirps : 0,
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
        obs.event('audio.habitat.init', {
          enclosed: profile.isEnclosedCylinder,
          rt60S: Math.round(profile.rt60S * 100) / 100,
          bands: profile.bands,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.habitat-acoustics.start' });
        } catch {
          // Ignore telemetry error.
        }
      }
      throw err;
    });

  return {
    ready,
    get profile() {
      return profile;
    },
    setParams(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      params = sanitizeHabitatAcousticsParams(patch, params);
      if (node) {
        try {
          node.port.postMessage({ type: 'params', patch: params });
        } catch {
          // Ignore closed port.
        }
      }
    },
    setRing(ring) {
      profile = habitatProfileFromRing(ring);
      if (!stopped && node) {
        try {
          node.port.postMessage({ type: 'profile', profile });
        } catch {
          // Ignore closed port.
        }
      }
      return profile;
    },
    stats() {
      if (stopped || !node) {
        return Promise.resolve({
          blocks: 0,
          isEnclosedCylinder: profile.isEnclosedCylinder,
          rt60S: profile.rt60S,
          activeChirps: 0,
          peakAbs: 0,
        });
      }
      const id = nextStatsId++;
      return new Promise<HabitatAcousticsStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve({
            blocks: 0,
            isEnclosedCylinder: profile.isEnclosedCylinder,
            rt60S: profile.rt60S,
            activeChirps: 0,
            peakAbs: 0,
          });
        }, 500);
        statsWaiters.set(id, (res) => {
          clearTimeout(timeout);
          resolve(res);
        });
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          clearTimeout(timeout);
          statsWaiters.delete(id);
          resolve({
            blocks: 0,
            isEnclosedCylinder: profile.isEnclosedCylinder,
            rt60S: profile.rt60S,
            activeChirps: 0,
            peakAbs: 0,
          });
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const [, resolve] of statsWaiters) {
        resolve({
          blocks: 0,
          isEnclosedCylinder: profile.isEnclosedCylinder,
          rt60S: profile.rt60S,
          activeChirps: 0,
          peakAbs: 0,
        });
      }
      statsWaiters.clear();
      const active = node;
      node = null;
      if (active) {
        try {
          active.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore closed port.
        }
        try {
          active.disconnect();
        } catch {
          // Ignore already-disconnected node.
        }
      }
    },
  };
}
