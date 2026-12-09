// Screen-space projection, banked wing-span silhouette orientation, and sun-glint arc math
// for `?flags=sky-patrol` (matching `packages/render/src/frame/camera.ts` + `scale-guide/math.ts`).
import { deltaPosS, type RingSpec } from '@arcward/core';
import {
  SKY_PATROL_HORIZON_M,
  type SkyPatrolFlyerSample,
  type SkyPatrolObserverPose,
} from './types.ts';

/** Default camera vertical field of view matching `packages/render/src/frame/camera.ts`. */
export const DEFAULT_SKY_FOV_Y_RAD = (60 * Math.PI) / 180;

export interface ProjectedSkyFlyer {
  visible: boolean;
  x: number;
  y: number;
  trailVisible: boolean;
  trailX: number;
  trailY: number;
  wingSpanPx: number;
  rollRad: number;
  opacity: number;
  glintRadiusPx: number;
}

const COMPASS_POINTS = ['+S', '+S/+U', '+U', '-S/+U', '-S', '-S/-U', '-U', '+S/-U'] as const;

export function createProjectedSkyFlyer(): ProjectedSkyFlyer {
  return {
    visible: false,
    x: 0,
    y: 0,
    trailVisible: false,
    trailX: 0,
    trailY: 0,
    wingSpanPx: 6,
    rollRad: 0,
    opacity: 0,
    glintRadiusPx: 0,
  };
}

interface ProjectedPointScratch {
  visible: boolean;
  x: number;
  y: number;
  wClip: number;
}

const SCRATCH_CENTER: ProjectedPointScratch = { visible: false, x: 0, y: 0, wClip: 0 };
const SCRATCH_TIP: ProjectedPointScratch = { visible: false, x: 0, y: 0, wClip: 0 };
const SCRATCH_WAKE: ProjectedPointScratch = { visible: false, x: 0, y: 0, wClip: 0 };

function projectPoint(
  dx: number,
  dy: number,
  dz: number,
  yawRad: number,
  pitchRad: number,
  fovYRad: number,
  widthPx: number,
  heightPx: number,
  out: ProjectedPointScratch,
): ProjectedPointScratch {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(yawRad) ||
    !Number.isFinite(pitchRad) ||
    !Number.isFinite(fovYRad) ||
    !(fovYRad > 0 && fovYRad < Math.PI) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !(widthPx > 0) ||
    !(heightPx > 0)
  ) {
    out.visible = false;
    out.x = 0;
    out.y = 0;
    out.wClip = 0;
    return out;
  }

  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);

  const wClip = dx * (cp * cy) + dy * (cp * sy) + dz * sp;
  if (!Number.isFinite(wClip) || wClip <= 1.0) {
    out.visible = false;
    out.x = 0;
    out.y = 0;
    out.wClip = 0;
    return out;
  }

  const tanHalf = Math.tan(0.5 * fovYRad);
  if (!Number.isFinite(tanHalf) || tanHalf <= 0) {
    out.visible = false;
    out.x = 0;
    out.y = 0;
    out.wClip = 0;
    return out;
  }
  const f = 1 / tanHalf;
  const aspect = widthPx / heightPx;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const ndcX = ((f / aspect) * (dx * rx + dy * ry)) / wClip;
  const ndcY = (f * (dx * ux + dy * uy + dz * uz)) / wClip;
  const x = (ndcX * 0.5 + 0.5) * widthPx;
  const y = (0.5 - ndcY * 0.5) * heightPx;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    out.visible = false;
    out.x = 0;
    out.y = 0;
    out.wClip = 0;
    return out;
  }

  out.visible = x >= -64 && x <= widthPx + 64 && y >= -64 && y <= heightPx + 64;
  out.x = x;
  out.y = y;
  out.wClip = wClip;
  return out;
}

/**
 * Projects a soaring flyer and its banked sun-glint wake into viewport CSS pixels
 * without mutating heap state other than `out`.
 */
