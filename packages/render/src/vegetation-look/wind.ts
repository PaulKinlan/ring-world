// TypeScript loader, origin-wrapping utility, and reference mirrors for `wind.wgsl` (#162).
import { windAtWasm, windOffsetWasm, windTreeDisplacementWasm } from './wasm/runtime.ts';
import windWgslRaw from './wind.wgsl?raw';

/** Raw WGSL source providing `windAt`, `windOffset`, `windTreeDisplacement`, and `windBladeDisplacement`. */
export const WIND_WGSL: string = windWgslRaw;

/** Exact spatial repeat period of the shared wind field along +s and +u (metres). */
export const WIND_PERIOD_M = 1024;
const INV_WIND_PERIOD_M = 1 / WIND_PERIOD_M;
const WIND_TAU = 2 * Math.PI;
const INV_WIND_TAU = 1 / WIND_TAU;

/** Gentle golden-hour breeze matching `FrameUniforms.wind` (`velS, velU, gust01, timeS`). */
export const DEFAULT_WIND: readonly [number, number, number, number] = [4.5, 1.8, 0.55, 0];

export type Vec2Tuple = [number, number];
export type Vec3Tuple = [number, number, number];
export type WindUniform = readonly [number, number, number, number];

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function wrapPeriod(v: number, period: number, invPeriod: number): number {
  if (!Number.isFinite(v)) return 0;
  const w = v - Math.floor(v * invPeriod) * period;
  return Number.isFinite(w) && w >= 0 && w < period ? w : 0;
}

/**
 * Wraps the floating origin's ring coordinates `(originS, originU)` in float64 modulo
 * `WIND_PERIOD_M` (1,024 m) so adding `out` to origin-relative `f32` positions keeps wind phases
 * seamless across 1,000 m origin rebases and great-ring (`~9.6e11 m`) addresses.
 */
