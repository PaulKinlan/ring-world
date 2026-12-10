// M3 Interactive Wildlife Calls, O'Neill Option B Land-Only Grounding, and Live
// `?flags=ecology` Seasonal Migration Bridge for `?flags=fauna` (`apps/web/src/fauna/**`).
// Strictly lazy-loaded behind `?flags=fauna` — zero default-bundle cost, zero floating HUD
// elements, and zero per-tick heap allocations on steady-state 20 Hz stepping.
import {
  deltaPosS,
  floorMod,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { FaunaStateSnapshot } from '@arcward/sim';
import type { FaunaBodyPlan } from '@arcward/worldgen';

/** Supported non-combat wildlife call actions. */
export const FAUNA_CALL_KINDS = ['beckon', 'soothe', 'scatter'] as const;
export type FaunaCallKind = (typeof FAUNA_CALL_KINDS)[number];

/** CustomEvent name dispatched on `window` whenever a non-combat wildlife call fires. */
export const FAUNA_CALL_EVENT = 'arcward:fauna-call';

/** CustomEvent name listened on `window` / `document` so tools or panels can trigger calls. */
export const FAUNA_CALL_REQUEST_EVENT = 'arcward:fauna-call-request';

/** Matching event name emitted by `?flags=ecology` (`apps/web/src/ecology/boot.ts`). */
export const ECOLOGY_MIGRATION_EVENT = 'arcward:ecology';

/** Default spatial radius (metres) for non-combat wildlife calls. */
export const FAUNA_CALL_DEFAULT_RADIUS_M = 110;

/** Maximum allowed call radius (metres). */
export const FAUNA_CALL_MAX_RADIUS_M = 800;

/** Minimum wall-clock interval (ms) between consecutive wildlife calls unless `force` is set. */
export const FAUNA_CALL_COOLDOWN_MS = 1_200;

/** Duration (seconds) a non-combat call feedback banner remains active. */
export const FAUNA_CALL_FEEDBACK_WINDOW_S = 10;

/** Default angular safety margin (fraction of one Option B band pair) along glass seams. */
export const OPTION_B_GLASS_MARGIN_FRAC = 0.015;

export type FaunaMigrationDirection = 'spinward' | 'antispinward' | 'rimward' | 'hubward' | 'local';

export interface FaunaCallRequestDetail {
  readonly kind: FaunaCallKind;
  readonly radiusM?: number;
  readonly force?: boolean;
}

export interface FaunaCallResult {
  readonly kind: FaunaCallKind;
  readonly affectedCount: number;
  readonly effectiveRadiusM: number;
  readonly nearestDistM: number | null;
  readonly direction: string;
  readonly onOptionBGlass: boolean;
  readonly cooledDown: boolean;
  readonly message: string;
  readonly tsMs: number;
}

export interface FaunaCallResponseSummary {
  readonly kind: FaunaCallKind;
  readonly remainingS: number;
  readonly affectedCount: number;
  readonly message: string;
}

export interface FaunaSeasonalMigrationState {
  readonly active: boolean;
  readonly ringKey: RingKey | null;
  readonly seasonKind: string;
  readonly seasonPhaseDeg: number;
  readonly tempDeltaC: number;
  readonly wetnessScale: number;
  readonly growthScale: number;
  readonly totalProducer: number;
  readonly totalConsumer: number;
  readonly damage: number;
  readonly ecologyHealth: number;
  readonly migrationIntensity: number;
  readonly corridorDirection: FaunaMigrationDirection;
  readonly corridorLabel: string;
}

export interface MutableSeasonalMigrationState {
  active: boolean;
  ringKey: RingKey | null;
  seasonKind: string;
  seasonPhaseDeg: number;
  tempDeltaC: number;
  wetnessScale: number;
  growthScale: number;
  totalProducer: number;
  totalConsumer: number;
  damage: number;
  ecologyHealth: number;
  migrationIntensity: number;
  corridorDirection: FaunaMigrationDirection;
  corridorLabel: string;
}

export interface SpatialCallEvaluation {
  readonly affectedCount: number;
  readonly nearestDistM: number | null;
  readonly nearestDs: number;
  readonly nearestDu: number;
  readonly direction: string;
  readonly pan: number;
  readonly dominantAudioKind: 'bird' | 'glider' | 'herd';
}

const CALL_KIND_SET = new Set<string>(FAUNA_CALL_KINDS);
const MAX_FAUNA_RING_KEY_LEN = 256;
const MAX_SEASON_KIND_LEN = 64;
const tmpEvalPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Validates an untrusted wildlife call kind string. */
export function normalizeFaunaCallKind(raw: unknown): FaunaCallKind | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return CALL_KIND_SET.has(trimmed) ? (trimmed as FaunaCallKind) : null;
}

