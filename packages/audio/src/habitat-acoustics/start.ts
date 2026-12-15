// Host controller for the Habitat & Biome Micro-Soundscape AudioWorklet (`AudioDirector`-compatible).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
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
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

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
  opts: StartHabitatAcousticsOptions | null = {},
): HabitatAcousticsHandle {
  const safeOpts: StartHabitatAcousticsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let profile: HabitatAcousticProfile = habitatProfileFromRing(safeOpts.ring);
  let params: HabitatAcousticsParams = sanitizeHabitatAcousticsParams(
    safeOpts.initialParams,
    emptyHabitatAcousticsParams(),
  );
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: HabitatAcousticsStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const emptyStats = (): HabitatAcousticsStats => ({
    blocks: 0,
    isEnclosedCylinder: profile.isEnclosedCylinder,
    rt60S: profile.rt60S,
    activeChirps: 0,
    peakAbs: 0,
  });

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
      // Ignore closed port.
    }
    try {
      active.port.close?.();
    } catch {
      // Ignore closed port.
    }
    try {
      active.disconnect();
    } catch {
      // Ignore already-disconnected node.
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
      const created = new WorkletCtor(ctx, HABITAT_ACOUSTICS_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          profile,
          initialParams: params,
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.habitat-acoustics.processor' });
        } catch {
          // Isolate telemetry errors.
        }
        if (node === created) {
          node = null;
          for (const [, resolve] of statsWaiters) {
            resolve(emptyStats());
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
          isEnclosedCylinder: Boolean(msg.isEnclosedCylinder),
          rt60S:
            typeof msg.rt60S === 'number' && Number.isFinite(msg.rt60S) ? msg.rt60S : profile.rt60S,
          activeChirps:
            typeof msg.activeChirps === 'number' && Number.isFinite(msg.activeChirps)
              ? msg.activeChirps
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
        return Promise.resolve(emptyStats());
      }
      const id = nextStatsId++;
      return new Promise<HabitatAcousticsStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve(emptyStats());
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
          resolve(emptyStats());
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const [, resolve] of statsWaiters) {
        resolve(emptyStats());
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
