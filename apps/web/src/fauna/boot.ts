// Lazy-loaded `?flags=fauna` end-to-end web coordinator (`docs/tasks/web-fauna-flag.md`, #1356).
// Bridges LIVE `@arcward/worldgen` fauna catalogs & placements, `@arcward/light` solar phase,
// `@arcward/sim` `stepFauna` local steering, `render-fauna` transferable `FaunaRenderBatch`
// MessagePort frames, and gesture-gated `@arcward/audio` `audio-fauna` stereo soundscapes +
// WCAG 2.2 AA directional accessibility cues (`arcward:audio-fauna-cue`).
import {
  AUDIO_FAUNA_CUE_EVENT,
  createFaunaAudioController,
  type FaunaAudioController,
  type FaunaAudioFrame,
  type FaunaCueEvent,
  type FaunaWorldAudioInput,
} from '@arcward/audio';
import { deltaPosS, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  createWorld,
  FAUNA_MAX_CREATURES,
  getFaunaState,
  SIM_FAUNA_FLAG,
  setRing,
  stepFauna,
  teleport,
  triggerFaunaScatter,
  type World,
} from '@arcward/sim';
import type { FaunaCatalog, RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT, subscribeAudioA11yPreferences } from '../audio/a11y-bridge.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  createFaunaGuideBridge,
  type FaunaGuideBridge,
  type FaunaGuideStorageLike,
} from './guide.ts';
import {
  createFaunaBatchPacker,
  createFaunaRenderSender,
  type FaunaRenderSender,
  type FaunaSpeciesRenderSpec,
} from './render-bridge.ts';

/** CustomEvent name dispatched on `window` whenever `?flags=fauna` steps a frame. */
export const FAUNA_STATE_EVENT = 'arcward:fauna';

/** Default steady-state cadence (20 Hz = 50 ms) matching worker telemetry smoothness. */
export const FAUNA_DEFAULT_INTERVAL_MS = 50;

const AIR_THICKNESS_FALLBACK_M = 8_000;

export interface FaunaStatusSnapshot {
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly speciesCount: number;
  readonly creatureCount: number;
  readonly gliderCount: number;
  readonly grazerCount: number;
  readonly burrowerCount: number;
  readonly daylight: number;
  readonly submerged: boolean;
  readonly unlockedAudio: boolean;
  readonly audioFrame: FaunaAudioFrame;
}

export interface FaunaController {
  readonly snapshot: FaunaStatusSnapshot | null;
  readonly quietObserve: boolean;
  stepNow(): FaunaStatusSnapshot | null;
  triggerScatter(radiusM?: number): number;
  unlockAudio(): void;
  stop(): void;
}

export interface AttachFaunaOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly renderPort?: MessagePort | null;
  readonly intervalMs?: number;
  readonly nowMs?: () => number;
  readonly guideStorage?: FaunaGuideStorageLike | null;
  readonly discoverRadiusM?: number;
  readonly createAudioController?: (opts: {
    readonly onCue?: (cue: FaunaCueEvent) => void;
    readonly seed?: bigint | number;
  }) => FaunaAudioController;
}

interface MutableWorldAudioInput {
  ecologyHealth: number;
  birdScore: number;
  insectScore: number;
  gliderCount: number;
  grazerCount: number;
  burrowerCount: number;
  gliderPan: number;
  herdPan: number;
  daylight: number;
  shelter: number;
  submerged: number;
  airDensity: number;
  airThicknessM: number;
  heightM: number;
  faunaGain: number;
  mono: boolean;
}

const MIN_INTERVAL_MS = 16;
const MAX_INTERVAL_MS = 60_000;

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isFiniteLook(
  look: readonly [number, number] | null | undefined,
): look is [number, number] {
  return (
    Array.isArray(look) && look.length >= 2 && Number.isFinite(look[0]) && Number.isFinite(look[1])
  );
}

function sanitizeIntervalMs(intervalMs: number | undefined): number {
  if (intervalMs === 0) return 0;
  if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs < 0) {
    return FAUNA_DEFAULT_INTERVAL_MS;
  }
  return Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, Math.floor(intervalMs)));
}

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown and callback errors so all resources clean up.
  }
}

function clamp01(x: number): number {
  return x > 0 ? Math.min(x, 1) : 0;
}