/**
 * Returns the number of alternating `(land, glass-window)` strip pairs on an O'Neill Option B
 * windowed cylinder, normalizing both even (`6` -> `3L+3W`) and odd (`3` -> `3L+3W`) band counts.
 * Returns `0` for open rings and Option A cylinders.
 */
export function optionBFaunaWindowPairCount(spec: RingSpec | null | undefined): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 0;
  const isOneillCaps = spec.ends === 'caps';
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const isBandedGen = gen === 'oneill-banded-v1';
  if (!isOneillCaps && !isBandedGen) return 0;
  const rawBands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? Math.floor(spec.bands) : 0;
  const effectiveBands = rawBands >= 2 ? rawBands : isBandedGen ? 6 : 0;
  if (effectiveBands < 2) return 0;
  const pairs = effectiveBands % 2 === 0 ? Math.floor(effectiveBands / 2) : effectiveBands;
  return Math.max(1, Math.min(8, pairs));
}

/** Converts a wrapped `RingPos` into normalized circumferential phase `sNorm ∈ [0, 1)`. */
export function normalizeRingPosSNorm(spec: RingSpec, pos: RingPos): number {
  if (!spec || typeof spec !== 'object' || !pos || typeof pos !== 'object') return 0;
  const circ = spec.circumferenceM;
  if (!Number.isFinite(circ) || !(circ > 0)) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const rawS = pos.ts0 * TILE_BASE_M + pos.s;
  let sAbs = 0;
  if (Number.isFinite(rawS)) {
    sAbs = floorMod(rawS, circ);
  } else {
    const tilesAround = circ / TILE_BASE_M;
    if (Number.isFinite(tilesAround) && tilesAround > 0) {
      const wrappedTs0 = floorMod(pos.ts0, tilesAround);
      const wrappedS = floorMod(pos.s, circ);
      sAbs = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circ);
    }
  }
  const sNorm = sAbs / circ;
  if (!Number.isFinite(sNorm) || sNorm <= 0) return 0;
  return sNorm >= 1 ? 0 : sNorm;
}

/**
 * Returns `true` when normalized angle `sNorm ∈ [0, 1)` falls inside an O'Neill Option B
 * glass window bay (including an optional safety margin along the land/glass seam).
 */
export function isOneillOptionBFaunaWindow(
  spec: RingSpec | null | undefined,
  sNorm: number,
  marginFrac = OPTION_B_GLASS_MARGIN_FRAC,
): boolean {
  const pairs = optionBFaunaWindowPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const m = Math.max(0, Math.min(0.24, Number.isFinite(marginFrac) ? marginFrac : 0));
  const phase = floorMod(sNorm * pairs, 1);
  return phase >= 0.5 - m || phase < m;
}

/** Returns `true` when `pos` sits over an O'Neill Option B glass window strip. */
export function isPosOnOptionBGlass(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  marginFrac = OPTION_B_GLASS_MARGIN_FRAC,
): boolean {
  if (!spec || !pos) return false;
  if (optionBFaunaWindowPairCount(spec) <= 0) return false;
  return isOneillOptionBFaunaWindow(spec, normalizeRingPosSNorm(spec, pos), marginFrac);
}

