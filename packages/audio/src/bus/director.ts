// Unified Audio Director: single shared AudioContext singleton (eliminating WebKit/Safari's
// ~6 AudioContext cap across 14 engines), master limiter, mono fold-down, per-category mix,
// composable sidechain ducking, and integrated AcousticCueBus (`packages/audio/src/bus/`).
import { obs } from '@arcward/obs';
import { AcousticCueBus } from './cues.ts';
import {
  type AcousticCue,
  type AcousticCueInput,
  AUDIO_BUS_CATEGORIES,
  type AudioBusCategory,
  type AudioDirectorOptions,
  type AudioLimiterConfig,
  type AudioMixState,
  DEFAULT_AUDIO_LIMITER_CONFIG,
  DEFAULT_CATEGORY_GAINS,
  DEFAULT_MASTER_VOLUME,
  isAudioBusCategory,
  MAX_BUS_GAIN,
  MIN_DUCK_GAIN_SCALE,
  type SidechainDuckRequest,
} from './types.ts';

interface ActiveDuck {
  readonly id: string;
  readonly targets: ReadonlySet<AudioBusCategory>;
  readonly gainScale: number;
  readonly releaseMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface GlobalAudioHost {
  AudioContext?: new () => AudioContext;
  webkitAudioContext?: new () => AudioContext;
}

function clampGain(v: number | undefined, fallback: number): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(MAX_BUS_GAIN, v));
}

function clampDuckScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(MIN_DUCK_GAIN_SCALE, Math.min(1, v));
}

function clampSmoothingS(ms: number | undefined, fallbackMs: number): number {
  const safeMs = ms !== undefined && Number.isFinite(ms) && ms >= 0 ? ms : fallbackMs;
  return Math.max(0.002, Math.min(2, safeMs / 1000));
}

function setParamSmooth(
  param: AudioParam | undefined,
  ctx: BaseAudioContext | null,
  value: number,
  tauS: number,
): void {
  if (!param) return;
  try {
    const now = ctx && Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    if (typeof param.setTargetAtTime === 'function') {
      if (typeof param.cancelScheduledValues === 'function') {
        param.cancelScheduledValues(now);
      }
      param.setTargetAtTime(value, now, tauS);
      return;
    }
    param.value = value;
  } catch {
    try {
      param.value = value;
    } catch {
      // Ignore closed-context AudioParam writes.
    }
  }
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from audio graph operations.
  }
}

function safeObsCount(name: string, n: number): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