function buildRenderSpecs(catalog: FaunaCatalog): FaunaSpeciesRenderSpec[] {
  return catalog.species.map((sp) => ({
    id: sp.id,
    bodyPlan: sp.bodyPlan,
    bodyLengthM: sp.bodyLengthM,
    shoulderHeightM: sp.shoulderHeightM,
    cruiseSpeedMps: sp.cruiseSpeedMps,
    baseRgb: sp.baseRgb,
    accentRgb: sp.accentRgb,
  }));
}

/**
 * Attaches the lazy `?flags=fauna` end-to-end simulation (`@arcward/sim`), render MessagePort
 * bridge (`render-fauna`), and gesture-gated audio + accessibility cue loop (`@arcward/audio`)
 * to `app`.
 */
export function attachFaunaExperience(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachFaunaOptions = {},
): FaunaController {
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const nowMs = opts.nowMs ?? (() => Date.now());
  const safeNowMs = (): number => {
    try {
      const t = nowMs();
      if (typeof t === 'number' && Number.isFinite(t)) return t;
    } catch {
      // Fall back to wall clock when custom clock throws.
    }
    return Date.now();
  };
  const intervalMs = sanitizeIntervalMs(opts.intervalMs);
  const effectiveStepMs = intervalMs > 0 ? intervalMs : FAUNA_DEFAULT_INTERVAL_MS;
  const dtS = Math.max(0.01, Math.min(0.25, effectiveStepMs / 1000));

  let stopped = false;
  const simWorld: World = createWorld([SIM_FAUNA_FLAG]);
  let ctx: RingContext | null = null;
  let currentRingKey: RingKey | null = null;
  let lastCatalog: FaunaCatalog | null = null;
  let cachedRenderSpecs: readonly FaunaSpeciesRenderSpec[] = [];
  let lastSnapshot: FaunaStatusSnapshot | null = null;
  let lastValidPos: RingPos | null = null;
  let lastState: ReturnType<typeof getFaunaState> = null;
  let quietObserve = false;
  let guide: FaunaGuideBridge | null = null;

  const packer = createFaunaBatchPacker(FAUNA_MAX_CREATURES);
  const sender: FaunaRenderSender | null = opts.renderPort
    ? createFaunaRenderSender(opts.renderPort)
    : null;

  const emitCue = (cue: FaunaCueEvent): void => {
    if (stopped || typeof CustomEvent !== 'function') return;
    if (win) {
      safeCall(() => {
        win.dispatchEvent(new CustomEvent(AUDIO_FAUNA_CUE_EVENT, { detail: cue }));
      });
    }
    if (doc) {
      safeCall(() => {
        doc.dispatchEvent(
          new CustomEvent(AUDIO_CAPTIONS_CUE_EVENT, {
            detail: {
              kind: `fauna-${cue.kind}`,
              label: cue.label,
              direction: cue.direction,
              pan: cue.pan,
              intensity: cue.intensity,
              tsMs: cue.tsMs,
            },
          }),
        );
      });
    }
  };

  const audio: FaunaAudioController = (
    opts.createAudioController ?? ((audioOpts) => createFaunaAudioController(null, audioOpts))
  )({
    seed: app.spec?.seed,
    onCue: emitCue,
  });

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (stopped) return;
      audioInput.faunaGain = prefs.ambienceGain;
      audioInput.mono = prefs.monoAudio;
      audio.update({ faunaGain: prefs.ambienceGain, mono: prefs.monoAudio }, safeNowMs());
    },
    { doc: doc ?? null },
  );
  const initialA11y = a11ySub.get();

  // Reusable zero-allocation scratch state for steady-state 20 Hz stepping.
  const creaturePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const initLook: [number, number] = [0, 0];
  const audioInput: MutableWorldAudioInput = {
    ecologyHealth: 0.72,
    birdScore: 0.5,
    insectScore: 0.4,
    gliderCount: 0,
    grazerCount: 0,
    burrowerCount: 0,
    gliderPan: 0,
    herdPan: 0,
    daylight: 0.75,
    shelter: 0,
    submerged: 0,
    airDensity: 1,
    airThicknessM: AIR_THICKNESS_FALLBACK_M,
    heightM: 0,
    faunaGain: initialA11y.ambienceGain,
    mono: initialA11y.monoAudio,
  };

  const initRing = (spec: RingSpec): void => {
    const nextKey = safeRingKey(spec);
    if (!nextKey) return;
    const view = app.readCurrentView?.() ?? app.readLiveView?.();
    const spawnPos: RingPos = isFinitePos(view?.pos) ? view.pos : { ts0: 0, s: 0, u: 0, h: 10 };
    const spawnLook: readonly [number, number] = isFiniteLook(view?.look) ? view.look : initLook;

    let nextCtx: RingContext;
    try {
      nextCtx = sharedMainRingContext(spec);
      setRing(simWorld, spec, spawnPos, spawnLook);
    } catch {
      return;
    }
    const prevRingKey = currentRingKey;
    if (prevRingKey !== null) {
      sender?.clear(prevRingKey);
    } else {
      sender?.clear(nextKey);
    }
    ctx = nextCtx;
    currentRingKey = nextKey;
    lastCatalog = null;
    cachedRenderSpecs = [];
    lastState = null;
    guide?.resetForRing();
    obs.event('web.fauna.ring', { ring: spec.name });
  };

  const removeUnlockListeners = (): void => {
    if (!doc) return;
    doc.removeEventListener('pointerdown', handleUnlock, true);
    doc.removeEventListener('keydown', handleUnlock, true);
  };

  const handleUnlock = (): void => {
    if (stopped) return;
    audio.unlock();
    removeUnlockListeners();
  };

  if (doc) {
    doc.addEventListener('pointerdown', handleUnlock, { capture: true, passive: true });
    doc.addEventListener('keydown', handleUnlock, { capture: true, passive: true });
  }

  if (app.spec) {
    initRing(app.spec);
    obs.event('web.fauna.start', { ring: app.spec.name });
  }

  guide = createFaunaGuideBridge({
    win,
    doc,
    storage: opts.guideStorage,
    discoverRadiusM: opts.discoverRadiusM,
    getSpec: () => app.spec,
    getPos: () => lastValidPos,
    getState: () => lastState,
    onQuietObserveChanged: (enabled) => {
      quietObserve = enabled;
    },
  });

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    initRing(next.spec);
  });

  const stepNow = (): FaunaStatusSnapshot | null => {
    if (stopped) return null;
    const spec = app.spec;
    if (!spec) return null;
    const specKey = safeRingKey(spec);
    if (!specKey) return null;
    if (!ctx || currentRingKey !== specKey) {
      initRing(spec);
    }
    const activeCtx = ctx;
    const rk = currentRingKey;
    if (!activeCtx || !rk) return null;

    const currentView = app.readCurrentView?.() ?? null;
    const liveView = app.readLiveView?.() ?? null;
    const pos = currentView?.pos ?? liveView?.pos;
    if (!isFinitePos(pos)) return lastSnapshot;
    lastValidPos = pos;

    const lookYaw = Number.isFinite(currentView?.look?.[0])
      ? (currentView?.look?.[0] as number)
      : Number.isFinite(liveView?.look?.[0])
        ? (liveView?.look?.[0] as number)
        : 0;
    const lookPitch = Number.isFinite(currentView?.look?.[1])
      ? (currentView?.look?.[1] as number)
      : Number.isFinite(liveView?.look?.[1])
        ? (liveView?.look?.[1] as number)
        : 0;
    const timeS = currentView && Number.isFinite(currentView.timeS) ? currentView.timeS : 43_200;

    teleport(simWorld, pos, [lookYaw, lookPitch]);
    simWorld.clock.timeS = timeS;
    simWorld.tick = (simWorld.tick + 1) | 0;
    stepFauna(simWorld, dtS);

    const state = getFaunaState(simWorld);
    lastState = state;
    if (!state?.catalog) return lastSnapshot;
    if (lastCatalog !== state.catalog) {
      lastCatalog = state.catalog;
      cachedRenderSpecs = buildRenderSpecs(state.catalog);
    }

    const daylight = clamp01(Number.isFinite(state.sunDotUp) ? state.sunDotUp : 0.75);
    const submerged = pos.h < activeCtx.waterLevelM - 0.5;

    const creatures = state.creatures;
    const species = state.catalog.species;
    let gliderCount = 0;
    let grazerCount = 0;
    let burrowerCount = 0;
    let gliderPanSum = 0;
    let herdPanSum = 0;
    const C = spec.circumferenceM;
    const hasValidCirc = Number.isFinite(C) && C > 0;

    for (let i = 0; i < state.creatureCount; i++) {
      const sp = species[creatures.speciesId[i] as number];
      if (!sp) continue;
      let pan = 0;
      if (hasValidCirc) {
        creaturePos.ts0 = creatures.ts0[i] as number;
        creaturePos.s = creatures.s[i] as number;
        creaturePos.u = creatures.u[i] as number;
        const ds = deltaPosS(pos, creaturePos, C);
        const du = creaturePos.u - pos.u;
        const angle = Math.atan2(du, ds);
        const rawPan = Math.sin(angle - lookYaw);
        pan = Number.isFinite(rawPan) ? rawPan : 0;
      }

      if (sp.bodyPlan === 'glider') {
        gliderCount++;
        gliderPanSum += pan;
      } else if (sp.bodyPlan === 'burrower') {
        burrowerCount++;
        herdPanSum += pan;
      } else if (sp.bodyPlan === 'grazer') {
        grazerCount++;
        herdPanSum += pan;
      }
    }

    const herdTotal = grazerCount + burrowerCount;
    audioInput.ecologyHealth = 0.72;
    audioInput.birdScore = clamp01(daylight * 0.8 + (gliderCount > 0 ? 0.25 : 0));
    audioInput.insectScore = clamp01((1 - daylight * 0.4) * 0.65);
    audioInput.gliderCount = gliderCount;
    audioInput.grazerCount = grazerCount;
    audioInput.burrowerCount = burrowerCount;
    audioInput.gliderPan =
      gliderCount > 0 ? Math.max(-1, Math.min(1, gliderPanSum / gliderCount)) : 0;
    audioInput.herdPan = herdTotal > 0 ? Math.max(-1, Math.min(1, herdPanSum / herdTotal)) : 0;
    audioInput.daylight = daylight;
    audioInput.submerged = submerged ? 1 : 0;
    audioInput.airDensity = spec.atmosphere?.density ?? 1;
    audioInput.airThicknessM =
      (spec.atmosphere as { scaleHeightM?: number } | undefined)?.scaleHeightM ??
      AIR_THICKNESS_FALLBACK_M;
    audioInput.heightM = pos.h;

    const audioFrame = audio.updateWorldState(audioInput as FaunaWorldAudioInput, safeNowMs());

    if (sender) {
      const batch = packer.pack(rk, state.creatureCount, creatures, cachedRenderSpecs);
      sender.send(batch);
    }

    const snapshot: FaunaStatusSnapshot = {
      active: true,
      ringKey: rk,
      speciesCount: species.length,
      creatureCount: state.creatureCount,
      gliderCount,
      grazerCount,
      burrowerCount,
      daylight,
      submerged,
      unlockedAudio: audio.unlocked,
      audioFrame,
    };
    lastSnapshot = snapshot;
    guide?.sync();

    if (win && typeof CustomEvent === 'function') {
      safeCall(() => win.dispatchEvent(new CustomEvent(FAUNA_STATE_EVENT, { detail: snapshot })));
    }

    return snapshot;
  };

  stepNow();
  const timerId =
    intervalMs > 0
      ? win
        ? win.setInterval(stepNow, intervalMs)
        : setInterval(stepNow, intervalMs)
      : undefined;

  return {
    get snapshot() {
      return lastSnapshot;
    },
    get quietObserve() {
      return quietObserve;
    },
    stepNow,
    triggerScatter(radiusM = 80): number {
      if (stopped) return 0;
      const safeRadius = typeof radiusM === 'number' && Number.isFinite(radiusM) ? radiusM : 80;
      if (safeRadius <= 0) return 0;
      const pos = app.readCurrentView?.()?.pos ?? app.readLiveView?.()?.pos;
      if (!isFinitePos(pos)) return 0;
      const effectiveRadius = quietObserve ? safeRadius * 0.35 : safeRadius;
      const startled = triggerFaunaScatter(simWorld, pos, effectiveRadius);
      if (startled > 0) {
        lastState = getFaunaState(simWorld);
        guide?.sync(true);
      }
      return startled;
    },
    unlockAudio(): void {
      if (!stopped) handleUnlock();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timerId !== undefined) {
        safeCall(() => {
          if (win) win.clearInterval(timerId as number);
          else clearInterval(timerId);
        });
      }
      safeCall(() => a11ySub.stop());
      safeCall(removeUnlockListeners);
      safeCall(unsubRing);
      safeCall(() => guide?.stop());
      guide = null;
      lastState = null;
      lastValidPos = null;
      safeCall(() => sender?.clear());
      safeCall(() => sender?.close());
      safeCall(() => audio.dispose());
      lastSnapshot = null;
      safeCall(() => obs.event('web.fauna.stop', { ring: currentRingKey ?? 'none' }));
    },
  };
}