/**
 * Clamps a normalized circumferential coordinate `sNorm` off any O'Neill Option B glass window
 * strip onto the nearest safe habitable Land Strip interior edge. Non-Option-B rings return
 * `sNorm` unchanged.
 */
export function clampSNormToOptionBLand(
  spec: RingSpec | null | undefined,
  sNorm: number,
  marginFrac = 0.02,
): number {
  const pairs = optionBFaunaWindowPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return floorMod(Number.isFinite(sNorm) ? sNorm : 0, 1);
  const wrapped = floorMod(sNorm, 1);
  const m = Math.max(0.002, Math.min(0.22, Number.isFinite(marginFrac) ? marginFrac : 0.02));
  const scaled = wrapped * pairs;
  const stripIdx = Math.floor(scaled);
  const phase = scaled - stripIdx;
  if (phase >= m && phase < 0.5 - m) {
    return wrapped;
  }
  let targetStrip = stripIdx;
  let targetPhase: number;
  if (phase < m) {
    targetPhase = m + 0.002;
  } else if (phase >= 0.75) {
    targetStrip = (stripIdx + 1) % pairs;
    targetPhase = m + 0.002;
  } else {
    targetPhase = 0.5 - m - 0.002;
  }
  return floorMod((targetStrip + targetPhase) / pairs, 1);
}

/**
 * Converts a normalized coordinate `sNorm ∈ [0, 1)` into `(ts0, s)` tile coordinates using
 * `TILE_BASE_M`, writing into the provided single-element buffers for zero-alloc packing.
 */
export function sNormToTileCoords(
  spec: RingSpec,
  sNorm: number,
  outTs0: Float64Array,
  outS: Float32Array,
  idx: number,
): void {
  if (!spec || typeof spec !== 'object' || !outTs0 || !outS) return;
  if (!Number.isInteger(idx) || idx < 0 || idx >= outTs0.length || idx >= outS.length) return;
  const circ = spec.circumferenceM;
  if (!Number.isFinite(circ) || !(circ > 0) || !Number.isFinite(sNorm)) return;
  const sAbs = floorMod(sNorm, 1) * circ;
  const ts0 = Math.floor(sAbs / TILE_BASE_M);
  const localS = sAbs - ts0 * TILE_BASE_M;
  outTs0[idx] = ts0;
  outS[idx] = localS;
}

/** Returns `true` when `bodyPlan` is a terrestrial/aquatic creature that must stay off glass bays. */
export function isLandBoundBodyPlan(bodyPlan: FaunaBodyPlan): boolean {
  return bodyPlan !== 'glider';
}

/** Creates a reusable mutable seasonal migration scratch struct (zero steady-state allocs). */
export function createMutableSeasonalMigrationState(): MutableSeasonalMigrationState {
  return {
    active: false,
    ringKey: null,
    seasonKind: 'none',
    seasonPhaseDeg: 0,
    tempDeltaC: 0,
    wetnessScale: 1,
    growthScale: 1,
    totalProducer: 0,
    totalConsumer: 0,
    damage: 0,
    ecologyHealth: 0.72,
    migrationIntensity: 0,
    corridorDirection: 'local',
    corridorLabel: '',
  };
}

/** Resets a mutable seasonal migration struct cleanly on ring swap or teardown. */
export function resetSeasonalMigrationState(out: MutableSeasonalMigrationState): void {
  out.active = false;
  out.ringKey = null;
  out.seasonKind = 'none';
  out.seasonPhaseDeg = 0;
  out.tempDeltaC = 0;
  out.wetnessScale = 1;
  out.growthScale = 1;
  out.totalProducer = 0;
  out.totalConsumer = 0;
  out.damage = 0;
  out.ecologyHealth = 0.72;
  out.migrationIntensity = 0;
  out.corridorDirection = 'local';
  out.corridorLabel = '';
}

