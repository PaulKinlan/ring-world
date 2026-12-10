// Telemetry sanitization, shaft proximity, charge tracking, and Clean View / reduced-motion
// helpers bridging `?flags=caves-lighting` (`apps/web/src/caves-lighting/boot.ts`) to the dormant
// `@arcward/ui` `caves-hud` panel (`#1710`).
import { absS, type RingPos } from '@arcward/core';
import { type CaveShaftKind, type CavesHudDetail, FLOODED_CHAMBER_THRESHOLD_M } from '@arcward/ui';
import type { CaveShaftRenderItem } from './render-bridge.ts';

export const MAX_SHAFT_DIST_M = 50_000;
export const UNDERGROUND_DEPTH_M = 1.0;
export const UNDERGROUND_ENCLOSURE = 0.05;
export const HEADLAMP_DRAIN_PER_S = 1 / 1800;
export const HEADLAMP_RECHARGE_PER_S = 1 / 120;
export const MAX_CHARGE_STEP_S = 5;

const SHAFT_WAYPOINT_LABELS: Record<CaveShaftKind, string> = {
  none: 'Cave Shaft',
  sinkhole: 'Sinkhole Shaft',
  'cavern-mouth': 'Cavern Mouth',
  starwell: 'Starwell Opening',
  chamber: 'Deep Chamber',
};

export const DORMANT_CAVES_HUD_DETAIL: CavesHudDetail = {
  active: false,
  visible: false,
  depthBelowM: 0,
  enclosure: 0,
  flooded: false,
  waterDepthM: 0,
  shaftKind: 'none',
  nearestShaftDistM: MAX_SHAFT_DIST_M,
  shaftBearingDeg: 0,
  skylightLux: 1,
  headlampOn: false,
  headlampCharge: 1,
};

export interface NearestShaftSummary {
  readonly shaft: CaveShaftRenderItem | null;
  readonly shaftKind: CaveShaftKind;
  readonly nearestShaftDistM: number;
  readonly shaftBearingDeg: number;
}

