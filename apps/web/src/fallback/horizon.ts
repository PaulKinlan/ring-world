// Pure-CPU Ringworld panoramic horizon, overhead arch ribbon, RingSpec summary, and nearby
// landmarks model for Non-WebGPU Interactive Preview & Acoustic Postcard Mode (Lens 3 #4).
import { type Feature, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample, dayFractionAt, lightAtInto, timeForDayFraction } from '@arcward/light';
import { featuresNear, type RingContext, ringContext, sampleCoarse } from '@arcward/worldgen';

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface PreviewArchPoint {
  /** Normalized horizontal angle offset across the panorama in `[-1, 1]`. */
  readonly t: number;
  /** Arch elevation fraction in `[0, 1]` (`0` = horizon, `1` = zenith). */
  readonly elevation: number;
  /** Angular width of the arch ribbon in `[0, 1]`. */
  readonly widthNorm: number;
  readonly color: RgbColor;
  /** Sunlit factor in `[0, 1]` along that distant ring segment. */
  readonly sunlit: number;
}

export interface PreviewHorizonSample {
  /** Normalized x across viewport `[0, 1]`. */
  readonly x: number;
  /** Terrain elevation in metres relative to viewer altitude. */
  readonly relHeightM: number;
  readonly water: boolean;
  readonly color: RgbColor;
}

export interface PreviewLandmark {
  readonly id: string;
  readonly kind: string;
  readonly distKm: number;
  readonly bearingDeg: number;
  readonly relAngleDeg: number;
  readonly elevM: number;
}

export interface PreviewRingSummary {
  readonly name: string;
  readonly ringClass: string;
  readonly radiusKm: number;
  readonly circumferenceKm: number;
  readonly widthKm: number;
  readonly gravityG: number;
  readonly starClass: string;
  readonly lightKind: string;
  readonly atmosphereLabel: string;
  readonly oceanPct: number;
  readonly condition: string;
  readonly dayFraction: number;
  readonly sunVisible: number;
}

export interface PreviewSkyPalette {
  readonly zenith: RgbColor;
  readonly mid: RgbColor;
  readonly horizon: RgbColor;
  readonly starTint: RgbColor;
  readonly starVisibility: number;
}

export interface RingworldPreviewData {
  readonly summary: PreviewRingSummary;
  readonly sky: PreviewSkyPalette;
  readonly arch: readonly PreviewArchPoint[];
  readonly horizon: readonly PreviewHorizonSample[];
  readonly landmarks: readonly PreviewLandmark[];
  readonly azimuthDeg: number;
  readonly dayFraction: number;
  readonly webGpuGuidance: string;
}

export interface BuildPreviewOptions {
  readonly dayFraction?: number;
  readonly azimuthDeg?: number;
  readonly pos?: RingPos;
  readonly archSamples?: number;
  readonly horizonSamples?: number;
  readonly ctx?: RingContext | null;
  readonly userAgent?: string;
}

const lightScratch = createLightSample();
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

const previewCtxCache = new WeakMap<RingSpec, RingContext>();
const previewFeatureCache = new WeakMap<RingSpec, { key: string; features: readonly Feature[] }>();

function cachedRingContext(spec: RingSpec | null): RingContext | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  let ctx = previewCtxCache.get(spec);
  if (ctx) return ctx;
  try {
    ctx = ringContext(spec);
    previewCtxCache.set(spec, ctx);
    return ctx;
  } catch {
    return null;
  }
}

