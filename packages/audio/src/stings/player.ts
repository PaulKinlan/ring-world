// Lazy, zero-idle-CPU Web Audio player for UI cues and ring-seeded earned-moment stings
// (`docs/design/25-audio.md`, `docs/design/30-accessibility.md`, #1263).
import { obs } from '@arcward/obs';
import { clampFinite, safeSampleRate } from '../soundscape/dsp.ts';
import {
  createStingBuffer,
  emptyStingSharedState,
  readStingParams,
  readStingSeq,
  type StingViews,
  stingViews,
  writeStingParams,
} from './shared.ts';
import {
  emptyStingParams,
  formatStingCaption,
  isStingKind,
  ringPaletteFromSeed,
  type StingCaptionEvent,
  type StingKind,
  type StingParams,
  type StingTriggerOptions,
  sanitizeStingParams,
  stingCategory,
} from './types.ts';
import { renderStingToBuffers } from './voice.ts';

const MAX_CONCURRENT_SOURCES = 6;
const MIN_STING_SAMPLE_RATE = 8_000;
const MAX_STING_SAMPLE_RATE = 192_000;

function clampStingSampleRate(sr: number): number {
  const safe = safeSampleRate(sr);
  return Math.max(MIN_STING_SAMPLE_RATE, Math.min(MAX_STING_SAMPLE_RATE, safe));
}

export interface CreateStingPlayerOptions {
  /** Initial ring seed for modal harmonic palette. */
  readonly seed?: bigint | number;
  /** Initial UI & earned-moment gain/mono settings. */
  readonly initialParams?: Readonly<Partial<StingParams>>;
  /** Optional WCAG caption listener invoked for earned stings and waypoint locks. */
  readonly onCaption?: (event: StingCaptionEvent) => void;
  /** Lazy AudioContext factory invoked on demand when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Optional external lock-free seqlock `SharedArrayBuffer` for cross-thread gain/mono/seed sync. */
  readonly paramsBuffer?: SharedArrayBuffer | null;
  /** Disable SAB parameter buffer allocation even when cross-origin isolated (for tests). */
  readonly forceCopyParams?: boolean;
}

export interface StingPlayer {
  readonly disposed: boolean;
  /** Lock-free seqlock parameter buffer when cross-origin isolated, else `null`. */
  readonly paramsBuffer: SharedArrayBuffer | null;
  /** Triggers a procedural UI cue or earned-moment sting. Zero cost when muted or disposed. */
  play(kind: StingKind, opts?: StingTriggerOptions | null): boolean;
  setUiGain(v: number): void;
  setMusicGain(v: number): void;
  setMono(mono: boolean): void;
  setSeed(seed: bigint | number): void;
  /** Stops all active one-shots and releases resources idempotently. */
  dispose(): void;
}

