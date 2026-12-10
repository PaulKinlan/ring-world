// TypeScript loader and pure CPU reference mirrors for `foliage.wgsl` (#162).
import { composeWgsl } from '../wgsl/compose.ts';
import foliageWgslRaw from './foliage.wgsl?raw';
import { type Vec3Tuple, WIND_WGSL } from './wind.ts';

/** Raw WGSL source providing `foliageClumpDetail`, `shadeFoliage`, and `farForestTerrainColor`. */
export const FOLIAGE_WGSL: string = foliageWgslRaw;

export const FOLIAGE_F16_ALIASES_F32 = 'alias fl16 = f32;\nalias fl16v3 = vec3<f32>;';
export const FOLIAGE_F16_ALIASES_F16 = 'alias fl16 = f16;\nalias fl16v3 = vec3<f16>;';

const SHADE_FOLIAGE_F32_SNIPPET = [
  '  let safeAlb = foliageSafeNonNeg3(albedo);',
  '  let ndotl = dot(N, L);',
  '  let clampNdotl = max(ndotl, 0.0);',
  '',
  '  // Soft wrap diffuse contribution around the foliage terminator beyond clamped Lambertian.',
  '  let wrapDiffuse = max(ndotl + 0.48, 0.0) * (1.0 / 1.48);',
  '  let wrapLift = max(wrapDiffuse - clampNdotl, 0.0) * (0.58 * trans);',
  '',
  '  // Normal-distorted forward subsurface peak (into-the-star glow) without forming L + N*0.35 in 3D:',
  '  // since |L|=1 and |N|=1, |L + 0.35*N|^2 == 1.1225 + 0.7 * dot(N, L) >= 0.4225.',
  '  let vDotL = dot(V, L);',
  '  let vNegDotB = -(vDotL + 0.35 * curNdotv);',
  '  var backTerm = 0.0;',
  '  if (vNegDotB > 0.0) {',
  '    let vDotBack = min(vNegDotB * inverseSqrt(max(1.1225 + 0.7 * ndotl, 1e-10)), 1.0);',
  '    backTerm = vDotBack * (vDotBack * vDotBack * 1.45 + sqrt(vDotBack) * 0.22);',
  '  }',
  '  let revWrap = max(0.40 - ndotl, 0.0) * (1.0 / 1.40);',
  '  let transColor = foliageTransmissionTint(safeAlb);',
  '  // Thin backlit fringes pick up the brightest glow; dense canopies keep grounded shadow masses.',
  '  let transAmount = trans * (0.45 + 0.55 * trans);',
  '  let scatter = transColor * ((backTerm + revWrap * 0.34) * transAmount);',
  '',
  '  // Subtle grazing waxy cuticle highlight on lit foliage faces using |L + V|^2 == 2 + 2 * dot(V, L).',
  '  var sheen = 0.0;',
  '  if (ndotl > -0.08) {',
  '    let hLen2 = 2.0 + 2.0 * vDotL;',
  '    let nDotHVec = ndotl + curNdotv;',
  '    if (hLen2 <= 1e-10 || nDotHVec > 0.0) {',
  '      let ndoth = select(1.0, min(nDotHVec * inverseSqrt(max(hLen2, 1e-10)), 1.0), hLen2 > 1e-10);',
  '      let h2 = ndoth * ndoth;',
  '      let h4 = h2 * h2;',
  '      let h16 = h4 * h4 * h4 * h4;',
  '      let omv = 1.0 - clamp(curNdotv, 0.0, 1.0);',
  '      let fresnel = omv * omv * omv;',
  '      let sheenMask = smoothstep(-0.08, 0.28, ndotl) * (0.35 + 0.65 * fresnel);',
  '      sheen = h16 * 0.08 * trans * sheenMask;',
  '    }',
  '  }',
  '',
  '  let added = foliageSafeNonNeg3(',
  '    (safeAlb * wrapLift + scatter + vec3<f32>(sheen)) * (safeSun * (vis * (2.2 * FOLIAGE_INV_PI))),',
  '  );',
].join('\n');