export interface CavesHudSampleInput {
  readonly active: boolean;
  readonly cleanView: boolean;
  readonly visibleOverride?: boolean;
  readonly depthBelowM: number;
  readonly enclosure: number;
  readonly flooded: boolean;
  readonly waterDepthM: number;
  readonly nearestShaft: NearestShaftSummary;
  readonly skylightLux: number;
  readonly headlampOn: boolean;
  readonly headlampManualOn: boolean;
  readonly headlampCharge: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Returns true while Clean View (`html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`) hides gameplay HUDs. */
export function isCavesCleanViewActive(doc: Document | undefined): boolean {
  if (!doc || typeof doc !== 'object') return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on incomplete stub documents.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on incomplete stub documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

/** Reads `prefers-reduced-motion: reduce` safely in browser, jsdom, or Node worker environments. */
export function prefersReducedMotion(win: Window | undefined): boolean {
  if (!win || typeof win.matchMedia !== 'function') return false;
  try {
    return Boolean(win.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

/** Maps `@arcward/worldgen` cave entrance kinds to `@arcward/ui` `CaveShaftKind`. */
export function mapEntranceKindToShaftKind(
  kind: CaveShaftRenderItem['kind'] | string | undefined,
): CaveShaftKind {
  switch (kind) {
    case 'sinkhole':
      return 'sinkhole';
    case 'starwell':
      return 'starwell';
    case 'mouth':
    case 'cavern-mouth':
      return 'cavern-mouth';
    case 'chamber':
      return 'chamber';
    default:
      return 'none';
  }
}

/** Finds the nearest finite cave shaft on a closed ring with wrap-safe bearing `[0, 360)`. */
export function computeNearestShaftSummary(
  pos: RingPos,
  circumferenceM: number,
  shafts: readonly CaveShaftRenderItem[],
): NearestShaftSummary {
  if (
    shafts.length === 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u)
  ) {
    return {
      shaft: null,
      shaftKind: 'none',
      nearestShaftDistM: MAX_SHAFT_DIST_M,
      shaftBearingDeg: 0,
    };
  }

  const playerAbsS = absS(pos);
  if (!Number.isFinite(playerAbsS)) {
    return {
      shaft: null,
      shaftKind: 'none',
      nearestShaftDistM: MAX_SHAFT_DIST_M,
      shaftBearingDeg: 0,
    };
  }

  const halfC = 0.5 * circumferenceM;
  let bestShaft: CaveShaftRenderItem | null = null;
  let bestDistM = MAX_SHAFT_DIST_M;
  let bestDs = 0;
  let bestDu = 0;

  for (let i = 0; i < shafts.length; i++) {
    const sh = shafts[i];
    if (!sh || !Number.isFinite(sh.absS) || !Number.isFinite(sh.u)) continue;
    let ds = sh.absS - playerAbsS;
    if (ds > halfC) ds -= circumferenceM;
    else if (ds < -halfC) ds += circumferenceM;
    const du = sh.u - pos.u;
    const distM = Math.hypot(ds, du);
    if (Number.isFinite(distM) && distM < bestDistM) {
      bestDistM = distM;
      bestShaft = sh;
      bestDs = ds;
      bestDu = du;
    }
  }

  if (!bestShaft) {
    return {
      shaft: null,
      shaftKind: 'none',
      nearestShaftDistM: MAX_SHAFT_DIST_M,
      shaftBearingDeg: 0,
    };
  }

  const rawDeg = (Math.atan2(bestDu, bestDs) * 180) / Math.PI;
  const shaftBearingDeg = Number.isFinite(rawDeg) ? ((rawDeg % 360) + 360) % 360 : 0;

  return {
    shaft: bestShaft,
    shaftKind: mapEntranceKindToShaftKind(bestShaft.kind),
    nearestShaftDistM: clamp(bestDistM, 0, MAX_SHAFT_DIST_M),
    shaftBearingDeg,
  };
}

/** Updates normalized suit-headlamp charge `[0, 1]` over clamped simulation delta seconds. */
export function computeNextHeadlampCharge(
  prevCharge: number,
  dtS: number,
  lampEnabled: boolean,
  depthBelowM: number,
  skylightFactor: number,
): number {
  const charge = clamp(finiteOr(prevCharge, 1), 0, 1);
  if (!Number.isFinite(dtS) || dtS <= 0) return charge;
  const stepS = Math.min(MAX_CHARGE_STEP_S, dtS);
  const sunlit =
    !Number.isFinite(depthBelowM) ||
    depthBelowM < UNDERGROUND_DEPTH_M ||
    (Number.isFinite(skylightFactor) && skylightFactor >= 0.5);
  if (sunlit) {
    return clamp(charge + stepS * HEADLAMP_RECHARGE_PER_S, 0, 1);
  }
  if (lampEnabled) {
    return clamp(charge - stepS * HEADLAMP_DRAIN_PER_S, 0, 1);
  }
  return charge;
}

/** Formats a concise waypoint label when pinning the nearest shaft. */
export function formatShaftWaypointLabel(summary: NearestShaftSummary): string {
  const kindLabel = SHAFT_WAYPOINT_LABELS[summary.shaftKind] ?? 'Cave Shaft';
  const distM = clamp(finiteOr(summary.nearestShaftDistM, 0), 0, MAX_SHAFT_DIST_M);
  const distLabel = distM < 1000 ? `${Math.round(distM)} m` : `${(distM / 1000).toFixed(1)} km`;
  return `${kindLabel} · ${distLabel}`;
}

/** Sanitizes live probe values into a valid `@arcward/ui` `CavesHudDetail` event payload. */
export function buildCavesHudDetail(input: CavesHudSampleInput): CavesHudDetail {
  const active = Boolean(input.active);
  const depthBelowM = clamp(finiteOr(input.depthBelowM, 0), 0, 10_000);
  const enclosure = clamp(finiteOr(input.enclosure, 0), 0, 1);
  const waterDepthM = clamp(finiteOr(input.waterDepthM, 0), 0, 500);
  const flooded = Boolean(input.flooded) || waterDepthM >= FLOODED_CHAMBER_THRESHOLD_M;
  const skylightLux = clamp(finiteOr(input.skylightLux, 1), 0, 1);
  const headlampOn = Boolean(input.headlampOn);
  const headlampCharge = clamp(finiteOr(input.headlampCharge, 1), 0, 1);
  const nearestShaftDistM = clamp(
    finiteOr(input.nearestShaft.nearestShaftDistM, MAX_SHAFT_DIST_M),
    0,
    MAX_SHAFT_DIST_M,
  );
  const rawDeg = finiteOr(input.nearestShaft.shaftBearingDeg, 0) % 360;
  const shaftBearingDeg = rawDeg < 0 ? rawDeg + 360 : rawDeg;

  const underground =
    depthBelowM >= UNDERGROUND_DEPTH_M || enclosure >= UNDERGROUND_ENCLOSURE || flooded;
  const visible =
    input.visibleOverride !== undefined
      ? active && !input.cleanView && Boolean(input.visibleOverride)
      : active && !input.cleanView && (underground || input.headlampManualOn);

  return {
    active,
    visible,
    depthBelowM,
    enclosure,
    flooded,
    waterDepthM,
    shaftKind: input.nearestShaft.shaftKind,
    nearestShaftDistM,
    shaftBearingDeg,
    skylightLux,
    headlampOn,
    headlampCharge,
  };
}
