// Host controller for the Generative Ring-Seeded Ambient Music Layer (`packages/audio/src/music`).
// Supports both caller-supplied shared `AudioContext` (ready for a unified audio bus) and lazy
// gesture-unlocked creation, with AudioWorklet synthesis and offline-rendered AudioBuffer fallback.
import {
  type AmbientMusicParams,
  emptyAmbientMusicParams,
  formatMusicCaption,
  isMusicBloomKind,
  MUSIC_PROCESSOR_NAME,
  type MusicBloomKind,
  type MusicBloomOptions,
  type MusicCaptionEvent,
  musicProfileFromRing,
  type RingMusicProfile,
  type RingMusicSeedInput,
  sanitizeAmbientMusicParams,
} from './types.ts';
import { renderMusicBloomToBuffers } from './voice.ts';

export interface AmbientMusicStats {
  readonly blocks: number;
  readonly active: boolean;
  readonly underruns: number | null;
}

export interface CreateAmbientMusicOptions {
  /** Initial ring seed / RingSpec traits deriving the ring's musical DNA. */
  readonly ring?: RingMusicSeedInput | null;
  /** Initial ambient music parameters. */
  readonly params?: Readonly<Partial<AmbientMusicParams>> | null;
  /** Optional WCAG caption listener fired whenever an earned bloom triggers. */
  readonly onCaption?: (event: MusicCaptionEvent) => void;
  /** Minimum cooldown between blooms in milliseconds (default `6_000` ms). */
  readonly bloomCooldownMs?: number;
  /** Optional monotonic clock override for deterministic tests. */
  readonly nowMs?: () => number;
  /** Lazy AudioContext factory used strictly on `unlock()` when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Optional custom worklet URL override (for bundlers/tests). */
  readonly workletUrl?: string;
}

export interface AmbientMusicController {
  readonly profile: RingMusicProfile;
  readonly params: Readonly<AmbientMusicParams>;
  readonly unlocked: boolean;
  /** Unlocks or resumes the AudioContext on a user gesture and boots the worklet when available. */
  unlock(): void;
  /** Switches the active ring's musical DNA (e.g. on ring hot-swap). */
  setRing(ring: RingMusicSeedInput | null | undefined): RingMusicProfile;
  /** Updates live world-state modulation (gain, daylight, eclipse, windIntensity, enclosure, duck, mono). */
  setParams(patch: Readonly<Partial<AmbientMusicParams>> | null | undefined): void;
  /** Triggers an earned ambient bloom (returns `false` if suppressed by cooldown, stopped, or invalid kind). */
  triggerBloom(kind: MusicBloomKind, opts?: MusicBloomOptions | null): boolean;
  /** Queries live worklet stats (returns `{ blocks: 0, active: false, underruns }` in fallback/stopped mode). */
  stats(): Promise<AmbientMusicStats>;
  /** Stops all audio, disconnects nodes, and closes ONLY an internally created AudioContext. */
  stop(): void;
}

interface PlaybackStats {
  readonly totalFramesDuration?: number;
  readonly fallbackFramesEvents?: number;
}

function playbackStats(ctx: BaseAudioContext | null): PlaybackStats | null {
  if (!ctx) return null;
  const stats = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return stats && typeof stats === 'object' ? stats : null;
}