export function wrapWindOriginSU(originS: number, originU: number, out: Vec2Tuple): Vec2Tuple {
  out[0] = wrapPeriod(originS, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  out[1] = wrapPeriod(originU, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  return out;
}

function windHash2(ix: number, iy: number, salt: number): number {
  let h =
    (Math.imul(ix >>> 0, 0x27d4_eb2d) ^ Math.imul(iy >>> 0, 0x1656_67b1) ^ (salt >>> 0)) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x85eb_ca6b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0xc2b2_ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0x00ff_ffff) * (1 / 16_777_216);
}

function windNoisePeriodic(
  cx: number,
  cy: number,
  cellPeriod: number,
  invPeriod: number,
  mask: number,
  salt: number,
): number {
  const wx = wrapPeriod(cx, cellPeriod, invPeriod);
  const wy = wrapPeriod(cy, cellPeriod, invPeriod);
  const fx = Math.floor(wx);
  const fy = Math.floor(wy);
  const tx = wx - fx;
  const ty = wy - fy;
  const ux = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const uy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const x0 = fx & mask;
  const y0 = fy & mask;
  const x1 = (x0 + 1) & mask;
  const y1 = (y0 + 1) & mask;
  const n00 = windHash2(x0, y0, salt);
  const n10 = windHash2(x1, y0, salt);
  const n01 = windHash2(x0, y1, salt);
  const n11 = windHash2(x1, y1, salt);
  const a = n00 + ux * (n10 - n00);
  const b = n01 + ux * (n11 - n01);
  return a + uy * (b - a);
}

/** Pure TypeScript reference mirror of `windAt` in `wind.wgsl`. Writes `[velS, velU, gust01]`. */
export function windAtTs(
  worldS: number,
  worldU: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const bx = safeFinite(wind[0]);
  const by = safeFinite(wind[1]);
  const speed = Math.hypot(bx, by);
  const gustStrength = clamp(wind[2], 0, 1);
  if (!Number.isFinite(speed) || (speed < 1e-4 && gustStrength <= 0)) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const dx = speed >= 1e-4 ? bx / speed : 0.8574929;
  const dy = speed >= 1e-4 ? by / speed : 0.51449576;
  const px = -dy;
  const py = dx;
  const t = safeFinite(wind[3]);

  const advSpeed = Math.max(speed * 1.25, 1.5 * gustStrength);
  const shiftMacroX = wrapPeriod(dx * advSpeed * t, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  const shiftMacroY = wrapPeriod(dy * advSpeed * t, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  const shiftDetailX = wrapPeriod(
    (dx * 1.65 - px * 0.25) * advSpeed * t,
    WIND_PERIOD_M,
    INV_WIND_PERIOD_M,
  );
  const shiftDetailY = wrapPeriod(
    (dy * 1.65 - py * 0.25) * advSpeed * t,
    WIND_PERIOD_M,
    INV_WIND_PERIOD_M,
  );

  const pMacroX = (worldS - shiftMacroX) * (1 / 64);
  const pMacroY = (worldU - shiftMacroY) * (1 / 64);
  const pDetailX = (worldS - shiftDetailX) * (1 / 32);
  const pDetailY = (worldU - shiftDetailY) * (1 / 32);
  const nMacro = windNoisePeriodic(pMacroX, pMacroY, 16, 1 / 16, 15, 0x574e_4431);
  const nDetail = windNoisePeriodic(pDetailX, pDetailY, 32, 1 / 32, 31, 0x574e_4432);
  const nCross = windNoisePeriodic(pDetailX + 5.3, pDetailY + 11.7, 32, 1 / 32, 31, 0x574e_4433);

  const rawGust = clamp(nMacro * 0.68 + nDetail * 0.32, 0, 1);
  const gust01 = rawGust * gustStrength;
  const surgeScale = Math.max(speed, 2.2) * gustStrength;
  const alongSurge = (rawGust - 0.35) * 1.35 * surgeScale;
  const crossSway = (nCross * 2 - 1) * 0.48 * surgeScale;
  const vx = bx + dx * alongSurge + px * crossSway;
  const vy = by + dy * alongSurge + py * crossSway;
  out[0] = Number.isFinite(vx) ? vx : bx;
  out[1] = Number.isFinite(vy) ? vy : by;
  out[2] = Number.isFinite(gust01) ? gust01 : 0;
  return out;
}

/** WASM-accelerated mirror of `windAt` in `wind.wgsl` with automatic TS fallback. */
export function windAt(
  worldS: number,
  worldU: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  if (windAtWasm(worldS, worldU, wind, out)) return out;
  return windAtTs(worldS, worldU, wind, out);
}

const windScratch: Vec3Tuple = [0, 0, 0];

function windOffsetFromSample(
  worldS: number,
  worldU: number,
  worldH: number,
  flex: number,
  phase: number,
  wind: WindUniform,
  sample: readonly [number, number, number],
  out: Vec3Tuple,
): Vec3Tuple {
  const vx = safeFinite(sample[0]);
  const vy = safeFinite(sample[1]);
  const gust = clamp(sample[2], 0, 1);
  const speed = Math.hypot(vx, vy);
  if (!Number.isFinite(speed) || (speed < 1e-4 && gust <= 0)) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const dx = speed >= 1e-4 ? vx / speed : 0.8574929;
  const dy = speed >= 1e-4 ? vy / speed : 0.51449576;
  const px = -dy;
  const py = dx;
  const t = safeFinite(wind[3]);
  const meanSpeed = Math.min(Math.hypot(safeFinite(wind[0]), safeFinite(wind[1])), 18);
  const ws = wrapPeriod(worldS, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  const wu = wrapPeriod(worldU, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  const spatialWave = ws * 0.24543693 + wu * 0.14726216;
  const baseFreq = 1.35 + 0.14 * meanSpeed;
  const crossFreq = 2.15 + 0.11 * meanSpeed;
  const safePhase = safeFinite(phase);
  const safeH = safeFinite(worldH);
  const swayPhase =
    wrapPeriod(t * baseFreq, WIND_TAU, INV_WIND_TAU) +
    spatialWave +
    safePhase +
    gust * 1.6 +
    safeH * 0.18;
  const crossPhase =
    wrapPeriod(t * crossFreq, WIND_TAU, INV_WIND_TAU) -
    spatialWave * 0.75 +
    safePhase * 1.37 +
    gust * 2.2;

  const leanAmp = Math.min(speed * 0.055, 1.15);
  const oscAmp = (0.045 + 0.028 * Math.min(speed, 14)) * (0.35 + 0.65 * gust);
  const sinSway = Number.isFinite(swayPhase) ? Math.sin(swayPhase) : 0;
  const cosCross = Number.isFinite(crossPhase) ? Math.cos(crossPhase) : 0;
  const along = (leanAmp + sinSway * oscAmp) * flex;
  const lateral = cosCross * (oscAmp * 0.45) * flex;
  const hx = dx * along + px * lateral;
  const hy = dy * along + py * lateral;
  const hDrop = -Math.min((hx * hx + hy * hy) * 0.28, 0.35 * flex);
  out[0] = safeFinite(hx);
  out[1] = safeFinite(hy);
  out[2] = safeFinite(hDrop);
  return out;
}

/** Pure TypeScript reference mirror of `windOffset` in `wind.wgsl`. */
export function windOffsetTs(
  worldS: number,
  worldU: number,
  worldH: number,
  stiffness: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const flex = Number.isFinite(stiffness) ? 1 - clamp(stiffness, 0, 1) : 0;
  if (flex <= 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  windAtTs(worldS, worldU, wind, windScratch);
  return windOffsetFromSample(worldS, worldU, worldH, flex, phase, wind, windScratch, out);
}

/** WASM-accelerated mirror of `windOffset` in `wind.wgsl` with automatic TS fallback. */
export function windOffset(
  worldS: number,
  worldU: number,
  worldH: number,
  stiffness: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  if (windOffsetWasm(worldS, worldU, worldH, stiffness, phase, wind, out)) return out;
  return windOffsetTs(worldS, worldU, worldH, stiffness, phase, wind, out);
}

/** Pure TypeScript reference mirror of `windTreeDisplacement` in `wind.wgsl`. */
export function windTreeDisplacementTs(
  worldS: number,
  worldU: number,
  localX: number,
  localY: number,
  localZ: number,
  swayWeight: number,
  isLeaf: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const sway = clamp(swayWeight, 0, 1);
  if (sway <= 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const bend = sway * Math.sqrt(sway);
  windAtTs(worldS, worldU, wind, windScratch);
  windOffsetFromSample(worldS, worldU, localZ, bend, phase, wind, windScratch, out);
  const leafMask = clamp(isLeaf, 0, 1);
  if (leafMask <= 0) return out;
  const speed = Math.hypot(windScratch[0], windScratch[1]);
  if (!Number.isFinite(speed) || (speed < 1e-4 && windScratch[2] <= 0)) return out;
  const t = safeFinite(wind[3]);
  const meanSpeed = Math.min(Math.hypot(safeFinite(wind[0]), safeFinite(wind[1])), 16);
  const fFreq = 4.1 + 0.35 * meanSpeed;
  const safePhase = safeFinite(phase);
  const lx = safeFinite(localX);
  const ly = safeFinite(localY);
  const lz = safeFinite(localZ);
  const localArg = safePhase * 2.7 + lx * 1.9 + ly * 2.3 + lz * 1.3;
  const fAngleX = wrapPeriod(t * fFreq, WIND_TAU, INV_WIND_TAU) + localArg;
  const fAngleY = wrapPeriod(t * (fFreq * 1.13), WIND_TAU, INV_WIND_TAU) + localArg * 1.13 + 0.7;
  const fAngleZ = wrapPeriod(t * (fFreq * 0.79), WIND_TAU, INV_WIND_TAU) + localArg * 0.79;
  const fAmp = (0.018 + 0.052 * windScratch[2] + 0.004 * Math.min(speed, 16)) * sway * leafMask;
  if (Number.isFinite(fAngleX)) out[0] += Math.sin(fAngleX) * fAmp;
  if (Number.isFinite(fAngleY)) out[1] += Math.cos(fAngleY) * fAmp * 0.8;
  if (Number.isFinite(fAngleZ)) out[2] += Math.sin(fAngleZ) * fAmp * 0.35;
  return out;
}

/** WASM-accelerated mirror of `windTreeDisplacement` in `wind.wgsl` with automatic TS fallback. */
export function windTreeDisplacement(
  worldS: number,
  worldU: number,
  localX: number,
  localY: number,
  localZ: number,
  swayWeight: number,
  isLeaf: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  if (
    windTreeDisplacementWasm(
      worldS,
      worldU,
      localX,
      localY,
      localZ,
      swayWeight,
      isLeaf,
      phase,
      wind,
      out,
    )
  ) {
    return out;
  }
  return windTreeDisplacementTs(
    worldS,
    worldU,
    localX,
    localY,
    localZ,
    swayWeight,
    isLeaf,
    phase,
    wind,
    out,
  );
}

/** Pure TypeScript mirror of `windBladeDisplacement` in `wind.wgsl`. */
export function windBladeDisplacement(
  worldS: number,
  worldU: number,
  bladeHeightM: number,
  verticalFrac: number,
  flexibility: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const lv = clamp(verticalFrac, 0, 1);
  const flex = clamp(flexibility, 0, 1) * lv * lv;
  if (flex <= 0 || !Number.isFinite(bladeHeightM) || bladeHeightM <= 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  windOffset(worldS, worldU, lv * bladeHeightM, 1 - flex, phase, wind, out);
  const scaleH = Math.min(bladeHeightM * 0.85, 1.4);
  const rx = out[0];
  const ry = out[1];
  const r2 = rx * rx + ry * ry;
  if (!Number.isFinite(r2) || r2 === 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  out[0] = rx * scaleH;
  out[1] = ry * scaleH;
  out[2] = -Math.min(r2 * scaleH * 0.32, lv * bladeHeightM * 0.38);
  return out;
}