function seasonPhaseWord(seasonKind: string, phaseDeg: number): string {
  if (seasonKind === 'none') return 'Aseasonal';
  const deg = floorMod(phaseDeg, 360);
  if (deg < 45 || deg >= 315) return 'Winter';
  if (deg < 135) return 'Spring';
  if (deg < 225) return 'Summer';
  return 'Autumn';
}

/**
 * Ingests a live `arcward:ecology` event payload in place with zero heap allocations.
 * Returns `true` when accepted for the active `expectedRingKey`.
 */
export function ingestEcologySnapshotInto(
  out: MutableSeasonalMigrationState,
  detail: unknown,
  expectedRingKey: RingKey | null,
): boolean {
  if (!out || typeof out !== 'object') return false;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return false;
  const src = detail as Record<string, unknown>;
  const rawRk = ownField(src, 'ringKey');
  const rk =
    typeof rawRk === 'string' && rawRk.length > 0 && rawRk.length <= MAX_FAUNA_RING_KEY_LEN
      ? rawRk
      : null;
  if (!rk) return false;
  if (expectedRingKey !== null && rk !== expectedRingKey) return false;

  const rawSeasonKind = ownField(src, 'seasonKind');
  const cleanSeasonKind =
    typeof rawSeasonKind === 'string'
      ? stripControlChars(rawSeasonKind).trim().slice(0, MAX_SEASON_KIND_LEN)
      : '';
  const seasonKind = cleanSeasonKind.length > 0 ? cleanSeasonKind : 'none';
  const seasonPhaseDeg = floorMod(finiteOr(ownField(src, 'seasonPhaseDeg'), 0), 360);
  const tempDeltaC = Math.max(-40, Math.min(40, finiteOr(ownField(src, 'tempDeltaC'), 0)));
  const wetnessScale = Math.max(0, Math.min(3, finiteOr(ownField(src, 'wetnessScale'), 1)));
  const growthScale = Math.max(0, Math.min(3, finiteOr(ownField(src, 'growthScale'), 1)));
  const totalProducer = Math.max(0, finiteOr(ownField(src, 'totalProducer'), 0));
  const totalConsumer = Math.max(0, finiteOr(ownField(src, 'totalConsumer'), 0));
  const damage = clamp01(finiteOr(ownField(src, 'damage'), 0));

  const ecologyHealth = clamp01(0.35 + Math.min(1.4, totalProducer) * 0.45 - damage * 0.45);
  const phaseRad = (seasonPhaseDeg * Math.PI) / 180;
  const sinPhase = Math.sin(phaseRad);
  const transitionPeak = Math.abs(sinPhase);

  const climatePush = clamp01(
    (Math.abs(tempDeltaC) / 14) * 0.45 + Math.abs(wetnessScale - 1) * 0.5 + transitionPeak * 0.55,
  );
  const migrationIntensity =
    seasonKind === 'none'
      ? clamp01(Math.abs(growthScale - 1) * 0.4)
      : clamp01(climatePush * (0.45 + 0.55 * ecologyHealth));

  let corridorDirection: FaunaMigrationDirection;
  if (migrationIntensity < 0.15) {
    corridorDirection = 'local';
  } else if (Math.abs(tempDeltaC) >= 5 && transitionPeak < 0.45) {
    corridorDirection = tempDeltaC >= 0 ? 'rimward' : 'hubward';
  } else {
    corridorDirection = sinPhase >= 0 ? 'spinward' : 'antispinward';
  }

  const seasonWord = seasonPhaseWord(seasonKind, seasonPhaseDeg);
  const corridorLabel =
    corridorDirection === 'local'
      ? `${seasonWord} · local grazing`
      : `${seasonWord} ${corridorDirection} migration`;

  out.active = true;
  out.ringKey = rk;
  out.seasonKind = seasonKind;
  out.seasonPhaseDeg = seasonPhaseDeg;
  out.tempDeltaC = tempDeltaC;
  out.wetnessScale = wetnessScale;
  out.growthScale = growthScale;
  out.totalProducer = totalProducer;
  out.totalConsumer = totalConsumer;
  out.damage = damage;
  out.ecologyHealth = ecologyHealth;
  out.migrationIntensity = migrationIntensity;
  out.corridorDirection = corridorDirection;
  out.corridorLabel = corridorLabel;
  return true;
}