const SHADE_FOLIAGE_F16_SNIPPET = [
  '  let safeAlb = foliageSafeNonNeg3(albedo);',
  '  let safeAlbH = fl16v3(min(safeAlb, vec3<f32>(16384.0)));',
  '  let Lh = fl16v3(L);',
  '  let Vh = fl16v3(V);',
  '  let transH = fl16(trans);',
  '  let curNdotvH = fl16(curNdotv);',
  '  let ndotl = dot(N, L);',
  '  let ndotlH = fl16(ndotl);',
  '  let clampNdotl = max(ndotlH, fl16(0.0));',
  '  let wrapDiffuse = max(ndotlH + fl16(0.48), fl16(0.0)) * fl16(1.0 / 1.48);',
  '  let wrapLift = max(wrapDiffuse - clampNdotl, fl16(0.0)) * (fl16(0.58) * transH);',
  '  let vDotLH = dot(Vh, Lh);',
  '  let vNegDotB = -(vDotLH + fl16(0.35) * curNdotvH);',
  '  var backTerm = fl16(0.0);',
  '  if (vNegDotB > fl16(0.0)) {',
  '    let vDotBack = fl16(min(f32(vNegDotB) * inverseSqrt(max(1.1225 + 0.7 * ndotl, 1e-10)), 1.0));',
  '    backTerm = vDotBack * (vDotBack * vDotBack * fl16(1.45) + sqrt(vDotBack) * fl16(0.22));',
  '  }',
  '  let revWrap = max(fl16(0.40) - ndotlH, fl16(0.0)) * fl16(1.0 / 1.40);',
  '  let transColorH = fl16v3(min(foliageTransmissionTint(safeAlb), vec3<f32>(16384.0)));',
  '  let transAmount = transH * (fl16(0.45) + fl16(0.55) * transH);',
  '  let scatter = transColorH * ((backTerm + revWrap * fl16(0.34)) * transAmount);',
  '  var sheen = fl16(0.0);',
  '  if (ndotlH > fl16(-0.08)) {',
  '    let hLen2 = 2.0 + 2.0 * f32(vDotLH);',
  '    let nDotHVec = ndotl + curNdotv;',
  '    if (hLen2 <= 1e-10 || nDotHVec > 0.0) {',
  '      let ndoth = fl16(select(1.0, min(nDotHVec * inverseSqrt(max(hLen2, 1e-10)), 1.0), hLen2 > 1e-10));',
  '      let h2 = ndoth * ndoth;',
  '      let h4 = h2 * h2;',
  '      let h8 = h4 * h4;',
  '      let h16 = h8 * h8;',
  '      let omv = fl16(1.0) - clamp(curNdotvH, fl16(0.0), fl16(1.0));',
  '      let fresnel = omv * omv * omv;',
  '      let sheenMask = fl16(smoothstep(-0.08, 0.28, ndotl)) * (fl16(0.35) + fl16(0.65) * fresnel);',
  '      sheen = h16 * fl16(0.08) * transH * sheenMask;',
  '    }',
  '  }',
  '  let litCore = vec3<f32>(safeAlbH * wrapLift + scatter + fl16v3(sheen));',
  '  let added = foliageSafeNonNeg3(litCore * (safeSun * (vis * (2.2 * FOLIAGE_INV_PI))));',
].join('\n');

/**
 * Returns the `foliage.wgsl` snippet configured for `f16` (when caller module includes `enable f16;`)
 * or `f32` fallback when `shader-f16` is unavailable.
 */
export function buildFoliageWgsl(useF16: boolean): string {
  if (!useF16) return FOLIAGE_WGSL;
  return FOLIAGE_WGSL.replace(FOLIAGE_F16_ALIASES_F32, FOLIAGE_F16_ALIASES_F16).replace(
    SHADE_FOLIAGE_F32_SNIPPET,
    SHADE_FOLIAGE_F16_SNIPPET,
  );
}

