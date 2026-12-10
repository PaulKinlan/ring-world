// M2/M6 Web Craft Flight-Envelope Event Bridge & O'Neill Option B Safe Touchdown Guard
// (#4872, Refs #331, #2219, #1411). Self-contained zero-`@arcward/core`-edit adapter pairing
// 1:1 with `@arcward/sim` craft envelope (`#3401`), `?flags=system-space` (`#3291`), and
// `?flags=soaring-hud` (`#3148`). Zero new DOM/CSS, zero hot-path allocations.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { UiCraftState } from '@arcward/ui';

/** DOM CustomEvent dispatched on `document` with live atmospheric-to-orbital craft telemetry. */
export const CRAFT_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

/** DOM CustomEvent dispatched when Craft mounts/dismounts so Autopilot hands off cleanly. */
export const CRAFT_AUTOPILOT_HANDOFF_EVENT = 'arcward:craft-autopilot-handoff';

/** Passive DOM CustomEvent emitted by Autopilot when engaging/disengaging cruise. */
export const FLIGHT_AUTOPILOT_STATE_EVENT = 'arcward:flight-autopilot-state';

export interface CraftAutopilotHandoffDetail {
  readonly action: 'yield-autopilot' | 'craft-dismounted';
  readonly tier: UiCraftState['tier'];
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Pure sanitizer for passive `arcward:flight-autopilot-state` CustomEvent details. */
export function parseAutopilotActiveDetail(raw: unknown): boolean | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = ownProp(r, 'active');
  if (typeof active === 'boolean') return active;
  const engaged = ownProp(r, 'engaged');
  if (typeof engaged === 'boolean') return engaged;
  return null;
}

/** Overflow-safe wrapped along-ring coordinate in `[0, circumferenceM)` using `TILE_BASE_M`. */
export function wrapWebCraftAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tiles = circumferenceM * INV_TILE_BASE;
  if (tiles > 0 && Number.isFinite(tiles)) {
    const wrapped = floorMod(
      floorMod(ts0, tiles) * TILE_BASE_M + floorMod(s, circumferenceM),
      circumferenceM,
    );
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const raw = ts0 * TILE_BASE_M + s;
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

/** Maximum safe O'Neill cylinder interior flight altitude fraction (`<= 0.85 * R`). */
export const WEB_CRAFT_ONEILL_CEILING_FRAC = 0.85;

/** Open-ring altitude ceiling bridging smoothly into M6 System Space orbital handoff, metres. */
export const WEB_CRAFT_ORBITAL_HANDOFF_MAX_ALT_M = 50_000;

export type WebCraftFlightRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface CraftFlightEnvelopeDetail {
  regime: WebCraftFlightRegime;
  tier: UiCraftState['tier'];
  mounted: boolean;
  altitudeM: number;
  speedMps: number;
  airDensity: number;
  airTopM: number;
  aeroAuthority: number;
  rcsAuthority: number;
  localGravityG: number;
  orbitalHandoffReady: boolean;
  isOneillCylinder: boolean;
  maxInteriorAltitudeM: number;
  ceilingExceeded: boolean;
  overOptionBWindow: boolean;
  landingSafe: boolean;
  landingWarning: string | null;
  lateralNudgeSM: number;
  readonly safeTouchdownPos: RingPos;
}

const OPTION_B_WINDOW_MARGIN = 0.04;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const AIR_THICKNESS_1G_M = 30_000;
const EARTH_SCALE_HEIGHT_M = 8_500;
const ATMOSPHERE_FADE_FRACTION = 0.15;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function safeGravityG(spec: Pick<RingSpec, 'gravityG'> | null | undefined): number {
  const g = spec?.gravityG;
  if (typeof g !== 'number' || !Number.isFinite(g) || g <= 0) return 1.0;
  return clamp(g, 0.2, 2.5);
}

function airThicknessM(
  spec: Pick<RingSpec, 'gravityG' | 'rimWallHeightM'> | null | undefined,
): number {
  const g = Math.max(0.1, safeGravityG(spec));
  const scaled = AIR_THICKNESS_1G_M / g;
  const rimH = spec?.rimWallHeightM;
  if (typeof rimH !== 'number' || !Number.isFinite(rimH)) return scaled;
  return Math.min(scaled, Math.max(100, rimH * 0.95));
}

function sampleAirDensity(
  spec: Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'> | null | undefined,
  altM: number,
): number {
  if (!spec) return 0;
  const d0 = spec.atmosphere?.density ?? 0;
  if (!Number.isFinite(d0) || d0 <= 0) return 0;
  const topM = airThicknessM(spec);
  if (!(topM > 0) || altM >= topM) return 0;
  const scaleH = EARTH_SCALE_HEIGHT_M / Math.max(0.1, safeGravityG(spec));
  const base = d0 * Math.exp(-Math.max(0, altM) / scaleH);
  const fadeStart = topM * (1 - ATMOSPHERE_FADE_FRACTION);
  if (altM <= fadeStart) return base;
  const t = (altM - fadeStart) / (topM - fadeStart);
  return base * (1 - t * t * (3 - 2 * t));
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * and defaulted/omitted `bands` on `generator === 'oneill-banded-v1'`), returning `0` on open
 * Ringworlds and unbanded Option A cylinders.
 */
export function resolveWebCraftOptionBBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { generator?: string }) | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * True when `pos` sits over an O'Neill Option B transparent window bay (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isWebCraftPosOverOptionBWindow(
  spec:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & { generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos>,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!spec || !pos) return false;
  const pairs = resolveWebCraftOptionBBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? clamp(margin, 0, 0.25) : OPTION_B_WINDOW_MARGIN;
  const wrapped = wrapWebCraftAbsS(pos, C);
  const f = wrapped / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/** Allocates one reusable `CraftFlightEnvelopeDetail` struct for zero-alloc telemetry ticks. */
