// Main-thread AudioWorklet lifecycle host for `TidalEstuaryProcessor` (`arcward-tidal-estuary`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeTidalEstuaryTargets,
  emptyTidalEstuarySample,
  mergeTidalEstuarySample,
  TIDAL_ESTUARY_PROCESSOR_NAME,
  type TidalEstuarySample,
  type TidalEstuarySampleInput,
  type TidalEstuaryStats,
  type TidalEstuaryTargets,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

export interface StartTidalEstuaryOptions {
  readonly initialSample?: Readonly<TidalEstuarySampleInput>;
  readonly workletUrl?: string | URL;
}

export interface TidalEstuaryHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<TidalEstuarySample>;
  readonly targets: Readonly<TidalEstuaryTargets>;
  setSample(patch: Readonly<TidalEstuarySampleInput> | null | undefined): TidalEstuaryTargets;
  triggerMudBubble(strength?: number, pan?: number, pitchScale?: number): void;
  triggerMarshCall(strength?: number, pan?: number, pitchScale?: number): void;
  reset(): void;
  stats(): Promise<TidalEstuaryStats>;
  stop(): void;
}

const STATS_TIMEOUT_MS = 500;

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

const EMPTY_STATS: TidalEstuaryStats = {
  blocks: 0,
  activeVoices: 0,
  bubbleCount: 0,
  callCount: 0,
  tideEnv: 0,
  reedEnv: 0,
  peakAbs: 0,
};

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function safeObsError(err: unknown, where: string): void {
  try {
    obs.error(err, { where });
  } catch {
    // Telemetry failures must never break audio teardown or recovery.
  }
}

function teardownNode(target: AudioWorkletNode): void {
  try {
    target.onprocessorerror = null;
  } catch {
    // Ignore detached handler errors.
  }
  try {
    if (target.port) {
      target.port.onmessage = null;
      target.port.postMessage({ type: 'stop' });
      (target.port as { close?: () => void }).close?.();
    }
  } catch {
    // Ignore closed-port errors.
  }
  try {
    target.disconnect();
  } catch {
    // Ignore already-disconnected errors.
  }
}

function isContextClosed(ctx: BaseAudioContext): boolean {
  return ctx.state === 'closed';
}

function loadModule(ctx: BaseAudioContext, url: string | URL): Promise<void> {
  if (!ctx?.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
    return Promise.reject(new Error('AudioWorklet is unavailable on this AudioContext'));
  }
  if (isContextClosed(ctx)) {
    return Promise.reject(new Error('AudioContext is closed'));
  }
  const href = typeof url === 'string' ? url : url.href;
  let byUrl = loadedModules.get(ctx);
  if (!byUrl) {
    byUrl = new Map<string, Promise<void>>();
    loadedModules.set(ctx, byUrl);
  }
  const existing = byUrl.get(href);
  if (existing) return existing;
  const p = Promise.resolve()
    .then(() => addTrustedAudioWorkletModule(ctx, href))
    .catch((err: unknown) => {
      byUrl.delete(href);
      throw err;
    });
  byUrl.set(href, p);
  return p;
}