function defaultCreateContext(): BaseAudioContext | null {
  const Ctor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function isOfflineContext(ctx: BaseAudioContext): boolean {
  return (
    typeof globalThis.OfflineAudioContext === 'function' &&
    ctx instanceof globalThis.OfflineAudioContext
  );
}

const loadedWorkletContexts = new WeakSet<BaseAudioContext>();

/**
 * Creates a gesture-safe ambient music controller that can plug into a shared `AudioContext`
 * or lazily allocate its own on `unlock()`.
 */
export function createAmbientMusicController(
  ctx?: BaseAudioContext | null,
  opts?: CreateAmbientMusicOptions | null,
): AmbientMusicController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const createCtx =
    typeof safeOpts.createContext === 'function' ? safeOpts.createContext : defaultCreateContext;
  const readNow = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => performance.now();
  const cooldownMs =
    typeof safeOpts.bloomCooldownMs === 'number' &&
    Number.isFinite(safeOpts.bloomCooldownMs) &&
    safeOpts.bloomCooldownMs >= 0
      ? safeOpts.bloomCooldownMs
      : 6_000;

  let audioCtx: BaseAudioContext | null = ctx ?? null;
  const ownsContext = ctx == null;
  let profile: RingMusicProfile = musicProfileFromRing(safeOpts.ring);
  const params: AmbientMusicParams = sanitizeAmbientMusicParams(
    safeOpts.params,
    emptyAmbientMusicParams(),
  );

  let unlocked = false;
  let stopped = false;
  let workletBooting = false;
  let workletFailed = false;
  let workletNode: AudioWorkletNode | null = null;
  let outputGain: GainNode | null = null;
  const activeFallbackSources = new Set<AudioBufferSourceNode>();
  const pendingMessages: Array<Record<string, unknown>> = [];
  const pendingStats = new Map<number, (s: AmbientMusicStats) => void>();
  let nextStatsId = 1;
  let lastBloomMs = Number.NEGATIVE_INFINITY;

  const currentUnderruns = (): number | null => {
    const ps = playbackStats(audioCtx);
    return typeof ps?.fallbackFramesEvents === 'number' ? ps.fallbackFramesEvents : null;
  };

  const ensureOutput = (c: BaseAudioContext): GainNode | null => {
    if (c.state === 'closed') {
      outputGain = null;
      return null;
    }
    if (outputGain) return outputGain;
    try {
      const g = c.createGain();
      g.gain.value = 1;
      g.connect(c.destination);
      outputGain = g;
      return g;
    } catch {
      return null;
    }
  };

  const safePost = (msg: Record<string, unknown>): void => {
    if (stopped) return;
    if (workletNode) {
      try {
        workletNode.port.postMessage(msg);
      } catch {
        // Ignore closed-port races during teardown.
      }
      return;
    }
    if (pendingMessages.length < 32) {
      pendingMessages.push(msg);
    }
  };

  const canUseWorklet = (c: BaseAudioContext): boolean =>
    !workletFailed &&
    typeof AudioWorkletNode === 'function' &&
    typeof c.audioWorklet?.addModule === 'function' &&
    !isOfflineContext(c);

  const flushPendingBloomToFallback = (c: BaseAudioContext): void => {
    const queued = pendingMessages.splice(0, pendingMessages.length);
    for (let i = queued.length - 1; i >= 0; i--) {
      const m = queued[i];
      if (m?.type === 'bloom' && isMusicBloomKind(m.kind)) {
        playFallbackBloom(c, m.kind, (m.opts as MusicBloomOptions | undefined) ?? null);
        break;
      }
    }
  };

  const bootWorklet = (c: BaseAudioContext): void => {
    if (stopped || workletNode || workletBooting || !canUseWorklet(c)) return;
    const out = ensureOutput(c);
    if (!out) return;
    workletBooting = true;

    const attach = (): void => {
      workletBooting = false;
      if (stopped || audioCtx !== c) return;
      try {
        const node = new AudioWorkletNode(c, MUSIC_PROCESSOR_NAME, {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: {
            profile,
            params: { ...params },
          },
        });
        node.port.onmessage = (ev: MessageEvent) => {
          const data = (ev?.data ?? null) as {
            type?: string;
            id?: number;
            blocks?: number;
            active?: boolean;
          } | null;
          if (data?.type === 'stats' && typeof data.id === 'number') {
            const resolve = pendingStats.get(data.id);
            if (resolve) {
              pendingStats.delete(data.id);
              resolve({
                blocks: typeof data.blocks === 'number' ? data.blocks : 0,
                active: Boolean(data.active),
                underruns: currentUnderruns(),
              });
            }
          }
        };
        node.connect(out);
        workletNode = node;
        const queued = pendingMessages.splice(0, pendingMessages.length);
        for (let i = 0; i < queued.length; i++) {
          try {
            node.port.postMessage(queued[i]);
          } catch {
            break;
          }
        }
      } catch {
        // Mark worklet permanently failed on this controller and fall back to AudioBuffer blooms.
        workletFailed = true;
        workletNode = null;
        flushPendingBloomToFallback(c);
      }
    };

    if (loadedWorkletContexts.has(c)) {
      attach();
      return;
    }

    let url = safeOpts.workletUrl;
    if (!url) {
      try {
        url = new URL('./worklet.ts', import.meta.url).href;
      } catch {
        workletBooting = false;
        workletFailed = true;
        flushPendingBloomToFallback(c);
        return;
      }
    }

    Promise.resolve(c.audioWorklet.addModule(url))
      .then(() => {
        loadedWorkletContexts.add(c);
        attach();
      })
      .catch(() => {
        workletBooting = false;
        workletFailed = true;
        if (!stopped && audioCtx === c) {
          flushPendingBloomToFallback(c);
        }
      });
  };

  const playFallbackBloom = (
    c: BaseAudioContext,
    kind: MusicBloomKind,
    bloomOpts?: MusicBloomOptions | null,
  ): void => {
    const out = ensureOutput(c);
    if (
      !out ||
      typeof c.createBuffer !== 'function' ||
      typeof c.createBufferSource !== 'function'
    ) {
      return;
    }
    try {
      const durationS = Math.min(12, 3.5 + profile.dissolveTailS * 0.75);
      const rendered = renderMusicBloomToBuffers(
        bloomOpts?.profile ?? profile,
        kind,
        c.sampleRate,
        durationS,
        params,
        bloomOpts,
      );
      const buf = c.createBuffer(2, rendered.left.length, rendered.sampleRate);
      buf.getChannelData(0).set(rendered.left);
      buf.getChannelData(1).set(rendered.right);
      const src = c.createBufferSource();
      src.buffer = buf;
      try {
        src.connect(out);
        activeFallbackSources.add(src);
        src.onended = () => {
          activeFallbackSources.delete(src);
          try {
            src.disconnect();
          } catch {
            // Ignore already-disconnected nodes.
          }
        };
        src.start();
      } catch {
        activeFallbackSources.delete(src);
        src.onended = null;
        try {
          src.disconnect();
        } catch {
          // Ignore cleanup errors.
        }
      }
    } catch {
      // Isolate host AudioContext state errors.
    }
  };

  const resumeIfSuspended = (c: BaseAudioContext): void => {
    const resume = (c as { resume?: () => Promise<void> }).resume;
    if (typeof resume === 'function' && c.state === 'suspended') {
      try {
        const p = resume.call(c);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {
        // Ignore synchronous resume errors on stubs.
      }
    }
  };

  const controller: AmbientMusicController = {
    get profile(): RingMusicProfile {
      return profile;
    },
    get params(): Readonly<AmbientMusicParams> {
      return params;
    },
    get unlocked(): boolean {
      return unlocked && !stopped;
    },

    unlock(): void {
      if (stopped) return;
      if (!audioCtx) {
        try {
          audioCtx = createCtx();
        } catch {
          audioCtx = null;
        }
      }
      if (!audioCtx || audioCtx.state === 'closed') return;
      unlocked = true;
      resumeIfSuspended(audioCtx);
      bootWorklet(audioCtx);
    },

    setRing(ring: RingMusicSeedInput | null | undefined): RingMusicProfile {
      profile = musicProfileFromRing(ring);
      if (!stopped) {
        safePost({ type: 'profile', profile });
      }
      return profile;
    },

    setParams(patch: Readonly<Partial<AmbientMusicParams>> | null | undefined): void {
      sanitizeAmbientMusicParams(patch, params);
      if (!stopped) {
        safePost({ type: 'params', patch: { ...params } });
      }
    },

    triggerBloom(kind: MusicBloomKind, bloomOpts?: MusicBloomOptions | null): boolean {
      if (stopped || !isMusicBloomKind(kind)) return false;

      let now = 0;
      try {
        const raw = readNow();
        now = Number.isFinite(raw) ? raw : 0;
      } catch {
        now = 0;
      }
      if (Number.isFinite(lastBloomMs) && now < lastBloomMs) {
        lastBloomMs = now - cooldownMs;
      }
      if (now - lastBloomMs < cooldownMs) return false;
      lastBloomMs = now;

      if (typeof safeOpts.onCaption === 'function') {
        try {
          safeOpts.onCaption(formatMusicCaption(kind));
        } catch {
          // Isolate caption listener errors from audio playback.
        }
      }

      if (!audioCtx || audioCtx.state === 'closed') return true;
      const canPlay = unlocked || audioCtx.state === 'running' || isOfflineContext(audioCtx);
      if (!canPlay) return true;

      resumeIfSuspended(audioCtx);
      if (workletNode) {
        safePost({ type: 'bloom', kind, opts: bloomOpts ?? undefined });
      } else if (canUseWorklet(audioCtx)) {
        bootWorklet(audioCtx);
        safePost({ type: 'bloom', kind, opts: bloomOpts ?? undefined });
      } else {
        playFallbackBloom(audioCtx, kind, bloomOpts);
      }
      return true;
    },

    stats(): Promise<AmbientMusicStats> {
      if (stopped || !workletNode) {
        return Promise.resolve({
          blocks: 0,
          active: activeFallbackSources.size > 0,
          underruns: currentUnderruns(),
        });
      }
      const id = nextStatsId++;
      return new Promise<AmbientMusicStats>((resolve) => {
        pendingStats.set(id, resolve);
        try {
          workletNode?.port.postMessage({ type: 'stats', id });
        } catch {
          pendingStats.delete(id);
          resolve({ blocks: 0, active: false, underruns: currentUnderruns() });
        }
      });
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      unlocked = false;
      pendingMessages.length = 0;

      for (const resolve of pendingStats.values()) {
        resolve({ blocks: 0, active: false, underruns: null });
      }
      pendingStats.clear();

      if (workletNode) {
        try {
          workletNode.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore closed-port errors.
        }
        try {
          workletNode.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        workletNode = null;
      }

      for (const src of activeFallbackSources) {
        try {
          src.stop();
        } catch {
          // Ignore already-stopped sources.
        }
        try {
          src.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      }
      activeFallbackSources.clear();

      if (outputGain) {
        try {
          outputGain.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        outputGain = null;
      }

      // Strictly close ONLY an internally allocated AudioContext; never close caller contexts.
      if (ownsContext && audioCtx) {
        const close = (audioCtx as { close?: () => Promise<void> }).close;
        if (typeof close === 'function') {
          try {
            const p = close.call(audioCtx);
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {
            // Ignore stub close errors.
          }
        }
      }
      audioCtx = null;
    },
  };

  return controller;
}