function cachedNearbyFeatures(
  spec: RingSpec,
  ctx: RingContext,
  pos: Readonly<RingPos>,
  radiusM: number,
): readonly Feature[] {
  const key = `${Math.round(pos.ts0)}:${Math.round(pos.s / 64)}:${Math.round(pos.u / 64)}:${Math.round(radiusM)}`;
  const hit = previewFeatureCache.get(spec);
  if (hit && hit.key === key) return hit.features;
  try {
    const queried = featuresNear(ctx, pos as RingPos, radiusM);
    const list = Array.isArray(queried) ? queried : [];
    previewFeatureCache.set(spec, { key, features: list });
    return list;
  } catch {
    return [];
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = clamp01(t);
  return {
    r: Math.round(lerp(a.r, b.r, k)),
    g: Math.round(lerp(a.g, b.g, k)),
    b: Math.round(lerp(a.b, b.b, k)),
  };
}

function starTintForClass(starClass: string): RgbColor {
  switch (starClass) {
    case 'white':
    case 'F':
      return { r: 235, g: 244, b: 255 };
    case 'yellow':
    case 'G':
      return { r: 255, g: 247, b: 224 };
    case 'orange':
    case 'K':
      return { r: 255, g: 214, b: 162 };
    case 'red':
    case 'M':
      return { r: 255, g: 164, b: 122 };
    case 'binary':
      return { r: 245, g: 238, b: 255 };
    default:
      return { r: 255, g: 242, b: 215 };
  }
}

function computeSkyPalette(
  spec: RingSpec,
  sunVisible: number,
  dayFraction: number,
): PreviewSkyPalette {
  const atmoDensity = Number.isFinite(spec.atmosphere?.density)
    ? clamp01(spec.atmosphere.density)
    : 1;
  const starTint = starTintForClass(spec.star?.starClass ?? 'yellow');

  if (atmoDensity <= 0.02) {
    return {
      zenith: { r: 4, g: 6, b: 14 },
      mid: { r: 8, g: 12, b: 24 },
      horizon: { r: 18, g: 24, b: 42 },
      starTint,
      starVisibility: 1,
    };
  }

  const sun = clamp01(sunVisible);
  // Dawn/dusk warmth peaks cleanly in the penumbra (`4 * sun * (1 - sun)`).
  const twilight = 4 * sun * (1 - sun);
  const nightZenith: RgbColor = { r: 7, g: 12, b: 28 };
  const nightMid: RgbColor = { r: 14, g: 22, b: 46 };
  const nightHorizon: RgbColor = { r: 24, g: 36, b: 64 };

  const dayZenith: RgbColor = { r: 30, g: 82, b: 168 };
  const dayMid: RgbColor = { r: 84, g: 148, b: 216 };
  const dayHorizon: RgbColor = { r: 180, g: 214, b: 238 };

  const duskHorizon: RgbColor = {
    r: Math.min(255, Math.round(lerp(220, starTint.r, 0.5))),
    g: Math.round(lerp(110, starTint.g * 0.72, 0.5)),
    b: Math.round(lerp(82, starTint.b * 0.55, 0.4)),
  };

  let zenith = lerpRgb(nightZenith, dayZenith, sun);
  let mid = lerpRgb(nightMid, dayMid, sun);
  let horizon = lerpRgb(nightHorizon, dayHorizon, sun);
  horizon = lerpRgb(horizon, duskHorizon, twilight * 0.85);
  mid = lerpRgb(mid, duskHorizon, twilight * 0.3);

  // Thin-atmosphere rings darken zenith toward space.
  const thinBoost = 1 - Math.min(1, atmoDensity);
  if (thinBoost > 0.05) {
    zenith = lerpRgb(zenith, { r: 5, g: 8, b: 18 }, thinBoost * 0.75);
    mid = lerpRgb(mid, { r: 12, g: 20, b: 40 }, thinBoost * 0.5);
  }

  const starVisibility = clamp01(
    1 -
      sun * 0.92 * Math.min(1, atmoDensity + 0.1) +
      (dayFraction < 0.2 || dayFraction > 0.8 ? 0.1 : 0),
  );
  return { zenith, mid, horizon, starTint, starVisibility };
}

/** Returns concise, non-alarmist browser guidance tailored to the visitor's platform. */
export function buildWebGpuGuidance(userAgent = ''): string {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return 'Preview mode (no WebGPU on this device). Open this link in Safari 26+ or desktop Chrome/Edge for the full real-time 3D Ringworld.';
  }
  if (/Firefox/i.test(ua)) {
    return 'Preview mode (WebGPU disabled in this Firefox profile). Open in Chrome, Edge, or Firefox Nightly with WebGPU enabled for the full 3D world.';
  }
  if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua)) {
    return 'Preview mode (WebGPU unavailable in this Safari version). Update Safari or open this link in Chrome/Edge for the full 3D Ringworld.';
  }
  return 'Interactive Ringworld Preview (pure CPU + Web Audio — zero WebGPU required). Open on a WebGPU-capable Chrome, Edge, or Safari browser for full real-time 3D exploration.';
}

