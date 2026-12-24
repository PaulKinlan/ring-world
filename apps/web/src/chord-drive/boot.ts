// Lazy Tier 4 Sub-Orbital Pulse / Chord Drive controller (`?flags=chord-drive`,
// docs/tasks/sim-suborbital-chord-drive.md, Refs #331).
import {
  type CraftTier,
  deltaPosS,
  floorMod,
  normalisePos,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  abortChordDrive,
  CHORD_ARC_SAMPLES,
  CHORD_DRIVE_FLAG,
  type ChordArcSample,
  type ChordDriveState,
  type ChordHopPlan,
  type CraftControls,
  craftAirThicknessM,
  createChordArcSamples,
  createChordDriveState,
  createChordHopPlan,
  DEFAULT_CRAFT_TUNING,
  DEFAULT_FOV_RAD,
  engageChordDrive,
  maxChordSpeedMps,
  offsetPosSInPlace,
  planChordHop,
  RIM_MARGIN_M,
  stepChordDrive,
} from '@arcward/sim';
import {
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  CHORD_DRIVE_READY_EVENT,
  type ChordArcPreviewPoint,
  type ChordDriveActionDetail,
  type ChordDriveHudDetail,
  type ChordDrivePhase,
} from '@arcward/ui';
import { type RingContext, ringContext, sampleCoarse } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import {
  clearCraftTelemetry,
  craftUiApi,
  publishCraftTelemetry,
  subscribeCraftTelemetry,
} from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { intersectArchCylinder, pointerRayDir } from '../quick-jump/geometry.ts';
import { sectorOf } from '../world.ts';

/** Collision-free hotkey locking/clearing a ballistic chord target when above the air slab. */
export const CHORD_DRIVE_TARGET_KEY = 'KeyG';
/** Collision-free hotkey engaging pulse climb / aborting active chord flight. */
export const CHORD_DRIVE_LAUNCH_KEY = 'KeyH';
/** Default idle telemetry cadence when waiting on standby/locked status (10 Hz). */
export const CHORD_DRIVE_POLL_MS = 100;
/** Fixed physics integration substep matching `@arcward/sim`'s 60 Hz tick. */
export const CHORD_DRIVE_STEP_S = 1 / 60;
/** Minimum horizontal chord lock distance when aiming via raycast, metres. */
const MIN_AIM_TARGET_DIST_M = 25_000;
/** Default forward projection distance when aiming toward open sky/horizon, metres. */
const DEFAULT_FALLBACK_RANGE_M = 250_000;

export { CHORD_DRIVE_FLAG };

export interface ResolvedChordTarget {
  readonly pos: RingPos;
  readonly sector: string;
  readonly groundH: number;
  readonly bearingDeg: number;
  readonly distanceM: number;
}

export interface AttachChordDriveOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pollMs?: number;
  /** Maximum auto-aim chord distance, metres (defaults to `min(0.45 * C, max(2_000 km, 0.25 * R))`). */
  readonly maxTargetRangeM?: number;
  /** Test seam overriding ground height queries (avoids full RingContext allocations in tests). */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Test seam overriding sector string lookup. */
  readonly getSectorName?: (spec: RingSpec, pos: RingPos) => string;
  /** Test seam overriding monotonic clock in ms for frame deltas. */
  readonly nowMs?: () => number;
}

export interface ChordDriveController {
  readonly phase: ChordDrivePhase;
  sampleNow(): ChordDriveHudDetail | null;
  lockTarget(): ChordHopPlan | null;
  clearTarget(): void;
  engage(): boolean;
  abort(): boolean;
  stepFrame(dtS: number): ChordDriveHudDetail | null;
  stop(): void;
}