/** Returns a detached read-only snapshot of the seasonal migration state. */
export function snapshotSeasonalMigrationState(
  src: MutableSeasonalMigrationState,
): FaunaSeasonalMigrationState {
  return {
    active: src.active,
    ringKey: src.ringKey,
    seasonKind: src.seasonKind,
    seasonPhaseDeg: src.seasonPhaseDeg,
    tempDeltaC: src.tempDeltaC,
    wetnessScale: src.wetnessScale,
    growthScale: src.growthScale,
    totalProducer: src.totalProducer,
    totalConsumer: src.totalConsumer,
    damage: src.damage,
    ecologyHealth: src.ecologyHealth,
    migrationIntensity: src.migrationIntensity,
    corridorDirection: src.corridorDirection,
    corridorLabel: src.corridorLabel,
  };
}

/** Computes effective spatial reach for a non-combat call respecting Quiet Observe mode. */
export function computeCallEffectiveRadius(
  kind: FaunaCallKind,
  radiusM: number | undefined,
  quietObserve: boolean,
): number {
  const base =
    typeof radiusM === 'number' && Number.isFinite(radiusM) ? radiusM : FAUNA_CALL_DEFAULT_RADIUS_M;
  if (base <= 0) return 0;
  const clamped = Math.min(FAUNA_CALL_MAX_RADIUS_M, base);
  if (!quietObserve) return clamped;
  return kind === 'scatter' ? clamped * 0.35 : Math.min(FAUNA_CALL_MAX_RADIUS_M, clamped * 1.25);
}

/** Formats ring-space `(ds, du)` into ring-native compass wording. */
export function formatCompassBearing(ds: number, du: number): string {
  const parts: string[] = [];
  if (Math.abs(ds) >= 1) parts.push(ds >= 0 ? 'spinward' : 'antispinward');
  if (Math.abs(du) >= 1) parts.push(du >= 0 ? 'rimward' : 'hubward');
  return parts.length > 0 ? parts.join('-') : 'nearby';
}

/**
 * Evaluates which local active creatures fall inside `effectiveRadiusM` for a non-combat call,
 * excluding Option B glass-bay anomalies for land-bound body plans and computing directional
 * stereo pan and audio voice kind cleanly.
 */