function formatAtmosphereLabel(spec: RingSpec): string {
  const d = spec.atmosphere?.density;
  if (!Number.isFinite(d) || d <= 0.02) return 'Vacuum';
  if (d < 0.35) return `Thin (${(d * 100).toFixed(0)}%)`;
  if (d <= 1.35) return `Breathable (${d.toFixed(2)} atm)`;
  return `Dense (${d.toFixed(2)} atm)`;
}

function normZero(n: number): number {
  return n === 0 ? 0 : n;
}

/** Overflow-safe absolute arc position wrapped into `[0, circumferenceM)`. */
export function wrapPreviewAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  if (Math.abs(ts0) <= 1e13 && Math.abs(s) <= 1e15) {
    const direct = ts0 * TILE_BASE_M + s;
    if (Number.isFinite(direct)) return normZero(floorMod(direct, circumferenceM));
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const baseMod =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 && Number.isInteger(tilesPerRing)
      ? floorMod(floorMod(ts0, tilesPerRing) * TILE_BASE_M, circumferenceM)
      : floorMod(floorMod(ts0, circumferenceM) * TILE_BASE_M, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const combined = baseMod + sMod;
  return Number.isFinite(combined) ? normZero(floorMod(combined, circumferenceM)) : 0;
}

function safePreviewDeltaS(
  from: Readonly<RingPos>,
  to: Readonly<RingPos>,
  circumferenceM: number,
): number {
  const fromS = wrapPreviewAbsS(from, circumferenceM);
  const toS = wrapPreviewAbsS(to, circumferenceM);
  let delta = floorMod(toS - fromS, circumferenceM);
  if (delta > circumferenceM * 0.5) delta -= circumferenceM;
  return normZero(delta);
}

/**
 * Computes a complete deterministic non-WebGPU Ringworld preview model from `spec`,
 * sampling the real overhead arch (`sampleCoarse`), foreground terrain horizon, live
 * lighting/sky palette, and nearby notable landmarks (`featuresNear`).
 */
export function buildPreviewData(
  spec: RingSpec,
  opts: BuildPreviewOptions = {},
): RingworldPreviewData {
  const safeSpec =
    spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : ({} as RingSpec);
  const safeOpts: BuildPreviewOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const C =
    typeof safeSpec.circumferenceM === 'number' &&
    Number.isFinite(safeSpec.circumferenceM) &&
    safeSpec.circumferenceM > 0
      ? safeSpec.circumferenceM
      : 1e7;
  const W =
    typeof safeSpec.widthM === 'number' && Number.isFinite(safeSpec.widthM) && safeSpec.widthM > 0
      ? safeSpec.widthM
      : 1e5;
  const R =
    typeof safeSpec.radiusM === 'number' &&
    Number.isFinite(safeSpec.radiusM) &&
    safeSpec.radiusM > 0
      ? safeSpec.radiusM
      : C / (2 * Math.PI);

  const azimuthDeg =
    typeof safeOpts.azimuthDeg === 'number' && Number.isFinite(safeOpts.azimuthDeg)
      ? normZero(floorMod(safeOpts.azimuthDeg, 360))
      : 0;
  const rawPos = safeOpts.pos;
  const pos: RingPos =
    rawPos &&
    typeof rawPos === 'object' &&
    !Array.isArray(rawPos) &&
    typeof rawPos.ts0 === 'number' &&
    typeof rawPos.s === 'number' &&
    typeof rawPos.u === 'number' &&
    typeof rawPos.h === 'number' &&
    Number.isFinite(rawPos.ts0) &&
    Number.isFinite(rawPos.s) &&
    Number.isFinite(rawPos.u) &&
    Number.isFinite(rawPos.h)
      ? rawPos
      : { ts0: 12, s: 16, u: 0, h: 120 };

  const absS = wrapPreviewAbsS(pos, C);
  const viewerSNorm = floorMod(absS / C, 1);
  const viewerUNorm = Math.max(-0.95, Math.min(0.95, pos.u / (W * 0.5)));

  let dayFraction =
    typeof safeOpts.dayFraction === 'number' && Number.isFinite(safeOpts.dayFraction)
      ? normZero(floorMod(safeOpts.dayFraction, 1))
      : 0.38;
  let sunVisible = 0.85;
  try {
    const timeS = timeForDayFraction(safeSpec, absS, dayFraction);
    if (Number.isFinite(timeS)) {
      const df = dayFractionAt(safeSpec, absS, timeS);
      if (Number.isFinite(df)) dayFraction = normZero(floorMod(df, 1));
      lightAtInto(safeSpec, absS, pos.u, timeS, lightScratch);
      if (Number.isFinite(lightScratch.sunVisible)) sunVisible = clamp01(lightScratch.sunVisible);
    }
  } catch {
    // Fall back gracefully if spec.light is partial.
  }

  const ctx: RingContext | null =
    safeOpts.ctx !== undefined ? safeOpts.ctx : cachedRingContext(safeSpec);

  const rawArchSamples =
    typeof safeOpts.archSamples === 'number' && Number.isFinite(safeOpts.archSamples)
      ? safeOpts.archSamples
      : 64;
  const archCount = Math.max(16, Math.min(128, Math.floor(rawArchSamples)));
  const arch: PreviewArchPoint[] = [];
  for (let i = 0; i < archCount; i++) {
    const u01 = i / (archCount - 1);
    const t = u01 * 2 - 1; // [-1, 1] across arch span
    const elevation = Math.max(0, Math.cos(t * Math.PI * 0.48));
    // Far side of ring at t = 0 sits half a circumference away (`viewerSNorm + 0.5`).
    const sNorm = floorMod(viewerSNorm + 0.5 + t * 0.42, 1);
    let r = 82;
    let g = 128;
    let b = 158;
    if (ctx) {
      try {
        const coarse = sampleCoarse(ctx, sNorm, viewerUNorm * 0.5);
        r = Math.round(clamp01(coarse.albedo[0]) * 255);
        g = Math.round(clamp01(coarse.albedo[1]) * 255);
        b = Math.round(clamp01(coarse.albedo[2]) * 255);
      } catch {
        // Keep fallback ocean-blue tint.
      }
    }
    // Alternate shadow-square twilight bands along the distant arch.
    const bandPhase = Math.cos((sNorm * 8 + dayFraction) * Math.PI * 2);
    const sunlit = clamp01(0.35 + 0.65 * Math.max(0, bandPhase * 0.5 + 0.5));
    const widthNorm = 0.25 + 0.75 * (1 - elevation * 0.65);
    arch.push({ t, elevation, widthNorm, color: { r, g, b }, sunlit });
  }

  const rawHorizonSamples =
    typeof safeOpts.horizonSamples === 'number' && Number.isFinite(safeOpts.horizonSamples)
      ? safeOpts.horizonSamples
      : 96;
  const horizonCount = Math.max(24, Math.min(256, Math.floor(rawHorizonSamples)));
  const horizon: PreviewHorizonSample[] = [];
  const sampleDistM = Math.min(24_000, Math.max(2_500, W * 0.04));
  const baseH = ctx
    ? (() => {
        try {
          return sampleCoarse(ctx, viewerSNorm, viewerUNorm).heightM;
        } catch {
          return 0;
        }
      })()
    : 0;

  const fovDeg = 110;
  for (let i = 0; i < horizonCount; i++) {
    const x = i / (horizonCount - 1);
    const angRad = (azimuthDeg + (x - 0.5) * fovDeg) * DEG_TO_RAD;
    const dsM = Math.cos(angRad) * sampleDistM;
    const duM = Math.sin(angRad) * sampleDistM;
    const sNorm = floorMod((absS + dsM) / C, 1);
    const uNorm = Math.max(-0.98, Math.min(0.98, (pos.u + duM) / (W * 0.5)));
    let relHeightM = 0;
    let water = false;
    let color: RgbColor = { r: 74, g: 112, b: 68 };
    if (ctx) {
      try {
        const coarse = sampleCoarse(ctx, sNorm, uNorm);
        relHeightM = Number.isFinite(coarse.heightM) ? coarse.heightM - baseH : 0;
        water = Boolean(coarse.water);
        color = {
          r: Math.round(clamp01(coarse.albedo[0]) * 255),
          g: Math.round(clamp01(coarse.albedo[1]) * 255),
          b: Math.round(clamp01(coarse.albedo[2]) * 255),
        };
      } catch {
        // Keep default hill sample.
      }
    }
    horizon.push({ x, relHeightM, water, color });
  }

  const landmarks: PreviewLandmark[] = [];
  if (ctx) {
    const queryRadiusM = Math.min(16_000, Math.max(4_000, W * 0.05));
    const feats = cachedNearbyFeatures(safeSpec, ctx, pos, queryRadiusM);
    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      if (!f?.pos) continue;
      const ds = safePreviewDeltaS(pos, f.pos, C);
      const du = f.pos.u - pos.u;
      const distSq = ds * ds + du * du;
      const distM = Number.isFinite(distSq) ? Math.sqrt(distSq) : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(distM)) continue;
      const bearingDeg = normZero(floorMod(Math.atan2(du, ds) * RAD_TO_DEG, 360));
      let rel = (bearingDeg - azimuthDeg) % 360;
      if (rel <= -180) rel += 360;
      if (rel > 180) rel -= 360;
      landmarks.push({
        id: `${f.kind}:${f.id}`,
        kind: f.kind,
        distKm: normZero(Math.round((distM / 1_000) * 10) / 10),
        bearingDeg: normZero(Math.round(bearingDeg * 10) / 10),
        relAngleDeg: normZero(Math.round(rel * 10) / 10),
        elevM: Number.isFinite(f.pos.h) ? normZero(Math.round(f.pos.h)) : 0,
      });
    }
    landmarks.sort((a, b) => a.distKm - b.distKm || a.id.localeCompare(b.id));
    if (landmarks.length > 6) landmarks.length = 6;
  }

  const summary: PreviewRingSummary = {
    name: typeof safeSpec.name === 'string' && safeSpec.name ? safeSpec.name : 'Unnamed Ring',
    ringClass: typeof safeSpec.ringClass === 'string' ? safeSpec.ringClass : 'ring',
    radiusKm: Math.round(R / 1_000),
    circumferenceKm: Math.round(C / 1_000),
    widthKm: Math.round(W / 1_000),
    gravityG:
      typeof safeSpec.gravityG === 'number' && Number.isFinite(safeSpec.gravityG)
        ? Math.round(safeSpec.gravityG * 100) / 100
        : 1,
    starClass: safeSpec.star?.starClass ?? 'G',
    lightKind: safeSpec.light?.kind ?? 'squares',
    atmosphereLabel: formatAtmosphereLabel(safeSpec),
    oceanPct:
      typeof safeSpec.oceanFraction === 'number' && Number.isFinite(safeSpec.oceanFraction)
        ? Math.round(clamp01(safeSpec.oceanFraction) * 100)
        : 50,
    condition: typeof safeSpec.condition === 'string' ? safeSpec.condition : 'pristine',
    dayFraction: normZero(Math.round(dayFraction * 1_000) / 1_000),
    sunVisible: normZero(Math.round(sunVisible * 100) / 100),
  };

  return {
    summary,
    sky: computeSkyPalette(safeSpec, sunVisible, dayFraction),
    arch,
    horizon,
    landmarks,
    azimuthDeg: normZero(Math.round(azimuthDeg * 10) / 10),
    dayFraction: summary.dayFraction,
    webGpuGuidance: buildWebGpuGuidance(safeOpts.userAgent),
  };
}