function isContextClosed(ctx: BaseAudioContext): boolean {
  try {
    return ctx?.state === 'closed';
  } catch {
    return true;
  }
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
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

/**
 * Creates a lazy Web Audio one-shot sting player (`AudioBufferSourceNode` on demand).
 * Incurs zero background CPU when idle and supports independent UI and music volume sliders.
 */
export function createStingPlayer(
  ctx?: BaseAudioContext | null,
  opts: CreateStingPlayerOptions | null | undefined = {},
): StingPlayer {
  const safeOpts: CreateStingPlayerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const optCreateContext = ownProp(safeOpts, 'createContext');
  const optInitialParams = ownProp(safeOpts, 'initialParams');
  const optSeed = ownProp(safeOpts, 'seed');
  const optOnCaption = ownProp(safeOpts, 'onCaption');
  const optParamsBuffer = ownProp(safeOpts, 'paramsBuffer');
  const optForceCopyParams = ownProp(safeOpts, 'forceCopyParams');
  const createCtxFn =
    typeof optCreateContext === 'function' ? optCreateContext : defaultCreateContext;
  let audioCtx: BaseAudioContext | null = ctx ?? null;
  let ownsContext = false;
  let contextAttempted = audioCtx !== null;
  let output: GainNode | null = null;
  let outputConnected = false;
  let disposed = false;

  const params = sanitizeStingParams(optInitialParams ?? {}, emptyStingParams());
  let seed = ringPaletteFromSeed(optSeed ?? 0x9e37_79b9).seed;
  let sharedParamsBuf: SharedArrayBuffer | null = null;
  let sharedParamsViews: StingViews | null = null;
  const sharedScratch = emptyStingSharedState();
  let lastSharedSeq = 0;

  if (!optForceCopyParams) {
    if (optParamsBuffer) {
      try {
        sharedParamsViews = stingViews(optParamsBuffer);
        sharedParamsBuf = optParamsBuffer;
        const seq = readStingSeq(sharedParamsViews);
        if (seq !== 0 && readStingParams(sharedParamsViews, sharedScratch)) {
          params.uiGain = sharedScratch.uiGain;
          params.musicGain = sharedScratch.musicGain;
          params.mono = sharedScratch.mono;
          seed = sharedScratch.seed;
          lastSharedSeq = seq;
        } else {
          writeStingParams(sharedParamsViews, params, seed);
          lastSharedSeq = readStingSeq(sharedParamsViews);
        }
      } catch {
        sharedParamsViews = null;
        sharedParamsBuf = null;
      }
    } else {
      const alloc = createStingBuffer();
      if (alloc.shared) {
        sharedParamsBuf = alloc.buffer as SharedArrayBuffer;
        sharedParamsViews = alloc.views;
        writeStingParams(sharedParamsViews, params, seed);
        lastSharedSeq = readStingSeq(sharedParamsViews);
      }
    }
  }

  const syncFromShared = (): void => {
    if (!sharedParamsViews) return;
    const seq = readStingSeq(sharedParamsViews);
    if (seq === 0 || (seq & 1) !== 0 || seq === lastSharedSeq) return;
    if (readStingParams(sharedParamsViews, sharedScratch)) {
      if (params.mono !== sharedScratch.mono) cachedClick = null;
      params.uiGain = sharedScratch.uiGain;
      params.musicGain = sharedScratch.musicGain;
      params.mono = sharedScratch.mono;
      seed = sharedScratch.seed;
      lastSharedSeq = seq;
    }
  };

  const publishShared = (): void => {
    if (!sharedParamsViews) return;
    writeStingParams(sharedParamsViews, params, seed);
    lastSharedSeq = readStingSeq(sharedParamsViews);
  };
  const activeSources = new Map<AudioBufferSourceNode, GainNode | null>();
  // Cache short default ui-click AudioBuffer per (sampleRate, mono) for near-zero click latency.
  let cachedClick: { sampleRate: number; mono: boolean; buffer: AudioBuffer } | null = null;

  const ensureOutput = (c: BaseAudioContext): GainNode | null => {
    if (output) return output;
    try {
      const g = c.createGain();
      g.gain.value = 1;
      g.connect(c.destination);
      output = g;
      outputConnected = true;
      return g;
    } catch {
      return null;
    }
  };

  const stopSource = (src: AudioBufferSourceNode, extraGain?: GainNode | null): void => {
    const mappedGain = activeSources.get(src) ?? extraGain ?? null;
    activeSources.delete(src);
    try {
      src.onended = null;
    } catch {
      // Ignore non-writable handler on torn-down source.
    }
    try {
      src.stop();
    } catch {
      // Source may already have ended naturally.
    }
    try {
      src.disconnect();
    } catch {
      // Ignore already disconnected source.
    }
    if (mappedGain) {
      try {
        mappedGain.disconnect();
      } catch {
        // Ignore already disconnected gain.
      }
    }
  };

  const ensureContext = (): BaseAudioContext | null => {
    if (disposed) return null;
    if (!audioCtx && !contextAttempted) {
      contextAttempted = true;
      try {
        const created = createCtxFn();
        if (created) {
          audioCtx = created;
          ownsContext = true;
        }
      } catch {
        return null;
      }
    }
    if (!audioCtx || isContextClosed(audioCtx)) {
      output = null;
      outputConnected = false;
      cachedClick = null;
      return null;
    }
    const resumable = audioCtx as { resume?: () => Promise<void> };
    if (audioCtx.state === 'suspended' && typeof resumable.resume === 'function') {
      try {
        void Promise.resolve(resumable.resume()).catch(() => {});
      } catch {
        // Ignore gesture-policy resume rejection.
      }
    }
    return audioCtx;
  };

  return {
    get disposed(): boolean {
      return disposed;
    },
    get paramsBuffer(): SharedArrayBuffer | null {
      return sharedParamsBuf;
    },

    play(kind: StingKind, triggerOpts?: StingTriggerOptions | null): boolean {
      if (disposed || !isStingKind(kind)) return false;
      syncFromShared();
      const safeTrigger: StingTriggerOptions =
        triggerOpts && typeof triggerOpts === 'object' && !Array.isArray(triggerOpts)
          ? triggerOpts
          : {};
      const triggerPan = ownProp(safeTrigger, 'pan');
      const triggerIntensity = ownProp(safeTrigger, 'intensity');
      const triggerSeed = ownProp(safeTrigger, 'seed');
      const category = stingCategory(kind);
      const catGain = category === 'ui' ? params.uiGain : params.musicGain;
      if (!(catGain > 0)) return false;

      const caption = formatStingCaption(kind);
      if (caption && typeof optOnCaption === 'function') {
        try {
          optOnCaption(caption);
        } catch {
          // Isolate UI caption listener errors so audio playback stays intact.
        }
      }

      const c = ensureContext();
      if (
        !c ||
        typeof c.createBuffer !== 'function' ||
        typeof c.createBufferSource !== 'function'
      ) {
        return false;
      }
      const out = ensureOutput(c);
      if (!out) return false;

      try {
        const sr = clampStingSampleRate(c.sampleRate);
        let audioBuf: AudioBuffer;
        const canReuseClick =
          kind === 'ui-click' &&
          triggerPan === undefined &&
          triggerIntensity === undefined &&
          triggerSeed === undefined;

        if (
          canReuseClick &&
          cachedClick &&
          cachedClick.sampleRate === sr &&
          cachedClick.mono === params.mono
        ) {
          audioBuf = cachedClick.buffer;
        } else {
          // Render normalized at unity category gain so cached buffers respect live gain changes
          // via a lightweight per-shot gain node when needed, or direct gain baking for non-cached.
          const renderParams: StingParams = canReuseClick
            ? { uiGain: 1, musicGain: 1, mono: params.mono }
            : { ...params };
          const rendered = renderStingToBuffers(kind, sr, renderParams, {
            ...(triggerPan !== undefined ? { pan: triggerPan } : {}),
            ...(triggerIntensity !== undefined ? { intensity: triggerIntensity } : {}),
            seed: triggerSeed ?? seed,
          });
          audioBuf = c.createBuffer(2, rendered.left.length, sr);
          audioBuf.getChannelData(0).set(rendered.left);
          audioBuf.getChannelData(1).set(rendered.right);
          if (canReuseClick) {
            cachedClick = { sampleRate: sr, mono: params.mono, buffer: audioBuf };
          }
        }

        // Voice-steal oldest active one-shot when concurrency exceeds budget.
        if (activeSources.size >= MAX_CONCURRENT_SOURCES) {
          const oldest = activeSources.keys().next().value;
          if (oldest) stopSource(oldest);
        }

        const src = c.createBufferSource();
        src.buffer = audioBuf;
        let shotGain: GainNode | null = null;
        try {
          if (canReuseClick) {
            shotGain = c.createGain();
            shotGain.gain.value = catGain;
            src.connect(shotGain);
            shotGain.connect(out);
          } else {
            src.connect(out);
          }

          activeSources.set(src, shotGain);
          src.onended = () => {
            activeSources.delete(src);
            try {
              src.disconnect();
            } catch {
              // Ignore already disconnected source.
            }
            if (shotGain) {
              try {
                shotGain.disconnect();
              } catch {
                // Ignore already disconnected gain.
              }
            }
          };
          src.start();
        } catch (startErr: unknown) {
          stopSource(src, shotGain);
          throw startErr;
        }
        return true;
      } catch (err: unknown) {
        try {
          obs.error(err, { where: 'audio.stings.play', kind });
        } catch {
          // Isolate telemetry failures so playback errors always return false cleanly.
        }
        return false;
      }
    },

    setUiGain(v: number): void {
      params.uiGain = clampFinite(v, 0, 2, params.uiGain);
      publishShared();
    },

    setMusicGain(v: number): void {
      params.musicGain = clampFinite(v, 0, 2, params.musicGain);
      publishShared();
    },

    setMono(mono: boolean): void {
      const next = Boolean(mono);
      if (params.mono !== next) {
        params.mono = next;
        cachedClick = null;
      }
      publishShared();
    },

    setSeed(nextSeed: bigint | number): void {
      seed = ringPaletteFromSeed(nextSeed).seed;
      publishShared();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      cachedClick = null;
      for (const src of [...activeSources.keys()]) stopSource(src);
      activeSources.clear();
      const out = output;
      output = null;
      const wasConnected = outputConnected;
      outputConnected = false;
      if (out && wasConnected) {
        try {
          out.gain.value = 0;
        } catch {
          // Ignore closed-context gain silencing error.
        }
        try {
          out.disconnect();
        } catch {
          // Ignore already disconnected output.
        }
      }
      if (ownsContext && audioCtx) {
        const closable = audioCtx as { close?: () => Promise<void> };
        if (typeof closable.close === 'function') {
          try {
            void Promise.resolve(closable.close()).catch(() => {});
          } catch {
            // Ignore close errors.
          }
        }
      }
      audioCtx = null;
      ownsContext = false;
    },
  };
}