/** Prebuilt `shader-f16` foliage WGSL snippet (for modules that declare `enable f16;`). */
export const FOLIAGE_F16_WGSL: string = buildFoliageWgsl(true);

/** Combined wind + foliage WGSL snippet deduplicated via `composeWgsl`. */
export const VEGETATION_LOOK_WGSL: string = composeWgsl(WIND_WGSL, FOLIAGE_WGSL);

/** Builds the combined wind + foliage WGSL module with optional `enable f16;` + `fl16`/`fl16v3` aliases. */
export function buildVegetationLookWgsl(useF16: boolean): string {
  if (!useF16) return VEGETATION_LOOK_WGSL;
  return `enable f16;\n${composeWgsl(WIND_WGSL, FOLIAGE_F16_WGSL)}`;
}

/** Prebuilt `shader-f16` combined wind + foliage WGSL module. */
export const VEGETATION_LOOK_F16_WGSL: string = buildVegetationLookWgsl(true);

/** Default distance (m) where terrain begins taking on far-forest macro canopy colour. */
export const DEFAULT_IMPOSTOR_FADE_START_M = 1800;
/** Default distance (m) where tree impostors finish fading out into terrain forest tint. */
export const DEFAULT_IMPOSTOR_FADE_END_M = 3000;

const INV_PI = 1 / Math.PI;
const CLUMP_PERIOD = 64;
const INV_CLUMP_PERIOD = 1 / CLUMP_PERIOD;

export type ReadonlyVec3 = readonly [number, number, number];

export interface FoliageClumpResult {
  albedo: Vec3Tuple;
  normal: Vec3Tuple;
  clump: number;
  thickness: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function safeNonNeg(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  const span = edge1 - edge0;
  if (!(span > 0) || !Number.isFinite(span)) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function safeNormalize(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
): Vec3Tuple {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return [fx, fy, fz];
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-5) return [fx, fy, fz];
  const inv = 1 / len;
  const nx = x * inv;
  const ny = y * inv;
  const nz = z * inv;
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return [fx, fy, fz];
  return [nx, ny, nz];
}

function foliageHash3(ix: number, iy: number, iz: number): number {
  let h =
    (Math.imul(ix >>> 0, 0x27d4_eb2d) ^
      Math.imul(iy >>> 0, 0x1656_67b1) ^
      Math.imul(iz >>> 0, 0x9e37_79b9)) >>>
    0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x85eb_ca6b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0xc2b2_ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0x00ff_ffff) * (1 / 16_777_216);
}

function wrapCoord(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const w = v - Math.floor(v * INV_CLUMP_PERIOD) * CLUMP_PERIOD;
  return Number.isFinite(w) && w >= 0 && w < CLUMP_PERIOD ? w : 0;
}

function foliageNoise3(px: number, py: number, pz: number): number {
  const wx = wrapCoord(px);
  const wy = wrapCoord(py);
  const wz = wrapCoord(pz);
  const fx = Math.floor(wx);
  const fy = Math.floor(wy);
  const fz = Math.floor(wz);
  const tx = wx - fx;
  const ty = wy - fy;
  const tz = wz - fz;
  const ux = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const uy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const uz = tz * tz * tz * (tz * (tz * 6 - 15) + 10);
  const x0 = fx & 63;
  const y0 = fy & 63;
  const z0 = fz & 63;
  const x1 = (x0 + 1) & 63;
  const y1 = (y0 + 1) & 63;
  const z1 = (z0 + 1) & 63;

  const c000 = foliageHash3(x0, y0, z0);
  const c100 = foliageHash3(x1, y0, z0);
  const c010 = foliageHash3(x0, y1, z0);
  const c110 = foliageHash3(x1, y1, z0);
  const c001 = foliageHash3(x0, y0, z1);
  const c101 = foliageHash3(x1, y0, z1);
  const c011 = foliageHash3(x0, y1, z1);
  const c111 = foliageHash3(x1, y1, z1);

  const x00 = mix(c000, c100, ux);
  const x10 = mix(c010, c110, ux);
  const x01 = mix(c001, c101, ux);
  const x11 = mix(c011, c111, ux);
  return mix(mix(x00, x10, uy), mix(x01, x11, uy), uz);
}

