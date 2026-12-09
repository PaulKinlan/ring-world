import { type CraftTelemetry, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, dexp } from '@arcward/detmath';

export type AltimeterBand = 'CRUISE' | 'LOW' | 'TERRAIN' | 'RIMWALL';

export interface AltimeterInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly prevPos?: RingPos | null;
  readonly dtS?: number;
  readonly craft?: CraftTelemetry | null;
}

export interface AltimeterSample {
  readonly band: AltimeterBand;
  readonly altAglM: number;
  readonly altMslM: number;
  readonly climbRateMps: number;
  readonly ttiSec: number | null;
  readonly rimwallDistM: number;
  readonly rimwallMarginPct: number;
  readonly rimwallSide: 'north' | 'south' | 'center';
  readonly airDensity: number;
  readonly airMarginPct: number;
  readonly scaleHeightM: number;
  readonly tapeNeedleNorm01: number;
}

export const SONIC_ALTIMETER_STORAGE_KEY = 'arcward.sonic-altimeter.v1';
const EARTH_SCALE_HEIGHT_M = 8500;
const DEFAULT_CIRC_M = 1_000_000;
const DEFAULT_WIDTH_M = 320_000;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function safeCircM(spec: RingSpec | undefined): number {
  const raw = spec?.circumferenceM;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const r = spec?.radiusM;
  if (typeof r === 'number' && Number.isFinite(r) && r > 0) return r * 2 * Math.PI;
  return DEFAULT_CIRC_M;
}

function safeHalfWidthM(spec: RingSpec | undefined): number {
  const w = spec?.widthM;
  if (typeof w === 'number' && Number.isFinite(w) && w > 2000) return w * 0.5;
  return DEFAULT_WIDTH_M * 0.5;
}

function safeGravityG(spec: RingSpec | undefined): number {
  const g = spec?.gravityG;
  if (typeof g === 'number' && Number.isFinite(g) && g > 0.05) return clamp(g, 0.05, 15);
  return 1;
}

function safePos(pos: RingPos, circM: number): RingPos {
  return normalisePos(
    {
      ts0: Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0,
      s: Number.isFinite(pos.s) ? pos.s : 0,
      u: Number.isFinite(pos.u) ? pos.u : 0,
      h: Number.isFinite(pos.h) ? pos.h : 0,
    },
    circM,
  );
}

/**
 * Computes Ringworld terrain clearance, descent TTI, `±W/2` rimwall proximity,
 * scale-height air margin, and advisory band deterministically via `@arcward/detmath`.
 */
export function sampleSonicAltimeter(input: AltimeterInput): AltimeterSample {
  const circM = safeCircM(input.spec);
  const halfWidthM = safeHalfWidthM(input.spec);
  const baseG = safeGravityG(input.spec);
  const curPos = safePos(input.pos, circM);
  const dtS = finiteOr(input.dtS, 0);

  const altMslM = normZero(curPos.h);
  const altAglM = normZero(
    input.craft
      ? Math.max(0, finiteOr(input.craft.altAglM, Math.max(0, curPos.h)))
      : Math.max(0, curPos.h),
  );

  let climbRateMps = 0;
  if (input.craft) {
    climbRateMps = finiteOr(input.craft.velH, 0);
  } else if (input.prevPos && dtS > 1e-4) {
    const prevPos = safePos(input.prevPos, circM);
    climbRateMps = (curPos.h - prevPos.h) / dtS;
  }
  climbRateMps = normZero(climbRateMps);

  const ttiSec = climbRateMps < -0.25 && altAglM > 0 ? normZero(altAglM / -climbRateMps) : null;

  const absU = Math.abs(curPos.u);
  const rimwallDistM = normZero(Math.max(0, halfWidthM - absU));
  const rimwallMarginPct = normZero(clamp((rimwallDistM / halfWidthM) * 100, 0, 100));
  const rimwallSide = absU < 10 ? 'center' : curPos.u >= 0 ? 'north' : 'south';

  const scaleHeightM = normZero(EARTH_SCALE_HEIGHT_M / baseG);
  const atmoBase = clamp(finiteOr(input.spec?.atmosphere?.density, 1), 0, 4);
  const computedDensity =
    atmoBase <= 0
      ? 0
      : clamp(atmoBase * dexp(-Math.max(0, altMslM) / Math.max(1, scaleHeightM)), 0, 4);
  const airDensity = normZero(
    input.craft ? clamp(finiteOr(input.craft.airDensity, computedDensity), 0, 4) : computedDensity,
  );
  const airMarginPct = normZero(clamp(airDensity * 100, 0, 100));

  const rimThresholdM = Math.min(2500, halfWidthM * 0.08);
  let band: AltimeterBand = 'CRUISE';
  if (rimwallDistM <= rimThresholdM) {
    band = 'RIMWALL';
  } else if ((ttiSec !== null && ttiSec <= 6) || (altAglM <= 18 && climbRateMps < -2)) {
    band = 'TERRAIN';
  } else if ((ttiSec !== null && ttiSec <= 15) || altAglM <= 45) {
    band = 'LOW';
  }

  return {
    band,
    altAglM,
    altMslM,
    climbRateMps,
    ttiSec,
    rimwallDistM,
    rimwallMarginPct,
    rimwallSide,
    airDensity,
    airMarginPct,
    scaleHeightM,
    tapeNeedleNorm01: clamp(altAglM / 250, 0, 1),
  };
}

export function loadAltimeterMutedPref(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(SONIC_ALTIMETER_STORAGE_KEY);
    if (!raw) return true;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
    const rec = parsed as Record<string, unknown>;
    return Object.hasOwn(rec, 'muted') && typeof rec.muted === 'boolean' ? rec.muted : true;
  } catch {
    return true;
  }
}

export function saveAltimeterMutedPref(
  muted: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(SONIC_ALTIMETER_STORAGE_KEY, JSON.stringify({ muted: Boolean(muted) }));
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
