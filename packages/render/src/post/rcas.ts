// FidelityFX-style 5-tap RCAS contrast-adaptive sharpening helpers (#5376, #5374, Prototype #3A).
// Runs in reversible Karis tone-compressed [0, 1) domain matching `applyRcasHdr` in tonemap.wgsl
// so upscaled dynamic-resolution edges recover crisp micro-contrast without HDR dark ringing.
import type { Rgb } from '@arcward/core';

/** Maximum negative RCAS filter lobe weight (`3 / 16`), guaranteeing denominator `>= 0.25`. */
export const RCAS_LOBE_LIMIT = 0.1875;

const MAX_FP16 = 65504;

export function clampRcasSharpness(sharpness: number | undefined): number {
  if (typeof sharpness !== 'number' || !Number.isFinite(sharpness)) return 0;
  return Math.min(1, Math.max(0, sharpness));
}

export function safeDestroyResource(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

export function grainHashCpu(x: number, y: number): number {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

export function linearToSrgbChannel(c: number): number {
  const x = Math.min(1, Math.max(0, c));
  return x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
}

export function srgbToLinearChannel(c: number): number {
  const x = Math.min(1, Math.max(0, c));
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function sanitizeHdrRgb(c: Rgb): [number, number, number] {
  const r = Number.isFinite(c[0]) ? Math.min(MAX_FP16, Math.max(0, c[0])) : 0;
  const g = Number.isFinite(c[1]) ? Math.min(MAX_FP16, Math.max(0, c[1])) : 0;
  const b = Number.isFinite(c[2]) ? Math.min(MAX_FP16, Math.max(0, c[2])) : 0;
  return [r, g, b];
}

/** Reversible Karis compression mapping linear HDR `[0, inf)` into `[0, 1)`. */
export function karisToneFwdRgb(c: Rgb): [number, number, number] {
  const [r, g, b] = sanitizeHdrRgb(c);
  const den = 1 + Math.max(r, g, b);
  return [r / den, g / den, b / den];
}

/** Exact inverse of `karisToneFwdRgb`. */
export function karisToneInvRgb(k: Rgb): [number, number, number] {
  const r = Math.min(0.99998, Math.max(0, k[0]));
  const g = Math.min(0.99998, Math.max(0, k[1]));
  const b = Math.min(0.99998, Math.max(0, k[2]));
  const invDen = Math.max(1 - Math.max(r, g, b), 1 / MAX_FP16);
  return [
    Math.min(MAX_FP16, r / invDen),
    Math.min(MAX_FP16, g / invDen),
    Math.min(MAX_FP16, b / invDen),
  ];
}

/**
 * Pure TypeScript reference of `applyRcasHdr` in `packages/render/src/post/tonemap.wgsl`.
 * Returns `center` untouched when `sharpness <= 0`.
 */
export function applyRcasSample5Tap(
  center: Rgb,
  north: Rgb,
  south: Rgb,
  west: Rgb,
  east: Rgb,
  sharpness: number,
): [number, number, number] {
  const s = clampRcasSharpness(sharpness);
  if (s <= 0) return sanitizeHdrRgb(center);

  const cK = karisToneFwdRgb(center);
  const nK = karisToneFwdRgb(north);
  const sK = karisToneFwdRgb(south);
  const wK = karisToneFwdRgb(west);
  const eK = karisToneFwdRgb(east);

  let lobe = -RCAS_LOBE_LIMIT;
  const candLobes: number[] = [];
  for (let ch = 0; ch < 3; ch++) {
    const nV = nK[ch] ?? 0;
    const sV = sK[ch] ?? 0;
    const wV = wK[ch] ?? 0;
    const eV = eK[ch] ?? 0;
    const cV = cK[ch] ?? 0;
    const mn4 = Math.min(nV, sV, wV, eV);
    const mx4 = Math.max(nV, sV, wV, eV);
    const mn = Math.min(cV, mn4);
    const mx = Math.max(cV, mx4);
    const hitMin = mn / Math.max(4 * mx4, 1e-5);
    const hitMax = (1 - mx) / Math.max(4 - 4 * mn4, 1e-5);
    candLobes.push(Math.max(-hitMin, -hitMax));
  }
  lobe =
    Math.min(
      0,
      Math.max(-RCAS_LOBE_LIMIT, Math.max(candLobes[0] ?? 0, candLobes[1] ?? 0, candLobes[2] ?? 0)),
    ) * s;
  const norm = Math.max(1 + 4 * lobe, 0.25);

  const outK: [number, number, number] = [
    Math.min(0.99998, Math.max(0, (cK[0] + lobe * (nK[0] + sK[0] + wK[0] + eK[0])) / norm)),
    Math.min(0.99998, Math.max(0, (cK[1] + lobe * (nK[1] + sK[1] + wK[1] + eK[1])) / norm)),
    Math.min(0.99998, Math.max(0, (cK[2] + lobe * (nK[2] + sK[2] + wK[2] + eK[2])) / norm)),
  ];
  return karisToneInvRgb(outK);
}