const IDLE_CONTROLS: CraftControls = {
  forward: 0,
  strafe: 0,
  ascend: false,
  descend: false,
  boost: false,
  boostPressed: false,
  yaw: 0,
  pitch: 0,
};

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapChordAbsS(pos: Readonly<RingPos> | null | undefined, circM: number): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeChordDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!isFinitePos(from as RingPos) || !isFinitePos(to as RingPos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const f = from as RingPos;
  const t = to as RingPos;
  if (
    Math.abs(f.ts0) <= 1e11 &&
    Math.abs(t.ts0) <= 1e11 &&
    Math.abs(f.s) <= circM * 4 &&
    Math.abs(t.s) <= circM * 4
  ) {
    const fast = deltaPosS(f, t, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapChordAbsS(f, circM);
  const b = wrapChordAbsS(t, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate host DOM/telemetry/teardown throws.
  }
}

/** Guards `KeyG`/`KeyH` against modal dialogs, IME/Shadow DOM editable controls, modifiers, repeats, and `.aw-clean`. */
export function shouldIgnoreChordHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement)) {
    return true;
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore throwing composedPath on non-standard event mocks.
    }
  }
  if (doc) {
    try {
      if (hasOpenModalDialog(doc)) return true;
    } catch {
      // Ignore selector errors on stub documents.
    }
  }
  try {
    if (doc?.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore non-standard documentElement mocks.
  }
  try {
    if (doc?.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore non-standard body mocks.
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean, [aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Ignore selector errors on non-standard stub documents.
    }
  }
  return false;
}

function clampU(spec: RingSpec, u: number): number {
  const halfW = Number.isFinite(spec.widthM) ? spec.widthM * 0.5 : 0;
  const maxU = Math.max(0, halfW - RIM_MARGIN_M);
  return Math.max(-maxU, Math.min(maxU, Number.isFinite(u) ? u : 0));
}

function computeBearingDeg(deltaSM: number, deltaUM: number): number {
  if (!Number.isFinite(deltaSM) || !Number.isFinite(deltaUM)) return 0;
  const deg = (Math.atan2(deltaUM, deltaSM) * 180) / Math.PI;
  return normZero(((deg % 360) + 360) % 360);
}

function sampleTargetGround(
  spec: RingSpec,
  pos: RingPos,
  ctx: RingContext | null,
  customFn?: (spec: RingSpec, pos: RingPos) => number,
): number {
  if (typeof customFn === 'function') {
    try {
      const h = customFn(spec, pos);
      return Number.isFinite(h) ? Math.max(0, h) : 0;
    } catch {
      return 0;
    }
  }
  if (!ctx) return 0;
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  const tiles = C / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const wrappedTs0 = floorMod(pos.ts0, tiles);
  const rawS = wrappedTs0 + pos.s / TILE_BASE_M;
  const sNorm = Number.isFinite(rawS) ? floorMod(rawS / tiles, 1) : 0;
  const halfW = Number.isFinite(spec.widthM) ? spec.widthM * 0.5 : 0;
  const uNorm = halfW > 0 && Number.isFinite(pos.u) ? Math.max(-1, Math.min(1, pos.u / halfW)) : 0;
  try {
    const coarse = sampleCoarse(ctx, sNorm, uNorm);
    return Number.isFinite(coarse.heightM) ? Math.max(0, coarse.heightM) : 0;
  } catch {
    return 0;
  }
}

/**
 * Resolves the player's current survey/center-screen aim ray into a valid ballistic chord target
 * along the ring, falling back cleanly to a forward-heading regional target when looking above the rim.
 */
export function resolveChordAimTarget(
  spec: RingSpec,
  ctx: RingContext | null,
  pos: RingPos,
  look: readonly [number, number],
  opts: Pick<
    AttachChordDriveOptions,
    'getGroundHeightM' | 'getSectorName' | 'maxTargetRangeM'
  > = {},
): ResolvedChordTarget {
  const safeOpts: Pick<
    AttachChordDriveOptions,
    'getGroundHeightM' | 'getSectorName' | 'maxTargetRangeM'
  > = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const C = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec.circumferenceM : 0;
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Number.isFinite(C) ||
    C <= 0 ||
    !isFinitePos(pos)
  ) {
    return {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      sector: '',
      groundH: 0,
      bearingDeg: 0,
      distanceM: 0,
    };
  }
  const yaw = look && Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = look && Number.isFinite(look[1]) ? look[1] : 0;
  const dir = pointerRayDir(yaw, pitch, DEFAULT_FOV_RAD, 0, 0, 1);
  const maxAutoRangeM =
    safeOpts.maxTargetRangeM !== undefined && Number.isFinite(safeOpts.maxTargetRangeM)
      ? Math.max(MIN_AIM_TARGET_DIST_M, safeOpts.maxTargetRangeM)
      : Math.min(0.45 * C, Math.max(2_000_000, maxChordSpeedMps(spec) * 180));

  const archHit = intersectArchCylinder(spec, pos, dir, 1e-3);
  let targetPos: RingPos;

  if (archHit) {
    const rawDs = safeChordDeltaS(pos, archHit.pos, C);
    const rawDu = clampU(spec, archHit.pos.u) - pos.u;
    const rawHoriz = Math.hypot(rawDs, rawDu);
    if (rawHoriz >= MIN_AIM_TARGET_DIST_M) {
      if (rawHoriz <= maxAutoRangeM) {
        targetPos = normalisePos(
          {
            ts0: archHit.pos.ts0,
            s: archHit.pos.s,
            u: clampU(spec, archHit.pos.u),
            h: 0,
          },
          C,
        );
      } else {
        const scale = maxAutoRangeM / rawHoriz;
        const scaledU = clampU(spec, pos.u + rawDu * scale);
        targetPos = { ts0: 0, s: 0, u: 0, h: 0 };
        offsetPosSInPlace(pos, rawDs * scale, scaledU, 0, C, targetPos);
      }
    } else {
      const rangeM = Math.min(DEFAULT_FALLBACK_RANGE_M, Math.max(50_000, C * 0.02), maxAutoRangeM);
      const ds = Math.cos(yaw) * rangeM;
      const du = clampU(spec, pos.u + Math.sin(yaw) * rangeM);
      targetPos = { ts0: 0, s: 0, u: 0, h: 0 };
      offsetPosSInPlace(pos, ds, du, 0, C, targetPos);
    }
  } else {
    const rangeM = Math.min(DEFAULT_FALLBACK_RANGE_M, Math.max(50_000, C * 0.02), maxAutoRangeM);
    const ds = Math.cos(yaw) * rangeM;
    const du = clampU(spec, pos.u + Math.sin(yaw) * rangeM);
    targetPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetPosSInPlace(pos, ds, du, 0, C, targetPos);
  }

  const groundH = sampleTargetGround(spec, targetPos, ctx, safeOpts.getGroundHeightM);
  targetPos.h = groundH;
  const deltaSM = safeChordDeltaS(pos, targetPos, C);
  const deltaUM = targetPos.u - pos.u;
  const distanceM = Math.hypot(deltaSM, deltaUM);
  let sector = '';
  try {
    sector =
      typeof safeOpts.getSectorName === 'function'
        ? safeOpts.getSectorName(spec, targetPos)
        : sectorOf(spec, targetPos).sector;
  } catch {
    sector = '';
  }

  return {
    pos: targetPos,
    sector,
    groundH,
    bearingDeg: computeBearingDeg(deltaSM, deltaUM),
    distanceM: Number.isFinite(distanceM) ? distanceM : 0,
  };
}

