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
import { deltaPosS, parseFlags, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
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
  triggerFaunaCall,
  triggerFaunaScatter,
  type World,
} from '@arcward/sim';
import { type FaunaCatalog, heightAt, type RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import { unlockAudioContextOnGesture } from '../audio/gesture-unlock.ts';
import { type SharedRafHandle, subscribeSharedRaf } from '../shared/raf-loop.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  computeCallEffectiveRadius,
  createMutableSeasonalMigrationState,
  ECOLOGY_MIGRATION_EVENT,
  evaluateSpatialCallResponse,
  FAUNA_CALL_COOLDOWN_MS,
  FAUNA_CALL_DEFAULT_RADIUS_M,
  FAUNA_CALL_EVENT,
  FAUNA_CALL_FEEDBACK_WINDOW_S,
  FAUNA_CALL_REQUEST_EVENT,
  type FaunaCallKind,
  type FaunaCallRequestDetail,
  type FaunaCallResponseSummary,
  type FaunaCallResult,
  type FaunaSeasonalMigrationState,
  formatFaunaCallMessage,
  ingestEcologySnapshotInto,
  isPosOnOptionBGlass,
  normalizeFaunaCallKind,
  resetSeasonalMigrationState,
  snapshotSeasonalMigrationState,
} from './calls.ts';
import {
  createFaunaGuideBridge,
  type FaunaGuideBridge,
  type FaunaGuideStorageLike,
} from './guide.ts';
import { resolveFaunaHabitatContext } from './habitat-flavor.ts';
import {
  createFaunaBatchPacker,
  createFaunaRenderSender,
  type FaunaRenderSender,
  type FaunaSpeciesRenderSpec,
  NO_MODULAR_FAUNA_FLAG,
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
  readonly seasonalMigration?: FaunaSeasonalMigrationState;
  readonly lastCall?: FaunaCallResponseSummary | null;
  readonly onOptionBGlass?: boolean;
  readonly habitatLabel?: string;
  readonly biomeGeneratorId?: string;
  readonly biomeFaunaFlavor?: string;
}

export interface FaunaController {
  readonly snapshot: FaunaStatusSnapshot | null;
  readonly quietObserve: boolean;
  readonly seasonalMigration: FaunaSeasonalMigrationState;
  stepNow(): FaunaStatusSnapshot | null;
  triggerCall(
    kind: FaunaCallKind,
    radiusM?: number,
    callOpts?: { readonly force?: boolean },
  ): FaunaCallResult;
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
  readonly callCooldownMs?: number;
  readonly dispatchSimCall?: (
    world: World,
    pos: RingPos,
    kind: FaunaCallKind,
    radiusM: number,
  ) => number;
  readonly createAudioController?: (opts: {
    readonly onCue?: (cue: FaunaCueEvent) => void;
    readonly seed?: bigint | number;
  }) => FaunaAudioController;
  readonly showGuideTrigger?: boolean;
  readonly modularFaunaEnabled?: boolean;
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
  aglM: number;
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
    ...(sp.morphology ? { morphology: sp.morphology } : {}),
    bodyLengthM: sp.bodyLengthM,
    shoulderHeightM: sp.shoulderHeightM,
    cruiseSpeedMps: sp.cruiseSpeedMps,
    baseRgb: sp.baseRgb,
    accentRgb: sp.accentRgb,
  }));
}

function hasNoModularFaunaFlag(
  app: {
    readonly flags?: readonly string[];
    readonly address?: { readonly flags?: readonly string[] };
  },
  win?: Pick<Window, 'location'> | Window,
): boolean {
  if (Array.isArray(app.flags) && app.flags.includes(NO_MODULAR_FAUNA_FLAG)) return true;
  if (Array.isArray(app.address?.flags) && app.address.flags.includes(NO_MODULAR_FAUNA_FLAG)) {
    return true;
  }
  const winSearch = win && typeof win === 'object' ? win.location?.search : undefined;
  const globalSearch =
    typeof globalThis.location?.search === 'string' ? globalThis.location.search : '';
  const search = typeof winSearch === 'string' ? winSearch : globalSearch;
  return search.includes(NO_MODULAR_FAUNA_FLAG) && parseFlags(search).has(NO_MODULAR_FAUNA_FLAG);
}

/**
 * Attaches the lazy `?flags=fauna` end-to-end simulation (`@arcward/sim`), render MessagePort
 * bridge (`render-fauna`), and gesture-gated audio + accessibility cue loop (`@arcward/audio`)
 * to `app`.
 */