function foliageClumpField(qx: number, qy: number, qz: number): number {
  return (
    foliageNoise3(qx, qy, qz) * 0.67 +
    foliageNoise3(qx * 2 + 13.7, qy * 2 + 29.1, qz * 2 + 7.3) * 0.33
  );
}

/** Pure TypeScript mirror of `foliageClumpDetail` in `foliage.wgsl`. */
export function foliageClumpDetail(
  baseAlbedo: ReadonlyVec3,
  worldNormal: ReadonlyVec3,
  detailPos: ReadonlyVec3,
  tint: number,
  baseThickness: number,
  distM: number,
): FoliageClumpResult {
  const nBase = safeNormalize(worldNormal[0], worldNormal[1], worldNormal[2], 0, 0, 1);
  const ar = safeNonNeg(baseAlbedo[0]);
  const ag = safeNonNeg(baseAlbedo[1]);
  const ab = safeNonNeg(baseAlbedo[2]);
  const clampedThick = clamp(baseThickness, 0, 1);
  if (!Number.isFinite(distM)) {
    return { albedo: [ar, ag, ab], normal: nBase, clump: 0.5, thickness: clampedThick };
  }
  const d = Math.max(distM, 0);
  const detailFade = 1 - smoothstep(45, 220, d);
  const microFade = 1 - smoothstep(14, 75, d);
  if (detailFade <= 0.001) {
    return { albedo: [ar, ag, ab], normal: nBase, clump: 0.5, thickness: clampedThick };
  }
  const qx = detailPos[0] * 0.85;
  const qy = detailPos[1] * 0.85;
  const qz = detailPos[2] * 0.85;
  const clump = foliageClumpField(qx, qy, qz);
  const micro = foliageNoise3(
    detailPos[0] * 3.4 + 3.1,
    detailPos[1] * 3.4 + 17.9,
    detailPos[2] * 3.4 + 23.3,
  );
  const eps = 0.25;
  const gx = foliageClumpField(qx + eps, qy, qz) - clump;
  const gy = foliageClumpField(qx, qy + eps, qz) - clump;
  const gz = foliageClumpField(qx, qy, qz + eps) - clump;
  const gradScale = (0.48 * detailFade) / eps;
  const normal = safeNormalize(
    nBase[0] - gx * gradScale,
    nBase[1] - gy * gradScale,
    nBase[2] - gz * gradScale,
    nBase[0],
    nBase[1],
    nBase[2],
  );
  const macroGain = mix(1, 0.64 + 0.72 * clump, detailFade);
  const microGain = mix(1, 0.86 + 0.28 * micro, microFade);
  const gain = macroGain * microGain;
  const tipMask = smoothstep(0.6, 0.84, clump) * detailFade * (0.24 + 0.14 * clamp(tint, 0, 1));
  const tr = Math.max(ar * 1.32 + 0.03, ar);
  const tg = Math.max(ag * 1.24 + 0.02, ag);
  const tb = Math.max(ab * 1.08 + 0.005, ab);
  const outR = mix(ar * gain, tr, tipMask);
  const outG = mix(ag * gain, tg, tipMask);
  const outB = mix(ab * gain, tb, tipMask);
  return {
    albedo: [
      Number.isFinite(outR) ? outR : ar,
      Number.isFinite(outG) ? outG : ag,
      Number.isFinite(outB) ? outB : ab,
    ],
    normal,
    clump,
    thickness: clamp(clampedThick + (0.5 - clump) * 0.42 * detailFade, 0, 1),
  };
}