/** Projects a 32-point `ChordHopPlan` into normalized `[0, 1] x [0, 1]` SVG arc preview points. */
export function buildChordPreviewPoints(
  plan: Readonly<ChordHopPlan> | null | undefined,
): readonly ChordArcPreviewPoint[] {
  if (!plan?.valid || !Array.isArray(plan.samples) || plan.samples.length < 2) return [];
  const samples = plan.samples;
  const launchH = plan.launchPos && Number.isFinite(plan.launchPos.h) ? plan.launchPos.h : 0;
  const targetH = plan.targetPos && Number.isFinite(plan.targetPos.h) ? plan.targetPos.h : 0;
  const apexAltM = Number.isFinite(plan.apexAltM) ? plan.apexAltM : 0;
  const yMin = Math.min(0, launchH, targetH);
  const yMax = Math.max(yMin + 1, apexAltM, launchH, targetH);
  const invSpan = 1 / (yMax - yMin);
  const pts: ChordArcPreviewPoint[] = new Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const x = s && Number.isFinite(s.tNorm) ? Math.max(0, Math.min(1, s.tNorm)) : 0;
    const h = s?.pos && Number.isFinite(s.pos.h) ? s.pos.h : yMin;
    const y = Math.max(0, Math.min(1, (h - yMin) * invSpan));
    pts[i] = { x, y };
  }
  return pts;
}

function mapSimPhaseToHudPhase(
  simPhase: ChordDriveState['phase'],
  aboveAirSlab: boolean,
  hasArmedPlan: boolean,
): ChordDrivePhase {
  switch (simPhase) {
    case 'pulse-climb':
      return 'climb';
    case 'ballistic-coast':
      return 'coast';
    case 'reentry-flare':
      return 'reentry';
    case 'aborted':
      return 'abort';
    case 'idle':
    case 'handoff':
      if (!aboveAirSlab) return 'locked';
      return hasArmedPlan ? 'armed' : 'standby';
  }
}

/**
 * Attaches the lazy `?flags=chord-drive` controller to `app`, coordinating target resolution,
 * hotkey precedence (`KeyG`/`KeyH`), fixed-dt `stepChordDrive` simulation, sim/render pose sync,
 * and `CHORD_DRIVE_EVENT` HUD snapshots.
 */