interface PendingStatsEntry {
  readonly resolve: (stats: TidalEstuaryStats) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Starts the procedural coastal wetland, mangrove delta & tidal estuary AudioWorklet
 * (`arcward-tidal-estuary`), connected into `destination` (e.g. `director.categoryInput('ambience')`).
 * Never closes a caller-owned `AudioContext` on `stop()`.
 */
export function startTidalEstuary(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartTidalEstuaryOptions | null = {},
): TidalEstuaryHandle {
  const safeOptions =
    options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const sample = mergeTidalEstuarySample(emptyTidalEstuarySample(), safeOptions.initialSample);
  let targets = computeTidalEstuaryTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, PendingStatsEntry>();

  const post = (msg: Record<string, unknown>): boolean => {
    if (stopped || !node || !node.port) return false;
    try {
      node.port.postMessage(msg);
      return true;
    } catch {
      // Port may already be detached during teardown.
      return false;
    }
  };

  const resolvePendingStats = (): void => {
    for (const entry of pendingStats.values()) {
      clearTimeout(entry.timer);
      try {
        entry.resolve({ ...EMPTY_STATS });
      } catch {
        // Ignore consumer callback errors.
      }
    }
    pendingStats.clear();
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    const active = node;
    node = null;
    if (active) {
      teardownNode(active);
    }
    resolvePendingStats();
  };

  const workletUrl = safeOptions.workletUrl ?? WORKLET_URL;
  const ready = loadModule(ctx, workletUrl)
    .then(() => {
      if (stopped || isContextClosed(ctx)) {
        if (isContextClosed(ctx)) stop();
        return;
      }
      const NodeCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof NodeCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor is unavailable');
      }
      const created = new NodeCtor(ctx, TIDAL_ESTUARY_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      if (created.port) {
        created.port.onmessage = (ev: MessageEvent) => {
          const data = ev?.data as
            | { type?: string; id?: number; stats?: TidalEstuaryStats }
            | undefined;
          if (data?.type !== 'stats' || typeof data.id !== 'number') return;
          const entry = pendingStats.get(data.id);
          if (entry) {
            pendingStats.delete(data.id);
            clearTimeout(entry.timer);
            entry.resolve(data.stats ?? { ...EMPTY_STATS });
          }
        };
      }
      created.onprocessorerror = () => {
        safeObsError(
          new Error('tidal-estuary AudioWorklet processor error'),
          'audio.tidal_estuary.processor',
        );
        stop();
      };
      if (stopped || isContextClosed(ctx)) {
        teardownNode(created);
        if (isContextClosed(ctx)) stop();
        return;
      }
      try {
        const targetDest = destination ?? ctx.destination;
        if (targetDest) created.connect(targetDest);
      } catch (err: unknown) {
        teardownNode(created);
        safeObsError(err, 'audio.tidal_estuary.connect');
        throw err;
      }
      if (stopped) {
        teardownNode(created);
        return;
      }
      node = created;
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err: unknown) => {
      safeObsError(err, 'audio.tidal_estuary.init');
      stop();
      throw err;
    });

  return {
    ready,
    get sample() {
      return sample;
    },
    get targets() {
      return targets;
    },
    setSample(patch) {
      if (stopped || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return targets;
      }
      mergeTidalEstuarySample(sample, patch);
      targets = computeTidalEstuaryTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerMudBubble(strength = 0.75, pan = 0, pitchScale = 1) {
      post({
        type: 'bubble',
        strength: clampFinite(strength, 0, 1, 0.75),
        pan: clampFinite(pan, -1, 1, 0),
        pitchScale: clampFinite(pitchScale, 0.5, 2.2, 1),
      });
    },
    triggerMarshCall(strength = 0.7, pan = 0, pitchScale = 1) {
      post({
        type: 'call',
        strength: clampFinite(strength, 0, 1, 0.7),
        pan: clampFinite(pan, -1, 1, 0),
        pitchScale: clampFinite(pitchScale, 0.5, 2, 1),
      });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats(): Promise<TidalEstuaryStats> {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<TidalEstuaryStats>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pendingStats.get(id);
          if (!entry) return;
          pendingStats.delete(id);
          entry.resolve({ ...EMPTY_STATS });
        }, STATS_TIMEOUT_MS);
        (timer as unknown as { unref?: () => void }).unref?.();
        pendingStats.set(id, { resolve, timer });
        if (!post({ type: 'stats', id })) {
          const entry = pendingStats.get(id);
          if (entry) {
            pendingStats.delete(id);
            clearTimeout(entry.timer);
            entry.resolve({ ...EMPTY_STATS });
          }
        }
      });
    },
    stop,
  };
}
