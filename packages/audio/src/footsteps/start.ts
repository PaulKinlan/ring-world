// Main-thread loader & handle for `'arcward-footsteps'` procedural material footsteps (`#1172`).
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  FOOTSTEP_PROCESSOR,
  type FootstepIn,
  type FootstepOut,
  type FootstepWorkletOptions,
  type FootstepWorkletStats,
} from './protocol.ts';
import {
  emptyFootstepParams,
  type FootstepKind,
  type FootstepMaterial,
  type FootstepParams,
  isFootstepMaterial,
  mergeFootstepParams,
  sanitizeFootstepParams,
} from './types.ts';
import footstepUrl from './worklet.ts?worker&url';

const MAX_PENDING_TRIGGERS = 16;

export interface StartFootstepOptions {
  /** Master output volume, linear. Default `0.55`. */
  volume?: number;
  /** Deterministic audio seed (typically `ring.seed`). */
  seed?: bigint | number;
  /** Initial acoustic & accessibility parameters. */
  initialParams?: Readonly<Partial<FootstepParams>>;
}

export interface FootstepAudioStats extends FootstepWorkletStats {
  underruns: number | null;
}

export interface FootstepAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode;
  readonly underruns: number | null;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<FootstepParams>>): void;
  trigger(material: FootstepMaterial, kind?: FootstepKind, intensity?: number, pan?: number): void;
  stats(): Promise<FootstepAudioStats>;
  stop(): void;
}

interface PlaybackStats {
  underrunEvents: number;
}

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
}

/**
 * Starts the procedural material-aware footstep AudioWorklet on `ctx`.
 */
export function startFootstepAudio(
  ctx: BaseAudioContext,
  opts: StartFootstepOptions = {},
): FootstepAudioHandle {
  const safeOpts: StartFootstepOptions =
    opts !== null && opts !== undefined && typeof opts === 'object' ? opts : {};
  const output = ctx.createGain();
  output.gain.value = safeOpts.volume === undefined ? 0.55 : clampFinite(safeOpts.volume, 0, 2, 0);
  output.connect(ctx.destination);

  const currentParams = sanitizeFootstepParams(safeOpts.initialParams ?? {}, emptyFootstepParams());
  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let outputConnected = true;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: FootstepWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: FootstepIn[] = [];
  const send = (m: FootstepIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        return false;
      }
    }
    if (m.type === 'params') {
      const idx = pending.findIndex((item) => item.type === 'params');
      if (idx >= 0) pending[idx] = m;
      else pending.push(m);
      return true;
    }
    if (m.type === 'trigger') {
      let triggerCount = 0;
      let firstTriggerIdx = -1;
      for (let i = 0; i < pending.length; i++) {
        if (pending[i]?.type === 'trigger') {
          if (firstTriggerIdx < 0) firstTriggerIdx = i;
          triggerCount++;
        }
      }
      if (triggerCount >= MAX_PENDING_TRIGGERS && firstTriggerIdx >= 0) {
        pending.splice(firstTriggerIdx, 1);
      }
    }
    pending.push(m);
    return true;
  };

  const pStats = playbackStats(ctx);
  let underruns: number | null = pStats ? 0 : null;
  let baseUnderruns = pStats && Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const pollUnderruns = () => {
    if (!pStats) return;
    const { total, delta } = nextUnderrunDelta(
      pStats.underrunEvents,
      baseUnderruns,
      underruns ?? 0,
    );
    if (delta > 0) {
      obs.count('audio.underruns', delta);
      obs.event('audio.underrun', { events: delta, total, source: 'footsteps' });
    }
    underruns = total;
  };

  const teardown = (sendStop: boolean) => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    pending.length = 0;
    const current = node;
    node = null;
    const wasConnected = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, wasConnected, sendStop);
  };

  const ready = (async () => {
    await ctx.audioWorklet.addModule(footstepUrl);
    if (stopped || failed) return;
    const processorOptions: FootstepWorkletOptions = {
      initialParams: { ...currentParams },
      seed,
    };
    const workletNode = new AudioWorkletNode(ctx, FOOTSTEP_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions,
    });
    if (stopped || failed) {
      safeTeardownWorklet(workletNode, output, false, true);
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<FootstepOut>) => {
      const m = ev?.data;
      if (!m || typeof m !== 'object') return;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      w.resolve(m);
    };
    workletNode.onprocessorerror = () => {
      if (failed || stopped) return;
      failed = true;
      teardown(true);
      obs.error(new Error('footstep audio processor error'));
      rejectWaiting('audio processor error');
    };
    const queued = pending.splice(0, pending.length);
    for (const m of queued) {
      try {
        workletNode.port.postMessage(m);
      } catch {
        if (m.type === 'stats') {
          const w = waiting.get(m.id);
          if (w) {
            waiting.delete(m.id);
            w.reject(new Error('footstep audio port closed'));
          }
        }
      }
    }
    workletNode.connect(output);
    if (pStats) {
      baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
      timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
    }
    obs.event('audio.footsteps.start', {
      sampleRate: ctx.sampleRate,
      underrunsMeasured: pStats !== null,
    });
  })();
  ready.catch((err: unknown) => {
    if (!failed && !stopped) {
      failed = true;
      teardown(node !== null);
      obs.error(err, { where: 'audio.footsteps.start' });
      rejectWaiting('footstep audio failed to start');
    }
  });

  return {
    ready,
    output,
    get underruns() {
      return underruns;
    },
    setVolume(v: number) {
      if (stopped || failed) return;
      const safe = clampFinite(v, 0, 2, 0);
      const t = Math.max(0, Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0);
      try {
        const gainParam = output.gain as AudioParam & {
          cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
        };
        if (typeof gainParam.cancelAndHoldAtTime === 'function') {
          try {
            gainParam.cancelAndHoldAtTime(t);
          } catch {
            if (typeof gainParam.cancelScheduledValues === 'function') {
              gainParam.cancelScheduledValues(t);
            }
          }
        } else if (typeof gainParam.cancelScheduledValues === 'function') {
          gainParam.cancelScheduledValues(t);
        }
        output.gain.setTargetAtTime(safe, t, 0.03);
      } catch {
        try {
          output.gain.value = safe;
        } catch {
          // Ignore InvalidStateError if the AudioContext closed concurrently.
        }
      }
    },
    setParams(patch: Readonly<Partial<FootstepParams>>) {
      if (stopped || failed) return;
      mergeFootstepParams(currentParams, patch);
      send({ type: 'params', params: { ...currentParams } });
    },
    trigger(material: FootstepMaterial, kind: FootstepKind = 'step', intensity = 0.65, pan = 0) {
      if (stopped || failed) return;
      const safeMat: FootstepMaterial = isFootstepMaterial(material) ? material : 'grass';
      const safeKind: FootstepKind = kind === 'land' ? 'land' : 'step';
      send({
        type: 'trigger',
        material: safeMat,
        kind: safeKind,
        intensity: clampFinite(intensity, 0.1, 1, 0.65),
        pan: safeKind === 'land' ? 0 : clampFinite(pan, -1, 1, 0),
      });
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<FootstepAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('stats postMessage failed'));
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      pollUnderruns();
      rejectWaiting('audio stopped');
      teardown(true);
      try {
        obs.event('audio.footsteps.stop', { underruns });
      } catch {
        // Isolate telemetry failures during audio teardown.
      }
    },
  };
}