export function attachChordDrive(
  app: Pick<App, 'spec' | 'sim' | 'render' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachChordDriveOptions = {},
): ChordDriveController {
  const safeOpts: AttachChordDriveOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let activeSpec: RingSpec | undefined =
    app?.spec && typeof app.spec === 'object' && !Array.isArray(app.spec) ? app.spec : undefined;
  if (!activeSpec) {
    return {
      get phase(): ChordDrivePhase {
        return 'locked';
      },
      sampleNow: () => null,
      lockTarget: () => null,
      clearTarget: () => {},
      engage: () => false,
      abort: () => false,
      stepFrame: () => null,
      stop: () => {},
    };
  }

  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const pollMs =
    typeof safeOpts.pollMs === 'number' && Number.isFinite(safeOpts.pollMs) && safeOpts.pollMs >= 0
      ? Math.min(60_000, Math.max(16, Math.floor(safeOpts.pollMs)))
      : CHORD_DRIVE_POLL_MS;
  const rawNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => performance.now();
  const nowMs = (): number => {
    try {
      return rawNowMs();
    } catch {
      return Number.NaN;
    }
  };

  let stopped = false;
  let cachedCtx: RingContext | null = null;
  let craftBridgeSeen = false;
  let latestCraftTier: CraftTier = 'none';
  let latestCraftVelS = 0;
  let latestCraftVelU = 0;
  let latestCraftVelH = 0;
  let latestCraftEffectiveG: number | undefined;
  let latestReducedMotion = false;
  let currentSimMode: 'walk' | 'fly' = 'walk';
  let preFlightMode: 'walk' | 'fly' | null = null;

  const scratchPlan: ChordHopPlan = createChordHopPlan();
  const scratchSamples: ChordArcSample[] = createChordArcSamples(CHORD_ARC_SAMPLES);
  let armedTarget: ResolvedChordTarget | null = null;
  let armedPreview: readonly ChordArcPreviewPoint[] = [];

  let chordState: ChordDriveState = createChordDriveState(
    { ts0: 0, s: 0, u: 0, h: 0 },
    activeSpec.circumferenceM,
    0,
  );
  let totalPlannedDurationS = 0;
  let totalFlightElapsedS = 0;
  let lastAbortNoticeMs = -Infinity;

  let hudPhase: ChordDrivePhase = 'locked';
  let lastDetail: ChordDriveHudDetail | null = null;
  let lastFlightTelemetrySentMs = -Infinity;
  let rafId = 0;
  let lastFrameMs = 0;
  let renderFxOwned = false;
  let publishingChordTelemetry = false;

  const getContext = (spec: RingSpec): RingContext | null => {
    if (safeOpts.getGroundHeightM) return null;
    if (!cachedCtx) {
      try {
        cachedCtx = ringContext(spec);
      } catch {
        cachedCtx = null;
      }
    }
    return cachedCtx;
  };

  const readPose = (): { pos: RingPos; look: readonly [number, number] } | null => {
    let live: ReturnType<App['readLiveView']> | null | undefined = null;
    let cur: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined = null;
    try {
      live = app.readLiveView?.();
    } catch {
      live = null;
    }
    try {
      cur = app.readCurrentView?.() ?? null;
    } catch {
      cur = null;
    }
    const pos = live?.pos ?? cur?.pos ?? null;
    if (!isFinitePos(pos)) return null;
    const rawLook = live?.look ?? cur?.look;
    const look: readonly [number, number] =
      rawLook && Number.isFinite(rawLook[0]) && Number.isFinite(rawLook[1])
        ? rawLook
        : ([
            rawLook && Number.isFinite(rawLook[0]) ? rawLook[0] : 0,
            rawLook && Number.isFinite(rawLook[1]) ? rawLook[1] : 0,
          ] as const);
    return { pos, look };
  };

  const readCurrentMode = (): 'walk' | 'fly' => {
    try {
      const m = app.readCurrentView?.()?.mode;
      return m === 'fly' || m === 'walk' ? m : currentSimMode;
    } catch {
      return currentSimMode;
    }
  };

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const isInActiveFlight = (): boolean =>
    chordState.phase === 'pulse-climb' ||
    chordState.phase === 'ballistic-coast' ||
    chordState.phase === 'reentry-flare';

  const isCraftEligible = (mode: 'walk' | 'fly'): boolean => {
    // Behind `?flags=craft,chord-drive`, require Personal Ship tier (or debug fly mode) so KeyG
    // stays free for Suit / Flycycle / Ship cycling until the player is flying high above air.
    if (craftBridgeSeen && mode === 'walk') {
      return latestCraftTier === 'ship';
    }
    return true;
  };

  const dispatchHud = (detail: ChordDriveHudDetail): void => {
    hudPhase = detail.phase;
    lastDetail = detail;
    if (!doc || typeof CustomEvent !== 'function') return;
    safeCall(() => doc.dispatchEvent(new CustomEvent(CHORD_DRIVE_EVENT, { detail })));
  };

  const syncRenderCraftFx = (inFlight: boolean): void => {
    const hasRegisteredCraftBridge = Boolean(craftUiApi(app as App).setCraftTier);
    if (inFlight) {
      renderFxOwned = true;
      const speedMps = Math.hypot(chordState.velS, chordState.velU, chordState.velH);
      const telemetry = {
        tier: 'ship' as const,
        mounted: true,
        speedMps,
        velS: chordState.velS,
        velU: chordState.velU,
        velH: chordState.velH,
        altAglM: chordState.altAglM,
        energy: 1,
        boostActive: chordState.phase === 'pulse-climb' || chordState.phase === 'reentry-flare',
        overWater: false,
        grounded: false,
        airDensity: chordState.airDensity,
        effectiveG: chordState.effectiveG,
        rollRad: 0,
        reducedMotion: latestReducedMotion,
      };
      publishingChordTelemetry = true;
      try {
        publishCraftTelemetry(app as App, telemetry);
      } finally {
        publishingChordTelemetry = false;
      }
      if (!hasRegisteredCraftBridge) {
        app.render?.send({
          v: PROTOCOL_VERSION,
          type: 'setCraftState',
          ...telemetry,
        });
      }
    } else if (renderFxOwned) {
      renderFxOwned = false;
      if (!craftBridgeSeen || latestCraftTier !== 'ship') {
        clearCraftTelemetry(app as App);
        app.render?.send({
          v: PROTOCOL_VERSION,
          type: 'setCraftState',
          tier: 'none',
          mounted: false,
          speedMps: 0,
          velS: 0,
          velU: 0,
          velH: 0,
          altAglM: 0,
          energy: 1,
          boostActive: false,
          overWater: false,
          grounded: true,
          airDensity: 1,
          effectiveG: activeSpec?.gravityG ?? 1,
          rollRad: 0,
          reducedMotion: latestReducedMotion,
        });
      }
    }
  };

  const sampleNow = (): ChordDriveHudDetail | null => {
    if (stopped || !activeSpec) return null;
    const spec = activeSpec;
    const airSlabTopM = craftAirThicknessM(spec);
    const inFlight = isInActiveFlight();

    if (inFlight && armedTarget) {
      const remainingDs = safeChordDeltaS(chordState.pos, armedTarget.pos, spec.circumferenceM);
      const remainingDu = armedTarget.pos.u - chordState.pos.u;
      const progress =
        totalPlannedDurationS > 0
          ? Math.max(0, Math.min(1, totalFlightElapsedS / totalPlannedDurationS))
          : 0;
      const detail: ChordDriveHudDetail = {
        active: true,
        visible: true,
        phase: mapSimPhaseToHudPhase(chordState.phase, true, true),
        aboveAirSlab: chordState.pos.h >= airSlabTopM,
        altitudeM: chordState.pos.h,
        airSlabTopM,
        targetSector: armedTarget.sector,
        bearingDeg: computeBearingDeg(remainingDs, remainingDu),
        distanceM: Math.hypot(remainingDs, remainingDu),
        apexAltM: scratchPlan.apexAltM,
        etaS: chordState.etaS,
        effectiveG: chordState.effectiveG,
        peakMach: scratchPlan.peakMachApprox,
        progress,
        previewPoints: armedPreview,
      };
      dispatchHud(detail);
      return detail;
    }

    const pose = readPose();
    const curMode = readCurrentMode();
    const shipOffsetM =
      craftBridgeSeen && latestCraftTier === 'ship' && curMode === 'walk'
        ? DEFAULT_CRAFT_TUNING.ship.eyeOffsetM
        : 0;
    const altitudeM = pose ? Math.max(0, pose.pos.h - shipOffsetM) : 0;
    const eligible = isCraftEligible(curMode);
    const aboveAirSlab = eligible && altitudeM >= airSlabTopM;

    if (!aboveAirSlab && armedTarget) {
      armedTarget = null;
      armedPreview = [];
    }

    const tNotice = nowMs();
    const abortElapsed = tNotice - lastAbortNoticeMs;
    const showAbortNotice =
      Number.isFinite(tNotice) &&
      Number.isFinite(lastAbortNoticeMs) &&
      abortElapsed >= 0 &&
      abortElapsed < 2_500;
    const phase: ChordDrivePhase = showAbortNotice
      ? 'abort'
      : aboveAirSlab
        ? armedTarget && scratchPlan.valid
          ? 'armed'
          : 'standby'
        : 'locked';

    const detail: ChordDriveHudDetail =
      phase === 'armed' && armedTarget && scratchPlan.valid
        ? {
            active: true,
            visible: true,
            phase: 'armed',
            aboveAirSlab: true,
            altitudeM,
            airSlabTopM,
            targetSector: armedTarget.sector,
            bearingDeg: armedTarget.bearingDeg,
            distanceM: Math.hypot(scratchPlan.deltaS_m, scratchPlan.deltaU_m),
            apexAltM: scratchPlan.apexAltM,
            etaS: scratchPlan.flightTimeS,
            effectiveG: scratchPlan.minEffectiveG,
            peakMach: scratchPlan.peakMachApprox,
            previewPoints: armedPreview,
          }
        : {
            active: true,
            visible: true,
            phase,
            aboveAirSlab,
            altitudeM,
            airSlabTopM,
            effectiveG: latestCraftEffectiveG ?? spec.gravityG,
          };

    dispatchHud(detail);
    return detail;
  };

  const lockTarget = (): ChordHopPlan | null => {
    if (stopped || !activeSpec || isInActiveFlight()) return null;
    const spec = activeSpec;
    const pose = readPose();
    if (!pose) return null;
    const airSlabTopM = craftAirThicknessM(spec);
    const curMode = app.readCurrentView?.()?.mode ?? currentSimMode;
    const shipOffsetM =
      craftBridgeSeen && latestCraftTier === 'ship' && curMode === 'walk'
        ? DEFAULT_CRAFT_TUNING.ship.eyeOffsetM
        : 0;
    const altitudeM = Math.max(0, pose.pos.h - shipOffsetM);
    const eligible = isCraftEligible(curMode);
    if (!eligible || altitudeM < airSlabTopM) {
      sampleNow();
      return null;
    }

    const startPos: RingPos = {
      ts0: pose.pos.ts0,
      s: pose.pos.s,
      u: pose.pos.u,
      h: altitudeM,
    };
    const resolved = resolveChordAimTarget(spec, getContext(spec), startPos, pose.look, safeOpts);
    const plan = planChordHop(spec, startPos, resolved.pos, {
      out: scratchPlan,
      samplesOut: scratchSamples,
    });
    if (!plan.valid) {
      armedTarget = null;
      armedPreview = [];
      safeCall(() =>
        obs.event('chord-drive.target.rejected', { reason: plan.rejectReason ?? 'invalid' }),
      );
      sampleNow();
      return null;
    }

    armedTarget = resolved;
    armedPreview = buildChordPreviewPoints(plan);
    lastAbortNoticeMs = -Infinity;
    safeCall(() =>
      obs.event('chord-drive.target.lock', {
        flightTimeS: plan.flightTimeS,
        minEffectiveG: plan.minEffectiveG,
        apexAltM: plan.apexAltM,
      }),
    );
    sampleNow();
    return plan;
  };

  const clearTarget = (): void => {
    if (stopped || isInActiveFlight()) return;
    if (!armedTarget) return;
    armedTarget = null;
    armedPreview = [];
    safeCall(() => obs.event('chord-drive.target.clear', {}));
    sampleNow();
  };

  const finishFlight = (kind: 'handoff' | 'abort'): void => {
    if (!activeSpec) return;
    const pose = readPose();
    const look: [number, number] = pose ? [pose.look[0], pose.look[1]] : [0, 0];
    const shipEyeOffset =
      craftBridgeSeen && latestCraftTier === 'ship' ? DEFAULT_CRAFT_TUNING.ship.eyeOffsetM : 0;
    const restorePos: RingPos = {
      ts0: chordState.pos.ts0,
      s: chordState.pos.s,
      u: chordState.pos.u,
      h: chordState.pos.h + shipEyeOffset,
    };

    app.sim?.send({ v: PROTOCOL_VERSION, type: 'teleport', pos: restorePos, look });
    const restoreShip = craftBridgeSeen && latestCraftTier === 'ship';
    const restoreMode = restoreShip ? 'walk' : preFlightMode;
    preFlightMode = null;
    if (restoreMode !== null) {
      currentSimMode = restoreMode;
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: restoreMode });
    }
    if (restoreShip) {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'ship' });
    }
    syncRenderCraftFx(false);

    if (kind === 'abort') {
      const tAbort = nowMs();
      lastAbortNoticeMs = Number.isFinite(tAbort) ? tAbort : 0;
    } else {
      lastAbortNoticeMs = -Infinity;
    }
    armedTarget = null;
    armedPreview = [];
    totalFlightElapsedS = 0;
    totalPlannedDurationS = 0;
    stopFlightLoop();
    safeCall(() => obs.event(`chord-drive.flight.${kind}`, {}));
    sampleNow();
  };

  const stepFrame = (dtS: number): ChordDriveHudDetail | null => {
    if (stopped || !activeSpec || !isInActiveFlight()) return null;
    if (!Number.isFinite(dtS) || dtS <= 0) return sampleNow();

    const spec = activeSpec;
    const prevPhase = chordState.phase;
    const clampedDt = Math.min(0.1, dtS);
    let rem = clampedDt;
    while (rem > 1e-6 && isInActiveFlight()) {
      const sub = Math.min(CHORD_DRIVE_STEP_S, rem);
      stepChordDrive(spec, chordState, IDLE_CONTROLS, sub, chordState);
      totalFlightElapsedS += sub;
      rem -= sub;
    }

    const pose = readPose();
    const look: [number, number] = pose ? [pose.look[0], pose.look[1]] : [0, 0];
    const shipEyeOffset =
      craftBridgeSeen && latestCraftTier === 'ship' ? DEFAULT_CRAFT_TUNING.ship.eyeOffsetM : 0;

    if (chordState.phase === 'handoff') {
      finishFlight('handoff');
      return lastDetail;
    }

    if (chordState.phase === 'aborted') {
      finishFlight('abort');
      return lastDetail;
    }

    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: {
        ts0: chordState.pos.ts0,
        s: chordState.pos.s,
        u: chordState.pos.u,
        h: chordState.pos.h + shipEyeOffset,
      },
      look,
    });
    syncRenderCraftFx(true);

    const tNow = nowMs();
    const telemetryElapsed = tNow - lastFlightTelemetrySentMs;
    if (
      chordState.phase !== prevPhase ||
      !Number.isFinite(tNow) ||
      telemetryElapsed < 0 ||
      telemetryElapsed >= 50
    ) {
      if (Number.isFinite(tNow)) lastFlightTelemetrySentMs = tNow;
      return sampleNow();
    }
    return lastDetail;
  };

  const computeStepDt = (): number => {
    const t = nowMs();
    if (!Number.isFinite(t)) return CHORD_DRIVE_STEP_S;
    const dtS =
      Number.isFinite(lastFrameMs) && lastFrameMs > 0 && t > lastFrameMs
        ? Math.max(0.001, (t - lastFrameMs) * 0.001)
        : CHORD_DRIVE_STEP_S;
    lastFrameMs = t;
    return dtS;
  };

  const scheduleNextFrame = (): void => {
    if (stopped || !isInActiveFlight() || isDocHidden() || rafId) return;
    if (win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => {
        rafId = 0;
        if (stopped || !isInActiveFlight() || isDocHidden()) return;
        stepFrame(computeStepDt());
        if (isInActiveFlight() && !isDocHidden()) scheduleNextFrame();
      });
    }
  };

  const stopFlightLoop = (): void => {
    if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = 0;
    lastFrameMs = 0;
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      stopFlightLoop();
    } else if (isInActiveFlight()) {
      const tResume = nowMs();
      lastFrameMs = Number.isFinite(tResume) ? tResume : 0;
      scheduleNextFrame();
    } else {
      sampleNow();
    }
  };

  const engage = (): boolean => {
    if (stopped || !activeSpec || isInActiveFlight() || !armedTarget || !scratchPlan.valid) {
      return false;
    }
    const spec = activeSpec;
    const pose = readPose();
    if (!pose) return false;
    const curMode = app.readCurrentView?.()?.mode ?? currentSimMode;
    const shipEyeOffset =
      craftBridgeSeen && latestCraftTier === 'ship' && curMode === 'walk'
        ? DEFAULT_CRAFT_TUNING.ship.eyeOffsetM
        : 0;
    const startH = Math.max(pose.pos.h - shipEyeOffset, craftAirThicknessM(spec));

    chordState = createChordDriveState(
      { ts0: pose.pos.ts0, s: pose.pos.s, u: pose.pos.u, h: startH },
      spec.circumferenceM,
      armedTarget.groundH,
    );
    chordState.velS = Number.isFinite(latestCraftVelS) ? latestCraftVelS : 0;
    chordState.velU = Number.isFinite(latestCraftVelU) ? latestCraftVelU : 0;
    chordState.velH = Number.isFinite(latestCraftVelH) ? latestCraftVelH : 0;
    engageChordDrive(spec, chordState, scratchPlan, armedTarget.groundH);
    if (!isInActiveFlight()) return false;

    totalFlightElapsedS = 0;
    totalPlannedDurationS =
      chordState.pulseDurationS + chordState.coastStopS + chordState.flareDurationS;
    lastFlightTelemetrySentMs = -Infinity;
    lastAbortNoticeMs = -Infinity;

    // Pause sim craft/walk controller cleanly while chord-drive advances exact rotating-frame poses.
    preFlightMode = curMode === 'fly' ? 'fly' : 'walk';
    currentSimMode = 'fly';
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    syncRenderCraftFx(true);
    sampleNow();
    const tStart = nowMs();
    lastFrameMs = Number.isFinite(tStart) ? tStart : 0;
    scheduleNextFrame();
    return true;
  };

  const abort = (): boolean => {
    if (stopped || !isInActiveFlight()) return false;
    abortChordDrive(chordState, chordState);
    finishFlight('abort');
    return true;
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped || !doc) return;
    const ke = ev as KeyboardEvent;
    if (ke.code !== CHORD_DRIVE_TARGET_KEY && ke.code !== CHORD_DRIVE_LAUNCH_KEY) return;
    if (shouldIgnoreChordHotkey(ke, doc)) return;

    if (ke.code === CHORD_DRIVE_TARGET_KEY) {
      if (isInActiveFlight()) {
        // Consume KeyG mid-flight so the UI overlay cannot dismount the Ship during chord flight.
        ke.preventDefault();
        return;
      }
      const spec = activeSpec;
      const pose = readPose();
      if (!spec || !pose) return;
      const curMode = app.readCurrentView?.()?.mode ?? currentSimMode;
      const eligible = isCraftEligible(curMode);
      const shipOffsetM =
        craftBridgeSeen && latestCraftTier === 'ship' && curMode === 'walk'
          ? DEFAULT_CRAFT_TUNING.ship.eyeOffsetM
          : 0;
      const altitudeM = Math.max(0, pose.pos.h - shipOffsetM);
      if (!eligible || altitudeM < craftAirThicknessM(spec)) {
        // Yield KeyG below air slab so Personal Craft HUD cycling still equips the Ship!
        return;
      }
      ke.preventDefault();
      if (armedTarget) clearTarget();
      else lockTarget();
      return;
    }

    if (ke.code === CHORD_DRIVE_LAUNCH_KEY) {
      if (isInActiveFlight()) {
        ke.preventDefault();
        abort();
      } else if (armedTarget && scratchPlan.valid) {
        ke.preventDefault();
        engage();
      }
    }
  };

  const onReady = (): void => {
    if (stopped) return;
    if (lastDetail) {
      dispatchHud(lastDetail);
    } else {
      sampleNow();
    }
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<ChordDriveActionDetail>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const action = Object.hasOwn(detail, 'action') ? detail.action : undefined;
    if (action === 'target') {
      if (armedTarget) clearTarget();
      else lockTarget();
    } else if (action === 'engage') {
      engage();
    } else if (action === 'abort') {
      abort();
    }
  };

  const offCraftTelemetry = subscribeCraftTelemetry(app as App, (t) => {
    if (publishingChordTelemetry) return;
    craftBridgeSeen = true;
    latestCraftTier = t.tier;
    latestCraftVelS = Number.isFinite(t.velS) ? t.velS : 0;
    latestCraftVelU = Number.isFinite(t.velU) ? t.velU : 0;
    latestCraftVelH = Number.isFinite(t.velH) ? t.velH : 0;
    latestCraftEffectiveG = Number.isFinite(t.effectiveG) ? t.effectiveG : undefined;
    latestReducedMotion = t.reducedMotion;
  });

  const offView = app.sim?.on('view', (m) => {
    if (!stopped && !isInActiveFlight()) {
      currentSimMode = m.mode;
    }
  });

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next) return;
    const wasInFlight = isInActiveFlight();
    if (wasInFlight) {
      abortChordDrive(chordState, chordState);
      stopFlightLoop();
    }
    preFlightMode = null;
    currentSimMode = next.mode === 'fly' ? 'fly' : 'walk';
    latestCraftTier = 'none';
    latestCraftVelS = 0;
    latestCraftVelU = 0;
    latestCraftVelH = 0;
    latestCraftEffectiveG = undefined;
    if (wasInFlight) {
      syncRenderCraftFx(false);
    }
    activeSpec = next.spec;
    cachedCtx = null;
    armedTarget = null;
    armedPreview = [];
    totalFlightElapsedS = 0;
    totalPlannedDurationS = 0;
    lastAbortNoticeMs = -Infinity;
    if (!activeSpec) {
      dispatchHud({
        active: false,
        visible: false,
        phase: 'locked',
        aboveAirSlab: false,
        altitudeM: 0,
        airSlabTopM: 30_000,
      });
      return;
    }
    const safeSpawn = isFinitePos(next.spawn) ? next.spawn : { ts0: 0, s: 0, u: 0, h: 0 };
    chordState = createChordDriveState(safeSpawn, activeSpec.circumferenceM, 0);
    sampleNow();
  });

  safeCall(() => doc?.addEventListener('keydown', onKeyDown, true));
  safeCall(() => doc?.addEventListener(CHORD_DRIVE_READY_EVENT, onReady));
  safeCall(() => doc?.addEventListener(CHORD_DRIVE_ACTION_EVENT, onAction));
  safeCall(() => doc?.addEventListener('visibilitychange', onVisibilityChange));

  sampleNow();
  const pollTimer = setInterval(() => {
    if (stopped || isDocHidden()) return;
    if (isInActiveFlight()) {
      // Fallback step tick if RAF is throttled or running inside a headless JS timer environment.
      if (!rafId) {
        stepFrame(computeStepDt());
      }
      return;
    }
    sampleNow();
  }, pollMs);

  return {
    get phase() {
      return hudPhase;
    },
    sampleNow,
    lockTarget,
    clearTarget,
    engage,
    abort,
    stepFrame,
    stop() {
      if (stopped) return;
      const wasInFlight = isInActiveFlight();
      stopped = true;
      clearInterval(pollTimer);
      safeCall(stopFlightLoop);
      safeCall(offRingChange);
      safeCall(offView);
      safeCall(offCraftTelemetry);
      safeCall(() => doc?.removeEventListener('keydown', onKeyDown, true));
      safeCall(() => doc?.removeEventListener(CHORD_DRIVE_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(CHORD_DRIVE_ACTION_EVENT, onAction));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange));
      if (wasInFlight) {
        abortChordDrive(chordState, chordState);
        const restoreShip = craftBridgeSeen && latestCraftTier === 'ship';
        const restoreMode = restoreShip ? 'walk' : preFlightMode;
        preFlightMode = null;
        if (restoreMode !== null) {
          currentSimMode = restoreMode;
          safeCall(() =>
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: restoreMode }),
          );
        }
        if (restoreShip) {
          safeCall(() =>
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'ship' }),
          );
        }
      } else {
        preFlightMode = null;
      }
      safeCall(() => syncRenderCraftFx(false));
      armedTarget = null;
      armedPreview = [];
      cachedCtx = null;
      lastDetail = null;
      if (doc && typeof CustomEvent === 'function') {
        safeCall(() =>
          doc.dispatchEvent(
            new CustomEvent<ChordDriveHudDetail>(CHORD_DRIVE_EVENT, {
              detail: {
                active: false,
                visible: false,
                phase: 'locked',
                aboveAirSlab: false,
                altitudeM: 0,
                airSlabTopM: activeSpec ? craftAirThicknessM(activeSpec) : 30_000,
              },
            }),
          ),
        );
      }
    },
  };
}