export function projectSkyPatrolFlyer(
  flyer: SkyPatrolFlyerSample,
  observer: SkyPatrolObserverPose,
  spec: RingSpec,
  widthPx: number,
  heightPx: number,
  out: ProjectedSkyFlyer,
): ProjectedSkyFlyer {
  if (
    !flyer ||
    !observer ||
    !spec ||
    !Number.isFinite(spec.circumferenceM) ||
    !(spec.circumferenceM > 0)
  ) {
    out.visible = false;
    out.trailVisible = false;
    return out;
  }

  const fovY =
    observer.fovYRad !== undefined &&
    Number.isFinite(observer.fovYRad) &&
    observer.fovYRad > 0 &&
    observer.fovYRad < Math.PI
      ? observer.fovYRad
      : DEFAULT_SKY_FOV_Y_RAD;

  const ds = deltaPosS(observer.pos, flyer.pos, spec.circumferenceM);
  const du = flyer.pos.u - observer.pos.u;
  const dh = flyer.pos.h - observer.pos.h;

  const center = projectPoint(
    ds,
    du,
    dh,
    observer.yawRad,
    observer.pitchRad,
    fovY,
    widthPx,
    heightPx,
    SCRATCH_CENTER,
  );
  if (!center.visible) {
    out.visible = false;
    out.trailVisible = false;
    return out;
  }

  const wingSpanM = Number.isFinite(flyer.wingSpanM) && flyer.wingSpanM > 0 ? flyer.wingSpanM : 6;
  const bankRad = Number.isFinite(flyer.bankRad) ? flyer.bankRad : 0;
  const yawRad = Number.isFinite(flyer.yawRad) ? flyer.yawRad : 0;
  const distanceM =
    Number.isFinite(flyer.distanceM) && flyer.distanceM >= 0
      ? flyer.distanceM
      : SKY_PATROL_HORIZON_M;
  const glintStrength = Number.isFinite(flyer.glintStrength)
    ? Math.max(0, Math.min(1, flyer.glintStrength))
    : 0;

  // Project right-wingtip to orient the banked silhouette naturally in 2D screen space.
  const halfSpan = Math.max(1, wingSpanM * 0.5);
  const cb = Math.cos(bankRad);
  const sb = Math.sin(bankRad);
  const rightS = -Math.sin(yawRad);
  const rightU = Math.cos(yawRad);
  const tipDs = ds + rightS * halfSpan * cb;
  const tipDu = du + rightU * halfSpan * cb;
  const tipDh = dh - halfSpan * sb;
  const tip = projectPoint(
    tipDs,
    tipDu,
    tipDh,
    observer.yawRad,
    observer.pitchRad,
    fovY,
    widthPx,
    heightPx,
    SCRATCH_TIP,
  );

  let rollRad = bankRad * 0.65;
  let wingSpanPx = Math.max(
    4.5,
    Math.min(26, (wingSpanM / Math.max(80, center.wClip)) * heightPx * 0.9),
  );
  if (tip.visible) {
    const dxPx = tip.x - center.x;
    const dyPx = tip.y - center.y;
    const tipDist = Math.hypot(dxPx, dyPx);
    if (Number.isFinite(tipDist) && tipDist >= 1.2) {
      rollRad = Math.atan2(dyPx, dxPx);
      wingSpanPx = Math.max(4.5, Math.min(28, tipDist * 2));
    }
  }

  // Project 1.8s wake point for subtle sun-glint arc when glinting or patrol-class.
  const wakeSeconds = flyer.kind === 'patrol' ? 2.4 : 1.5;
  const wake = projectPoint(
    ds - flyer.velS * wakeSeconds,
    du - flyer.velU * wakeSeconds,
    dh - flyer.velH * wakeSeconds,
    observer.yawRad,
    observer.pitchRad,
    fovY,
    widthPx,
    heightPx,
    SCRATCH_WAKE,
  );

  const hazeRatio = Math.max(0, Math.min(1, 1 - distanceM / SKY_PATROL_HORIZON_M));
  const baseOpacity = 0.34 + 0.62 * hazeRatio;
  const glintBoost = glintStrength * 0.28;
  const rawOpacity = baseOpacity + glintBoost;

  out.visible = true;
  out.x = center.x;
  out.y = center.y;
  out.trailVisible = wake.visible && (glintStrength >= 0.22 || flyer.kind === 'patrol');
  out.trailX = wake.x;
  out.trailY = wake.y;
  out.wingSpanPx = Number.isFinite(wingSpanPx) ? wingSpanPx : 6;
  out.rollRad = Number.isFinite(rollRad) ? rollRad : 0;
  out.opacity = Number.isFinite(rawOpacity) ? Math.max(0.2, Math.min(0.98, rawOpacity)) : 0.34;
  out.glintRadiusPx =
    glintStrength >= 0.28 ? 2.2 + glintStrength * (flyer.isFocused ? 5.2 : 3.8) : 0;
  return out;
}

/** Formats ring bearing `[0, 360)` as a compact ring-frame compass tag (`+S` = spinward, `+U` = rim+). */
export function formatRingBearing(bearingDeg: number): string {
  if (!Number.isFinite(bearingDeg)) return '000° +S';
  const norm = ((bearingDeg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  const padded = String(Math.round(norm) % 360).padStart(3, '0');
  return `${padded}° ${COMPASS_POINTS[idx] ?? '+S'}`;
}

/** Formats metric slant distance cleanly (`840 m` or `3.4 km`). */
export function formatSkyDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '0 m';
  if (distanceM < 1000) return `${Math.round(distanceM)} m`;
  return `${(distanceM / 1000).toFixed(1)} km`;
}

/** Formats altitude in metres above datum cleanly (`1,240 m`). */
export function formatSkyAltitude(altM: number): string {
  if (!Number.isFinite(altM)) return '0 m';
  const rounded = Math.round(altM) || 0;
  return `${rounded.toLocaleString('en-US')} m`;
}