export function evaluateSpatialCallResponse(
  spec: RingSpec,
  pos: RingPos,
  lookYaw: number,
  state: FaunaStateSnapshot | null,
  effectiveRadiusM: number,
): SpatialCallEvaluation {
  const C = spec?.circumferenceM;
  if (
    !spec ||
    typeof spec !== 'object' ||
    !pos ||
    typeof pos !== 'object' ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h) ||
    !state?.catalog ||
    !state.creatures ||
    !Array.isArray(state.catalog.species) ||
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(effectiveRadiusM) ||
    effectiveRadiusM <= 0
  ) {
    return {
      affectedCount: 0,
      nearestDistM: null,
      nearestDs: 0,
      nearestDu: 0,
      direction: 'nearby',
      pan: 0,
      dominantAudioKind: 'herd',
    };
  }

  const { creatures, creatureCount, catalog } = state;
  const species = catalog.species;
  const safeCount =
    typeof creatureCount === 'number' && Number.isFinite(creatureCount) && creatureCount > 0
      ? Math.min(
          Math.floor(creatureCount),
          creatures.speciesId?.length ?? 0,
          creatures.ts0?.length ?? 0,
          creatures.s?.length ?? 0,
          creatures.u?.length ?? 0,
          creatures.h?.length ?? 0,
        )
      : 0;
  const isOptionB = optionBFaunaWindowPairCount(spec) > 0;
  const r2 = effectiveRadiusM * effectiveRadiusM;

  let affectedCount = 0;
  let nearestDist2 = Number.POSITIVE_INFINITY;
  let nearestDs = 0;
  let nearestDu = 0;
  let gliders = 0;
  let herds = 0;

  for (let i = 0; i < safeCount; i++) {
    const sp = species[creatures.speciesId[i] as number];
    if (!sp) continue;
    const cTs0 = creatures.ts0[i] as number;
    const cS = creatures.s[i] as number;
    const cU = creatures.u[i] as number;
    const cH = creatures.h[i] as number;
    if (
      !Number.isFinite(cTs0) ||
      !Number.isFinite(cS) ||
      !Number.isFinite(cU) ||
      !Number.isFinite(cH)
    ) {
      continue;
    }
    tmpEvalPos.ts0 = cTs0;
    tmpEvalPos.s = cS;
    tmpEvalPos.u = cU;
    tmpEvalPos.h = cH;

    if (isOptionB && isLandBoundBodyPlan(sp.bodyPlan) && isPosOnOptionBGlass(spec, tmpEvalPos)) {
      continue;
    }

    const ds = deltaPosS(pos, tmpEvalPos, C);
    const du = tmpEvalPos.u - pos.u;
    const dh = tmpEvalPos.h - pos.h;
    const d2 = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(d2) || d2 > r2) continue;

    affectedCount++;
    if (sp.bodyPlan === 'glider') gliders++;
    else herds++;

    if (d2 < nearestDist2) {
      nearestDist2 = d2;
      nearestDs = ds;
      nearestDu = du;
    }
  }

  if (affectedCount === 0 || !Number.isFinite(nearestDist2)) {
    return {
      affectedCount: 0,
      nearestDistM: null,
      nearestDs: 0,
      nearestDu: 0,
      direction: 'nearby',
      pan: 0,
      dominantAudioKind: 'herd',
    };
  }

  const nearestDistM = Math.round(Math.sqrt(nearestDist2));
  const direction = formatCompassBearing(nearestDs, nearestDu);
  const angle = Math.atan2(nearestDu, nearestDs);
  const rawPan = Math.sin(angle - (Number.isFinite(lookYaw) ? lookYaw : 0));
  const pan = Number.isFinite(rawPan) ? Math.max(-1, Math.min(1, rawPan)) : 0;
  const dominantAudioKind: 'bird' | 'glider' | 'herd' =
    gliders > herds ? 'glider' : gliders > 0 && herds === 0 ? 'bird' : 'herd';

  return {
    affectedCount,
    nearestDistM,
    nearestDs,
    nearestDu,
    direction,
    pan,
    dominantAudioKind,
  };
}

/** Formats concise, non-combat wildlife call status feedback for the Field Guide & captions. */
export function formatFaunaCallMessage(
  kind: FaunaCallKind,
  affectedCount: number,
  nearestDistM: number | null,
  direction: string,
  onOptionBGlass: boolean,
): string {
  if (affectedCount <= 0) {
    if (onOptionBGlass) {
      return `Over Option B glass bay: ${kind} call echoes past; wildlife gathers on land strips.`;
    }
    switch (kind) {
      case 'beckon':
        return 'Beckon call: no herds within earshot right now.';
      case 'soothe':
        return 'Soothe call: nearby trails are already quiet.';
      case 'scatter':
        return 'Scatter call: no nearby herds startled.';
    }
  }

  const where = nearestDistM !== null ? ` (${nearestDistM} m ${direction})` : '';
  const unit = affectedCount === 1 ? 'creature' : 'creatures';
  switch (kind) {
    case 'beckon':
      return `Beckon call: ${affectedCount} ${unit} turn curiously toward you${where}.`;
    case 'soothe':
      return `Soothe call: ${affectedCount} ${unit} settle calmly${where}.`;
    case 'scatter':
      return `Scatter call: ${affectedCount} ${unit} disperse clear${where}.`;
  }
}