export function createWebCraftEnvelopeDetail(): CraftFlightEnvelopeDetail {
  return {
    regime: 'surface-aero',
    tier: 'none',
    mounted: false,
    altitudeM: 0,
    speedMps: 0,
    airDensity: 1,
    airTopM: AIR_THICKNESS_1G_M,
    aeroAuthority: 1,
    rcsAuthority: 0,
    localGravityG: 1,
    orbitalHandoffReady: false,
    isOneillCylinder: false,
    maxInteriorAltitudeM: Number.POSITIVE_INFINITY,
    ceilingExceeded: false,
    overOptionBWindow: false,
    landingSafe: true,
    landingWarning: null,
    lateralNudgeSM: 0,
    safeTouchdownPos: { ts0: 0, s: 0, u: 0, h: 0 },
  };
}

/**
 * Zero-allocation atmospheric-to-orbital flight envelope & O'Neill Option B touchdown safety
 * sampler mutating `out` in place for live `CRAFT_FLIGHT_ENVELOPE_EVENT` streaming.
 */
export function sampleWebCraftEnvelopeInto(
  spec:
    | (Pick<
        RingSpec,
        | 'atmosphere'
        | 'gravityG'
        | 'rimWallHeightM'
        | 'radiusM'
        | 'circumferenceM'
        | 'ends'
        | 'bands'
      > & { generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  telemetry: Pick<UiCraftState, 'tier' | 'mounted' | 'speedMps' | 'altAglM' | 'airDensity'>,
  out: CraftFlightEnvelopeDetail,
): void {
  const safeAlt =
    pos && Number.isFinite(pos.h)
      ? Math.max(0, pos.h)
      : Number.isFinite(telemetry.altAglM)
        ? Math.max(0, telemetry.altAglM)
        : 0;
  const safeSpeed = Number.isFinite(telemetry.speedMps) ? Math.max(0, telemetry.speedMps) : 0;
  const baseG = safeGravityG(spec);
  const isOneill = spec?.ends === 'caps';
  const radiusM =
    spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1_000_000;

  const airTopM = airThicknessM(spec);
  const d0 = spec?.atmosphere?.density ?? 0;
  const isVacuum = !Number.isFinite(d0) || d0 <= 0.01;
  const airDensity = spec
    ? sampleAirDensity(spec, safeAlt)
    : Number.isFinite(telemetry.airDensity)
      ? Math.max(0, telemetry.airDensity)
      : 0;

  const aeroAuthority = isVacuum ? 0 : smoothstep01(airDensity / 0.35);
  const rcsAuthority = 1 - aeroAuthority;

  const maxInteriorAltitudeM = isOneill
    ? radiusM * WEB_CRAFT_ONEILL_CEILING_FRAC
    : Number.POSITIVE_INFINITY;
  const ceilingExceeded = isOneill && safeAlt > maxInteriorAltitudeM;

  const radialFrac = clamp(1 - safeAlt / radiusM, 0.02, 1);
  const localGravityG = baseG * radialFrac;

  const handoffAltM = isVacuum
    ? 8_000
    : Math.min(WEB_CRAFT_ORBITAL_HANDOFF_MAX_ALT_M, Math.max(airTopM * 1.15, 22_000));
  const orbitalHandoffReady = !isOneill && safeAlt >= handoffAltM;

  let regime: WebCraftFlightRegime;
  if (isOneill && safeAlt >= radiusM * 0.65) {
    regime = 'oneill-axial-lowg';
  } else if (orbitalHandoffReady) {
    regime = 'orbital-handoff';
  } else if (aeroAuthority >= 0.65) {
    regime = 'surface-aero';
  } else if (aeroAuthority >= 0.1) {
    regime = 'stratosphere-blend';
  } else {
    regime = 'exosphere-rcs';
  }

  // O'Neill Option B Glass-Bay Touchdown Guard (zero-alloc mutation of out.safeTouchdownPos)
  const p = pos ?? { ts0: 0, s: 0, u: 0, h: safeAlt };
  out.safeTouchdownPos.ts0 = Number.isFinite(p.ts0) ? p.ts0 : 0;
  out.safeTouchdownPos.s = Number.isFinite(p.s) ? p.s : 0;
  out.safeTouchdownPos.u = Number.isFinite(p.u) ? p.u : 0;
  out.safeTouchdownPos.h = Math.min(Number.isFinite(p.h) ? p.h : safeAlt, maxInteriorAltitudeM);

  let overOptionBWindow = false;
  let landingSafe = !ceilingExceeded;
  let landingWarning: string | null = ceilingExceeded
    ? "Above O'Neill 0.85 R interior flight ceiling."
    : null;
  let lateralNudgeSM = 0;

  const pairs = resolveWebCraftOptionBBandPairs(spec);
  if (spec && pairs > 0 && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0) {
    const C = spec.circumferenceM;
    const wrapped = wrapWebCraftAbsS(p, C);
    const scaled = (wrapped / C) * pairs;
    const pairIdx = Math.floor(scaled) % pairs;
    const phase = scaled - Math.floor(scaled);
    if (phase < 0.06 || phase > 0.44) {
      overOptionBWindow = true;
      landingSafe = false;
      const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
      const safeAbsS = floorMod(((targetPair + 0.25) / pairs) * C, C);
      const halfC = C * 0.5;
      lateralNudgeSM = floorMod(safeAbsS - wrapped + halfC, C) - halfC;
      const ts0 = Math.floor(safeAbsS * INV_TILE_BASE);
      out.safeTouchdownPos.ts0 = ts0;
      out.safeTouchdownPos.s = safeAbsS - ts0 * TILE_BASE_M;
      const dirLabel = lateralNudgeSM >= 0 ? 'spinward' : 'anti-spinward';
      landingWarning = `Over O'Neill Option B glass bay — shift ${Math.round(Math.abs(lateralNudgeSM))} m ${dirLabel} to Land Strip.`;
    }
  }

  out.regime = regime;
  out.tier = telemetry.tier;
  out.mounted = Boolean(telemetry.mounted);
  out.altitudeM = safeAlt;
  out.speedMps = safeSpeed;
  out.airDensity = airDensity;
  out.airTopM = airTopM;
  out.aeroAuthority = aeroAuthority;
  out.rcsAuthority = rcsAuthority;
  out.localGravityG = localGravityG;
  out.orbitalHandoffReady = orbitalHandoffReady;
  out.isOneillCylinder = isOneill;
  out.maxInteriorAltitudeM = maxInteriorAltitudeM;
  out.ceilingExceeded = ceilingExceeded;
  out.overOptionBWindow = overOptionBWindow;
  out.landingSafe = landingSafe;
  out.landingWarning = landingWarning;
  out.lateralNudgeSM = lateralNudgeSM;
}