function transmissionTint(ar: number, ag: number, ab: number): Vec3Tuple {
  const maxC = Math.max(ar, ag, ab);
  const scale = maxC > 1e100 ? maxC : 1;
  const invS = 1 / scale;
  const sr = ar * invS;
  const sg = ag * invS;
  const sb = ab * invS;
  const luma = Math.max(sr * 0.2126 + sg * 0.7152 + sb * 0.0722, 1e-4);
  const fr = mix(sr, Math.min((sr * sr) / luma, sr * 2.1), 0.42);
  const fg = mix(sg, Math.min((sg * sg) / luma, sg * 2.1), 0.42);
  const fb = mix(sb, Math.min((sb * sb) / luma, sb * 2.1), 0.42);
  const warmth = clamp((sr + sg * 0.8 - sb * 1.4) / Math.max(sr + sg + sb, 1e-4), 0, 1);
  const r = fr * mix(0.96, 1.14, warmth) * scale;
  const g = fg * mix(1.06, 0.92, warmth) * scale;
  const b = fb * mix(1.02, 0.56, warmth) * scale;
  return [Number.isFinite(r) ? r : ar, Number.isFinite(g) ? g : ag, Number.isFinite(b) ? b : ab];
}

/** Pure TypeScript mirror of `shadeFoliage` in `foliage.wgsl`. */
export function shadeFoliage(
  baseLit: ReadonlyVec3,
  albedo: ReadonlyVec3,
  normal: ReadonlyVec3,
  viewDir: ReadonlyVec3,
  sunDir: ReadonlyVec3,
  sunColor: ReadonlyVec3,
  thickness: number,
  shadow: number,
): Vec3Tuple {
  const br = safeNonNeg(baseLit[0]);
  const bg = safeNonNeg(baseLit[1]);
  const bb = safeNonNeg(baseLit[2]);
  const trans = Number.isFinite(thickness) ? 1 - clamp(thickness, 0, 1) : 0;
  const vis = clamp(shadow, 0, 1);
  const sr = safeNonNeg(sunColor[0]);
  const sg = safeNonNeg(sunColor[1]);
  const sb = safeNonNeg(sunColor[2]);
  if (trans <= 0 || vis <= 0 || Math.hypot(sr, sg, sb) <= 1e-6) {
    return [br, bg, bb];
  }
  const V = safeNormalize(viewDir[0], viewDir[1], viewDir[2], 1, 0, 0);
  const L = safeNormalize(sunDir[0], sunDir[1], sunDir[2], 0, 0, 1);
  let N = safeNormalize(normal[0], normal[1], normal[2], 0, 0, 1);
  const ndotv = N[0] * V[0] + N[1] * V[1] + N[2] * V[2];
  if (ndotv < 0) {
    N = safeNormalize(
      N[0] - 1.4 * ndotv * V[0],
      N[1] - 1.4 * ndotv * V[1],
      N[2] - 1.4 * ndotv * V[2],
      -N[0],
      -N[1],
      -N[2],
    );
  }
  const ar = safeNonNeg(albedo[0]);
  const ag = safeNonNeg(albedo[1]);
  const ab = safeNonNeg(albedo[2]);
  const ndotl = N[0] * L[0] + N[1] * L[1] + N[2] * L[2];
  const clampNdotl = Math.max(ndotl, 0);
  const wrapDiffuse = Math.max(ndotl + 0.48, 0) / 1.48;
  const wrapLift = Math.max(wrapDiffuse - clampNdotl, 0) * (0.58 * trans);

  const backVec = safeNormalize(
    L[0] + N[0] * 0.35,
    L[1] + N[1] * 0.35,
    L[2] + N[2] * 0.35,
    L[0],
    L[1],
    L[2],
  );
  const vDotBack = clamp(-(V[0] * backVec[0] + V[1] * backVec[1] + V[2] * backVec[2]), 0, 1);
  const backPeak = vDotBack * vDotBack * vDotBack;
  const backHalo = vDotBack * Math.sqrt(vDotBack) * 0.22;
  const revWrap = Math.max(-ndotl + 0.4, 0) / 1.4;
  const tc = transmissionTint(ar, ag, ab);
  const transAmount = trans * (0.45 + 0.55 * trans);
  const scatterWeight = (backPeak * 1.45 + backHalo + revWrap * 0.34) * transAmount;

  const H = safeNormalize(L[0] + V[0], L[1] + V[1], L[2] + V[2], N[0], N[1], N[2]);
  const ndoth = clamp(N[0] * H[0] + N[1] * H[1] + N[2] * H[2], 0, 1);
  const h2 = ndoth * ndoth;
  const h4 = h2 * h2;
  const h16 = h4 * h4 * h4 * h4;
  const nv = clamp(N[0] * V[0] + N[1] * V[1] + N[2] * V[2], 0, 1);
  const fresnel = (1 - nv) ** 3;
  const sheenMask = smoothstep(-0.08, 0.28, ndotl) * (0.35 + 0.65 * fresnel);
  const sheen = h16 * 0.08 * trans * sheenMask;

  const scale = vis * 2.2 * INV_PI;
  const r = br + (ar * wrapLift + tc[0] * scatterWeight + sheen) * sr * scale;
  const g = bg + (ag * wrapLift + tc[1] * scatterWeight + sheen) * sg * scale;
  const b = bb + (ab * wrapLift + tc[2] * scatterWeight + sheen) * sb * scale;
  return [Number.isFinite(r) ? r : br, Number.isFinite(g) ? g : bg, Number.isFinite(b) ? b : bb];
}

