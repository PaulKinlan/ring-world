// Main-thread AudioWorklet lifecycle host for `CaveDripProcessor` (`arcward-cave-drip`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  CAVE_DRIP_PROCESSOR_NAME,
  type CaveDripSample,
  type CaveDripSampleInput,
  type CaveDripStats,
  type CaveDripTargets,
  computeCaveDripTargets,
  emptyCaveDripSample,
  mergeCaveDripSample,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

export interface StartCaveDripOptions {
  readonly initialSample?: Readonly<CaveDripSampleInput>;
  readonly workletUrl?: string | URL;
}

export interface CaveDripHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<CaveDripSample>;
  readonly targets: Readonly<CaveDripTargets>;
  setSample(patch: Readonly<CaveDripSampleInput> | null | undefined): CaveDripTargets;
  triggerCaveDrip(strength?: number, pan?: number, pitchScale?: number): void;
  triggerRockfallRumble(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<CaveDripStats>;
  stop(): void;
}

const STATS_TIMEOUT_MS = 500;

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

const EMPTY_STATS: CaveDripStats = {
  blocks: 0,
  activeVoices: 0,
  dripCount: 0,
  rumbleCount: 0,
  draftEnv: 0,
  humEnv: 0,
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
  readonly resolve: (stats: CaveDripStats) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Starts the procedural subterranean cavern & stalactite drip AudioWorklet (`arcward-cave-drip`),
 * connected into `destination` (e.g. `director.categoryInput('ambience')`). Never closes a
 * caller-owned `AudioContext` on `stop()`.
 */
export function startCaveDrip(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartCaveDripOptions | null = {},
): CaveDripHandle {
  const safeOptions =
    options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const sample = mergeCaveDripSample(emptyCaveDripSample(), safeOptions.initialSample);
  let targets = computeCaveDripTargets(sample);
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

  const url = safeOptions.workletUrl ?? WORKLET_URL;
  const ready = loadModule(ctx, url)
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
      const created = new NodeCtor(ctx, CAVE_DRIP_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      if (created.port) {
        created.port.onmessage = (ev: MessageEvent) => {
          const data = ev?.data as
            | { type?: string; id?: number; stats?: CaveDripStats }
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
          new Error('cave-drip AudioWorklet processor error'),
          'audio.cave_drip.processor',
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
      safeObsError(err, 'audio.cave_drip.init');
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
      mergeCaveDripSample(sample, patch);
      targets = computeCaveDripTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerCaveDrip(strength = 0.72, pan = 0, pitchScale = 1) {
      post({
        type: 'drip',
        strength: clampFinite(strength, 0, 1, 0.72),
        pan: clampFinite(pan, -1, 1, 0),
        pitchScale: clampFinite(pitchScale, 0.5, 2, 1),
      });
    },
    triggerRockfallRumble(strength = 0.68, pan = 0) {
      post({
        type: 'rumble',
        strength: clampFinite(strength, 0, 1, 0.68),
        pan: clampFinite(pan, -1, 1, 0),
      });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats() {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<CaveDripStats>((resolve) => {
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