export function attachFaunaExperience(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> & {
    readonly flags?: readonly string[];
    readonly address?: { readonly flags?: readonly string[] };
  },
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
  let lastLookYaw = 0;
  let lastState: ReturnType<typeof getFaunaState> = null;
  let quietObserve = false;
  let guide: FaunaGuideBridge | null = null;
  let lastCallTsMs = Number.NEGATIVE_INFINITY;
  let activeCallSummary: FaunaCallResponseSummary | null = null;
  const callCooldownMs =
    typeof opts.callCooldownMs === 'number' &&
    Number.isFinite(opts.callCooldownMs) &&
    opts.callCooldownMs >= 0
      ? opts.callCooldownMs
      : FAUNA_CALL_COOLDOWN_MS;
  const migrationState = createMutableSeasonalMigrationState();

  const simCallFn: (world: World, pos: RingPos, kind: FaunaCallKind, radiusM: number) => number =
    opts.dispatchSimCall ?? triggerFaunaCall;

  const packer = createFaunaBatchPacker(FAUNA_MAX_CREATURES);
  const modularFaunaEnabled =
    typeof opts.modularFaunaEnabled === 'boolean'
      ? opts.modularFaunaEnabled
      : !hasNoModularFaunaFlag(app, opts.win);
  const sender: FaunaRenderSender | null = opts.renderPort
    ? createFaunaRenderSender(opts.renderPort)
    : null;
  sender?.setModularEnabled?.(modularFaunaEnabled);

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

  const applyFaunaAudioGain = () => {
    if (stopped) return;
    const prefs = a11ySub.get();
    const gain = muteSub.get() ? 0 : prefs.ambienceGain;
    audioInput.faunaGain = gain;
    audioInput.mono = prefs.monoAudio;
    audio.update({ faunaGain: gain, mono: prefs.monoAudio }, safeNowMs());
  };

  const a11ySub = subscribeAudioA11yPreferences(
    () => {
      applyFaunaAudioGain();
    },
    { doc: doc ?? null },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      applyFaunaAudioGain();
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
    aglM: 0,
    faunaGain: muteSub.get() ? 0 : initialA11y.ambienceGain,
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
    activeCallSummary = null;
    lastCallTsMs = Number.NEGATIVE_INFINITY;
    resetSeasonalMigrationState(migrationState);
    guide?.resetForRing();
    obs.event('web.fauna.ring', { ring: spec.name });
  };

  const gestureUnlock = unlockAudioContextOnGesture(
    () => {
      if (!stopped) audio.unlock();
    },
    { target: doc, capture: true },
  );
  const removeUnlockListeners = (): void => {
    gestureUnlock.dispose();
  };

  if (app.spec) {
    initRing(app.spec);
    obs.event('web.fauna.start', { ring: app.spec.name });
  }

  guide = createFaunaGuideBridge({
    win,
    doc,
    storage: opts.guideStorage,
    discoverRadiusM: opts.discoverRadiusM,
    showTrigger: opts.showGuideTrigger,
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

  const seenEcologyEvents = new WeakSet<Event>();
  const handleEcologyEvent = (ev: Event): void => {
    if (stopped || !ev || seenEcologyEvents.has(ev)) return;
    seenEcologyEvents.add(ev);
    const detail = (ev as CustomEvent).detail;
    if (ingestEcologySnapshotInto(migrationState, detail, currentRingKey)) {
      guide?.setSeasonalContext(migrationState.corridorLabel);
    }
  };

  const triggerCall = (
    kind: FaunaCallKind,
    radiusM = FAUNA_CALL_DEFAULT_RADIUS_M,
    callOpts?: { readonly force?: boolean },
  ): FaunaCallResult => {
    const now = safeNowMs();
    const validKind = normalizeFaunaCallKind(kind) ?? 'beckon';
    const emptyResult = (
      message: string,
      cooledDown = false,
      onGlass = false,
    ): FaunaCallResult => ({
      kind: validKind,
      affectedCount: 0,
      effectiveRadiusM: 0,
      nearestDistM: null,
      direction: 'nearby',
      onOptionBGlass: onGlass,
      cooledDown,
      message,
      tsMs: now,
    });

    if (stopped) return emptyResult('Fauna experience is inactive.');
    const spec = app.spec;
    const pos = app.readCurrentView?.()?.pos ?? app.readLiveView?.()?.pos ?? lastValidPos;
    if (!spec || !isFinitePos(pos)) {
      return emptyResult('Waiting for active ring position.');
    }

    const effectiveRadiusM = computeCallEffectiveRadius(validKind, radiusM, quietObserve);
    if (effectiveRadiusM <= 0) {
      return emptyResult('Call radius must be positive.');
    }

    const force = callOpts?.force === true;
    if (!force && now - lastCallTsMs < callCooldownMs) {
      return emptyResult('Call resting briefly — wait a moment before calling again.', true);
    }

    lastCallTsMs = now;
    const onOptionBGlass = isPosOnOptionBGlass(spec, pos);
    const spatial = evaluateSpatialCallResponse(
      spec,
      pos,
      lastLookYaw,
      lastState,
      effectiveRadiusM,
    );

    let simAffected = 0;
    try {
      const res = simCallFn(simWorld, pos, validKind, effectiveRadiusM);
      if (typeof res === 'number' && Number.isFinite(res) && res > 0) {
        simAffected = Math.floor(res);
      }
    } catch {
      // Isolate optional sim call errors cleanly.
    }

    const affectedCount = Math.max(simAffected, spatial.affectedCount);

    lastState = getFaunaState(simWorld);
    const message = formatFaunaCallMessage(
      validKind,
      affectedCount,
      spatial.nearestDistM,
      spatial.direction,
      onOptionBGlass,
    );

    const callIntensity = validKind === 'scatter' ? 0.9 : validKind === 'beckon' ? 0.72 : 0.52;
    safeCall(() => {
      audio.triggerCall(spatial.dominantAudioKind, spatial.pan, callIntensity);
    });

    if (doc && typeof CustomEvent === 'function') {
      safeCall(() => {
        doc.dispatchEvent(
          new CustomEvent(AUDIO_CAPTIONS_CUE_EVENT, {
            detail: {
              kind: `fauna-call-${validKind}`,
              label: message,
              direction: spatial.pan < -0.2 ? 'left' : spatial.pan > 0.2 ? 'right' : 'center',
              pan: spatial.pan,
              intensity: callIntensity,
              tsMs: now,
            },
          }),
        );
      });
    }

    activeCallSummary = {
      kind: validKind,
      remainingS: FAUNA_CALL_FEEDBACK_WINDOW_S,
      affectedCount,
      message,
    };
    guide?.setExternalStatus(message);

    const result: FaunaCallResult = {
      kind: validKind,
      affectedCount,
      effectiveRadiusM,
      nearestDistM: spatial.nearestDistM,
      direction: spatial.direction,
      onOptionBGlass,
      cooledDown: false,
      message,
      tsMs: now,
    };

    if (win && typeof CustomEvent === 'function') {
      safeCall(() => {
        win.dispatchEvent(new CustomEvent<FaunaCallResult>(FAUNA_CALL_EVENT, { detail: result }));
      });
    }
    obs.event('web.fauna.call', { kind: validKind, affected: affectedCount });
    return result;
  };

  const seenCallRequestEvents = new WeakSet<Event>();
  const handleCallRequestEvent = (ev: Event): void => {
    if (stopped || !ev || seenCallRequestEvents.has(ev)) return;
    seenCallRequestEvents.add(ev);
    const detail = (ev as CustomEvent<FaunaCallRequestDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    const validKind = normalizeFaunaCallKind(detail.kind);
    if (!validKind) return;
    triggerCall(validKind, detail.radiusM, { force: detail.force });
  };

  const passiveOpts: AddEventListenerOptions = { passive: true };
  win?.addEventListener?.(ECOLOGY_MIGRATION_EVENT, handleEcologyEvent, passiveOpts);
  if (doc && (doc as unknown) !== (win as unknown)) {
    doc.addEventListener?.(ECOLOGY_MIGRATION_EVENT, handleEcologyEvent, passiveOpts);
  }
  win?.addEventListener?.(FAUNA_CALL_REQUEST_EVENT, handleCallRequestEvent, passiveOpts);
  if (doc && (doc as unknown) !== (win as unknown)) {
    doc.addEventListener?.(FAUNA_CALL_REQUEST_EVENT, handleCallRequestEvent, passiveOpts);
  }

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
    lastLookYaw = lookYaw;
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
    let groundH = 0;
    try {
      const h = heightAt(activeCtx, pos.ts0, pos.s, pos.u);
      if (Number.isFinite(h)) groundH = h;
    } catch {
      groundH = 0;
    }
    const aglM = Math.max(0, pos.h - groundH);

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
      const creatureH = creatures.h[i] as number;
      const dH = Number.isFinite(creatureH) ? Math.abs(creatureH - pos.h) : 0;
      if (sp.bodyPlan === 'glider' && dH > 120) continue;
      if (sp.bodyPlan !== 'glider' && dH > 80) continue;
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
    const ecoActive = migrationState.active && migrationState.ringKey === rk;
    const ecoHealth = ecoActive ? migrationState.ecologyHealth : 0.72;
    const growthBoost = ecoActive ? Math.max(0.65, Math.min(1.35, migrationState.growthScale)) : 1;
    const wetBoost = ecoActive ? Math.max(0.7, Math.min(1.3, migrationState.wetnessScale)) : 1;
    audioInput.ecologyHealth = ecoHealth;
    audioInput.birdScore = clamp01(
      (daylight * 0.8 + (gliderCount > 0 ? 0.25 : 0)) * (0.85 + 0.15 * growthBoost),
    );
    audioInput.insectScore = clamp01((1 - daylight * 0.4) * 0.65 * (0.85 + 0.15 * wetBoost));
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
    audioInput.aglM = aglM;

    const audioFrame = audio.updateWorldState(audioInput as FaunaWorldAudioInput, safeNowMs());

    if (activeCallSummary !== null) {
      const nextRemaining = activeCallSummary.remainingS - dtS;
      activeCallSummary =
        nextRemaining > 0
          ? {
              kind: activeCallSummary.kind,
              remainingS: nextRemaining,
              affectedCount: activeCallSummary.affectedCount,
              message: activeCallSummary.message,
            }
          : null;
    }

    if (sender) {
      const batch = packer.pack(rk, state.creatureCount, creatures, cachedRenderSpecs, spec);
      sender.send(batch);
    }

    const habitatCtx = resolveFaunaHabitatContext(spec, pos);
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
      seasonalMigration: snapshotSeasonalMigrationState(migrationState),
      lastCall: activeCallSummary,
      onOptionBGlass: habitatCtx.onOptionBGlass,
      habitatLabel: habitatCtx.habitatLabel,
      biomeGeneratorId: habitatCtx.biomeGeneratorId,
      biomeFaunaFlavor: habitatCtx.biomeFaunaFlavor,
    };
    lastSnapshot = snapshot;
    guide?.sync();

    if (win && typeof CustomEvent === 'function') {
      safeCall(() => win.dispatchEvent(new CustomEvent(FAUNA_STATE_EVENT, { detail: snapshot })));
    }

    return snapshot;
  };

  stepNow();
  const useSharedRaf =
    intervalMs > 0 && Boolean(win && typeof win.requestAnimationFrame === 'function');
  const rafHandle: SharedRafHandle | null = useSharedRaf
    ? subscribeSharedRaf(
        () => {
          if (!stopped) stepNow();
        },
        { win, doc, intervalMs },
      )
    : null;
  const timerId =
    intervalMs > 0 && !useSharedRaf
      ? win
        ? win.setInterval(stepNow, intervalMs)
        : setInterval(stepNow, intervalMs)
      : undefined;
  if (timerId !== undefined) {
    (timerId as unknown as { unref?: () => void }).unref?.();
  }

  return {
    get snapshot() {
      return lastSnapshot;
    },
    get quietObserve() {
      return quietObserve;
    },
    get seasonalMigration() {
      return snapshotSeasonalMigrationState(migrationState);
    },
    stepNow,
    triggerCall,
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
      if (!stopped) gestureUnlock.trigger();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      safeCall(() => rafHandle?.dispose());
      if (timerId !== undefined) {
        safeCall(() => {
          if (win) win.clearInterval(timerId as number);
          else clearInterval(timerId);
        });
      }
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      safeCall(removeUnlockListeners);
      safeCall(() =>
        win?.removeEventListener?.(ECOLOGY_MIGRATION_EVENT, handleEcologyEvent, passiveOpts),
      );
      if (doc && (doc as unknown) !== (win as unknown)) {
        safeCall(() =>
          doc.removeEventListener?.(ECOLOGY_MIGRATION_EVENT, handleEcologyEvent, passiveOpts),
        );
      }
      safeCall(() =>
        win?.removeEventListener?.(FAUNA_CALL_REQUEST_EVENT, handleCallRequestEvent, passiveOpts),
      );
      if (doc && (doc as unknown) !== (win as unknown)) {
        safeCall(() =>
          doc.removeEventListener?.(FAUNA_CALL_REQUEST_EVENT, handleCallRequestEvent, passiveOpts),
        );
      }
      safeCall(unsubRing);
      safeCall(() => guide?.stop());
      guide = null;
      lastState = null;
      lastValidPos = null;
      activeCallSummary = null;
      resetSeasonalMigrationState(migrationState);
      safeCall(() => sender?.clear());
      safeCall(() => sender?.close());
      safeCall(() => audio.dispose());
      lastSnapshot = null;
      safeCall(() => obs.event('web.fauna.stop', { ring: currentRingKey ?? 'none' }));
    },
  };
}