/** Pure TypeScript mirror of `farForestTerrainColor` in `foliage.wgsl`. */
export function farForestTerrainColor(
  terrainAlbedo: ReadonlyVec3,
  canopyAlbedo: ReadonlyVec3,
  canopyCover: number,
  distM: number,
  impostorFadeStartM: number,
  impostorFadeEndM: number,
  worldNormal: ReadonlyVec3,
  viewDir: ReadonlyVec3,
): Vec3Tuple {
  const tr = safeNonNeg(terrainAlbedo[0]);
  const tg = safeNonNeg(terrainAlbedo[1]);
  const tb = safeNonNeg(terrainAlbedo[2]);
  const cover = clamp(canopyCover, 0, 1);
  if (
    cover <= 0 ||
    !Number.isFinite(distM) ||
    !Number.isFinite(impostorFadeStartM) ||
    !Number.isFinite(impostorFadeEndM)
  ) {
    return [tr, tg, tb];
  }
  const spanRaw = impostorFadeEndM - impostorFadeStartM;
  const span = Number.isFinite(spanRaw) ? Math.max(spanRaw, 1e-3) : 1e-3;
  const endM = impostorFadeStartM + span;
  const fade =
    Number.isFinite(endM) && endM > impostorFadeStartM
      ? smoothstep(impostorFadeStartM, endM, distM)
      : distM >= impostorFadeStartM
        ? 1
        : 0;
  if (fade <= 0) return [tr, tg, tb];
  const N = safeNormalize(worldNormal[0], worldNormal[1], worldNormal[2], 0, 0, 1);
  const V = safeNormalize(viewDir[0], viewDir[1], viewDir[2], 0, 0, 1);
  const grazing = 1 - clamp(N[0] * V[0] + N[1] * V[1] + N[2] * V[2], 0, 1);
  const apparentCover = clamp(cover * (0.86 + 0.28 * grazing), 0, 0.94);

  const cr = safeNonNeg(canopyAlbedo[0]);
  const cg = safeNonNeg(canopyAlbedo[1]);
  const cb = safeNonNeg(canopyAlbedo[2]);
  const luma = cr * 0.2126 + cg * 0.7152 + cb * 0.0722;
  const distCalm = clamp((distM - 500) / 3500, 0, 0.28);
  const cavityTrap = mix(0.92, 0.76, apparentCover);
  const t = apparentCover * fade;
  const r = mix(tr, mix(cr, luma, distCalm) * cavityTrap, t);
  const g = mix(tg, mix(cg, luma, distCalm) * cavityTrap, t);
  const b = mix(tb, mix(cb, luma, distCalm) * cavityTrap, t);
  return [Number.isFinite(r) ? r : tr, Number.isFinite(g) ? g : tg, Number.isFinite(b) ? b : tb];
}