function defaultAudioContextFactory(): BaseAudioContext | null {
  const g = globalThis as unknown as GlobalAudioHost;
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

let sharedContext: BaseAudioContext | null = null;
let sharedDirector: AudioDirector | null = null;

/**
 * Returns the process-wide shared `AudioContext` singleton, creating it lazily on demand
 * (or recreating if the prior context is `'closed'`). Returns `null` in headless environments
 * where Web Audio is unavailable unless a custom `factory` is supplied.
 */
export function acquireSharedAudioContext(
  factory?: () => BaseAudioContext | null,
): BaseAudioContext | null {
  if (sharedContext && sharedContext.state !== 'closed') {
    return sharedContext;
  }
  const created =
    typeof factory === 'function'
      ? (() => {
          try {
            return factory();
          } catch {
            return null;
          }
        })()
      : defaultAudioContextFactory();
  sharedContext = created && created.state !== 'closed' ? created : null;
  return sharedContext;
}

function isContextRunning(ctx: BaseAudioContext | null): boolean {
  return ctx !== null && ctx.state === 'running';
}

/** Resumes the shared `AudioContext` on first user gesture (no-op if already running or absent). */
export async function resumeSharedAudioContext(): Promise<boolean> {
  if (!sharedContext || sharedContext.state === 'closed') return false;
  if (isContextRunning(sharedContext)) return true;
  const resumable = sharedContext as { resume?: () => Promise<void> };
  if (typeof resumable.resume !== 'function') return false;
  try {
    await resumable.resume();
    return isContextRunning(sharedContext);
  } catch {
    return false;
  }
}

/**
 * Unified Audio Director coordinating:
 * - Single shared `BaseAudioContext`
 * - Per-category `GainNode` submixes (`ambience`, `soundscape`, `weather`, `craft`, `fauna`,
 *   `footsteps`, `stings`, `echoStones`, `ui`)
 * - Composable sidechain ducking (`duck`/`unduck`)
 * - Accessibility mono fold-down (`30-accessibility.md`)
 * - Master `DynamicsCompressorNode` limiter preventing multi-engine clipping
 * - Integrated `AcousticCueBus` for WCAG directional captions & WebMCP/MCP agent hearing
 */
export class AudioDirector {
  readonly cues: AcousticCueBus;
  readonly #ctx: BaseAudioContext | null;
  readonly #categoryGains = new Map<AudioBusCategory, GainNode>();
  readonly #duckGains = new Map<AudioBusCategory, GainNode>();
  readonly #categoryValues = new Map<AudioBusCategory, number>();
  readonly #duckFactors = new Map<AudioBusCategory, number>();
  readonly #activeDucks = new Map<string, ActiveDuck>();
  readonly #mixBus: GainNode | null;
  readonly #monoBus: GainNode | null;
  readonly #limiter: DynamicsCompressorNode | null;
  readonly #masterGain: GainNode | null;
  #masterVolume: number;
  #muted: boolean;
  #mono: boolean;
  #disposed = false;

  constructor(opts: AudioDirectorOptions = {}) {
    this.cues = new AcousticCueBus({
      nowMs: opts.nowMs,
      maxHistory: opts.maxCueHistory,
      defaultTtlMs: opts.defaultCueTtlMs,
    });
    this.#masterVolume = clampGain(opts.masterVolume, DEFAULT_MASTER_VOLUME);
    this.#muted = Boolean(opts.muted);
    this.#mono = Boolean(opts.mono);

    for (const cat of AUDIO_BUS_CATEGORIES) {
      this.#categoryValues.set(cat, DEFAULT_CATEGORY_GAINS[cat]);
      this.#duckFactors.set(cat, 1.0);
    }

    let ctx: BaseAudioContext | null = null;
    if (opts.context !== undefined) {
      ctx = opts.context;
    } else if (typeof opts.createContext === 'function') {
      try {
        ctx = opts.createContext();
      } catch {
        ctx = null;
      }
    } else {
      ctx = acquireSharedAudioContext();
    }
    this.#ctx = ctx && ctx.state !== 'closed' ? ctx : null;

    if (!this.#ctx || typeof this.#ctx.createGain !== 'function') {
      this.#mixBus = null;
      this.#monoBus = null;
      this.#limiter = null;
      this.#masterGain = null;
      return;
    }

    const mixBus = this.#ctx.createGain();
    const monoBus = this.#ctx.createGain();
    const masterGain = this.#ctx.createGain();
    masterGain.gain.value = this.#muted ? 0 : this.#masterVolume;

    let limiter: DynamicsCompressorNode | null = null;
    if (typeof this.#ctx.createDynamicsCompressor === 'function') {
      try {
        limiter = this.#ctx.createDynamicsCompressor();
        const limCfg: AudioLimiterConfig = {
          thresholdDb: Number.isFinite(opts.limiter?.thresholdDb)
            ? (opts.limiter?.thresholdDb as number)
            : DEFAULT_AUDIO_LIMITER_CONFIG.thresholdDb,
          kneeDb: Number.isFinite(opts.limiter?.kneeDb)
            ? (opts.limiter?.kneeDb as number)
            : DEFAULT_AUDIO_LIMITER_CONFIG.kneeDb,
          ratio: Number.isFinite(opts.limiter?.ratio)
            ? (opts.limiter?.ratio as number)
            : DEFAULT_AUDIO_LIMITER_CONFIG.ratio,
          attackS: Number.isFinite(opts.limiter?.attackS)
            ? (opts.limiter?.attackS as number)
            : DEFAULT_AUDIO_LIMITER_CONFIG.attackS,
          releaseS: Number.isFinite(opts.limiter?.releaseS)
            ? (opts.limiter?.releaseS as number)
            : DEFAULT_AUDIO_LIMITER_CONFIG.releaseS,
        };
        if (limiter.threshold) limiter.threshold.value = limCfg.thresholdDb;
        if (limiter.knee) limiter.knee.value = limCfg.kneeDb;
        if (limiter.ratio) limiter.ratio.value = limCfg.ratio;
        if (limiter.attack) limiter.attack.value = limCfg.attackS;
        if (limiter.release) limiter.release.value = limCfg.releaseS;
      } catch {
        limiter = null;
      }
    }

    mixBus.connect(monoBus);
    if (limiter) {
      monoBus.connect(limiter);
      limiter.connect(masterGain);
    } else {
      monoBus.connect(masterGain);
    }
    masterGain.connect(this.#ctx.destination);

    this.#mixBus = mixBus;
    this.#monoBus = monoBus;
    this.#limiter = limiter;
    this.#masterGain = masterGain;
    this.#applyMonoMode();

    for (const cat of AUDIO_BUS_CATEGORIES) {
      const catGain = this.#ctx.createGain();
      const duckGain = this.#ctx.createGain();
      catGain.gain.value = DEFAULT_CATEGORY_GAINS[cat];
      duckGain.gain.value = 1.0;
      catGain.connect(duckGain);
      duckGain.connect(mixBus);
      this.#categoryGains.set(cat, catGain);
      this.#duckGains.set(cat, duckGain);
    }

    safeObsEvent('audio.director.init', {
      hasLimiter: limiter !== null,
      mono: this.#mono,
      categories: AUDIO_BUS_CATEGORIES.length,
    });
  }

  /** The underlying shared `BaseAudioContext`, or `null` when running headless. */
  get context(): BaseAudioContext | null {
    return this.#disposed ? null : this.#ctx;
  }

  /** The master compressor/limiter node (null in headless mode or minimal mocks). */
  get limiter(): DynamicsCompressorNode | null {
    return this.#disposed ? null : this.#limiter;
  }

  /** The final master output `GainNode` feeding `context.destination`. */
  get masterOutput(): GainNode | null {
    return this.#disposed ? null : this.#masterGain;
  }

  /** True after `dispose()` has been called. */
  get disposed(): boolean {
    return this.#disposed;
  }

  /** Returns the input `GainNode` for `category` so engines connect directly to their submix. */
  categoryInput(category: AudioBusCategory): GainNode | null {
    if (this.#disposed || !isAudioBusCategory(category)) return null;
    return this.#categoryGains.get(category) ?? null;
  }

  /** Connects an `AudioNode` into the given category submix; returns `true` on success. */
  connect(source: AudioNode, category: AudioBusCategory): boolean {
    const dest = this.categoryInput(category);
    if (!dest || !source || typeof source.connect !== 'function') return false;
    try {
      source.connect(dest);
      return true;
    } catch {
      return false;
    }
  }

  /** Sets master linear volume in `[0, 2]`. */
  setMasterVolume(volume: number, smoothMs = 25): void {
    if (this.#disposed) return;
    this.#masterVolume = clampGain(volume, this.#masterVolume);
    this.#applyMasterGain(clampSmoothingS(smoothMs, 25));
  }

  /** Toggles master mute cleanly without forgetting the user's `masterVolume`. */
  setMuted(muted: boolean, smoothMs = 20): void {
    if (this.#disposed) return;
    this.#muted = Boolean(muted);
    this.#applyMasterGain(clampSmoothingS(smoothMs, 20));
  }

  /** Enables or disables stereo-to-mono fold-down (`30-accessibility.md`). */
  setMono(mono: boolean): void {
    if (this.#disposed) return;
    this.#mono = Boolean(mono);
    this.#applyMonoMode();
  }

  /** Sets linear gain in `[0, 2]` for one mix category. */
  setCategoryGain(category: AudioBusCategory, gain: number, smoothMs = 30): void {
    if (this.#disposed || !isAudioBusCategory(category)) return;
    const clamped = clampGain(gain, this.#categoryValues.get(category) ?? 1);
    this.#categoryValues.set(category, clamped);
    const node = this.#categoryGains.get(category);
    setParamSmooth(node?.gain, this.#ctx, clamped, clampSmoothingS(smoothMs, 30));
  }

  /**
   * Activates or refreshes a named sidechain ducker on `req.targets`.
   * Overlapping duckers compose cleanly via `min(gainScale)` per category.
   */
  duck(req: SidechainDuckRequest): boolean {
    if (this.#disposed || !req || typeof req !== 'object' || typeof req.id !== 'string') {
      return false;
    }
    const id = req.id.trim();
    if (!id || !Array.isArray(req.targets) || req.targets.length === 0) return false;

    const validTargets = new Set<AudioBusCategory>();
    for (let i = 0; i < req.targets.length; i++) {
      const cat = req.targets[i];
      if (isAudioBusCategory(cat)) validTargets.add(cat);
    }
    if (validTargets.size === 0) return false;

    const prev = this.#activeDucks.get(id);
    if (prev?.timer !== null && prev?.timer !== undefined) {
      clearTimeout(prev.timer);
    }

    const gainScale = clampDuckScale(req.gainScale);
    const releaseMs =
      req.releaseMs !== undefined && Number.isFinite(req.releaseMs) && req.releaseMs >= 0
        ? req.releaseMs
        : 220;
    const attackS = clampSmoothingS(req.attackMs, 45);

    const entry: ActiveDuck = {
      id,
      targets: validTargets,
      gainScale,
      releaseMs,
      timer: null,
    };

    if (req.holdMs !== undefined && Number.isFinite(req.holdMs) && req.holdMs > 0) {
      entry.timer = setTimeout(
        () => {
          this.unduck(id);
        },
        Math.min(60_000, Math.floor(req.holdMs)),
      );
    }

    this.#activeDucks.set(id, entry);
    this.#recomputeDuckFactors(attackS);
    return true;
  }

  /** Releases a named sidechain ducker and smoothly restores target categories. */
  unduck(id: string): boolean {
    if (this.#disposed || typeof id !== 'string') return false;
    const key = id.trim();
    const existing = this.#activeDucks.get(key);
    if (!existing) return false;
    if (existing.timer !== null) clearTimeout(existing.timer);
    this.#activeDucks.delete(key);
    this.#recomputeDuckFactors(clampSmoothingS(existing.releaseMs, 220));
    return true;
  }

  /** Releases all active sidechain duckers immediately. */
  clearDucks(releaseMs = 150): void {
    for (const d of this.#activeDucks.values()) {
      if (d.timer !== null) clearTimeout(d.timer);
    }
    this.#activeDucks.clear();
    if (!this.#disposed) {
      this.#recomputeDuckFactors(clampSmoothingS(releaseMs, 150));
    }
  }

  /** Emits a spatial `AcousticCue` into `this.cues` and records `obs` counter telemetry. */
  emitCue(input: AcousticCueInput): AcousticCue | null {
    if (this.#disposed) return null;
    const cue = this.cues.emit(input);
    if (cue) safeObsCount('audio.cue.emitted', 1);
    return cue;
  }

  /** Resumes the underlying `AudioContext` if suspended. */
  async resume(): Promise<boolean> {
    if (this.#disposed || !this.#ctx || this.#ctx.state === 'closed') return false;
    if (isContextRunning(this.#ctx)) return true;
    const resumable = this.#ctx as { resume?: () => Promise<void> };
    if (typeof resumable.resume !== 'function') return false;
    try {
      await resumable.resume();
      return isContextRunning(this.#ctx);
    } catch {
      return false;
    }
  }

  /** Returns a read-only snapshot of master volume, mute, mono, category gains, and active duck factors. */
  getMixState(): AudioMixState {
    const categories = {} as Record<AudioBusCategory, number>;
    const duckFactors = {} as Record<AudioBusCategory, number>;
    for (const cat of AUDIO_BUS_CATEGORIES) {
      categories[cat] = this.#categoryValues.get(cat) ?? 1;
      duckFactors[cat] = this.#duckFactors.get(cat) ?? 1;
    }
    return {
      master: this.#masterVolume,
      muted: this.#muted,
      mono: this.#mono,
      categories,
      duckFactors,
    };
  }

  /** Tears down all timers, cue listeners, and audio node connections cleanly. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.clearDucks(0);
    this.cues.dispose();
    const nodes: Array<AudioNode | null> = [
      ...this.#categoryGains.values(),
      ...this.#duckGains.values(),
      this.#mixBus,
      this.#monoBus,
      this.#limiter,
      this.#masterGain,
    ];
    for (const n of nodes) {
      if (!n) continue;
      try {
        n.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    }
    this.#categoryGains.clear();
    this.#duckGains.clear();
  }

  #applyMasterGain(tauS: number): void {
    const target = this.#muted ? 0 : this.#masterVolume;
    setParamSmooth(this.#masterGain?.gain, this.#ctx, target, tauS);
  }

  #applyMonoMode(): void {
    if (!this.#monoBus) return;
    try {
      if (this.#mono) {
        this.#monoBus.channelCount = 1;
        this.#monoBus.channelCountMode = 'explicit';
        this.#monoBus.channelInterpretation = 'speakers';
      } else {
        this.#monoBus.channelCount = 2;
        this.#monoBus.channelCountMode = 'max';
        this.#monoBus.channelInterpretation = 'speakers';
      }
    } catch {
      // Tolerate minimal AudioNode mocks with read-only channel properties.
    }
  }

  #recomputeDuckFactors(tauS: number): void {
    for (const cat of AUDIO_BUS_CATEGORIES) {
      let factor = 1.0;
      for (const d of this.#activeDucks.values()) {
        if (d.targets.has(cat) && d.gainScale < factor) {
          factor = d.gainScale;
        }
      }
      const prev = this.#duckFactors.get(cat) ?? 1.0;
      if (prev !== factor) {
        this.#duckFactors.set(cat, factor);
        const node = this.#duckGains.get(cat);
        setParamSmooth(node?.gain, this.#ctx, factor, tauS);
      }
    }
  }
}

/** Creates an isolated `AudioDirector` instance. */
export function createAudioDirector(opts: AudioDirectorOptions = {}): AudioDirector {
  return new AudioDirector(opts);
}

/**
 * Returns the process-wide shared `AudioDirector` singleton (sharing one `AudioContext`
 * across all audio engines in the tab). Re-creates automatically if previously disposed.
 */
export function getSharedAudioDirector(opts: AudioDirectorOptions = {}): AudioDirector {
  if (sharedDirector && !sharedDirector.disposed) {
    return sharedDirector;
  }
  sharedDirector = new AudioDirector(opts);
  return sharedDirector;
}

/** Disposes and clears the shared `AudioDirector` and optional shared `AudioContext` (for tests/teardown). */
export function resetSharedAudioDirector(closeContext = false): void {
  if (sharedDirector) {
    sharedDirector.dispose();
    sharedDirector = null;
  }
  if (closeContext && sharedContext) {
    const closable = sharedContext as { close?: () => Promise<void> };
    if (typeof closable.close === 'function') {
      try {
        void closable.close();
      } catch {
        // Ignore close errors during teardown.
      }
    }
    sharedContext = null;
  } else if (closeContext) {
    sharedContext = null;
  }
}
