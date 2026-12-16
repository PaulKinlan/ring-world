// Standalone full-screen ray-marched / analytic verification shader exercising `wind.wgsl` and
// `foliage.wgsl` in a `ref-into-the-star` golden-hour backlit forest canopy + grass strip view
// (used by `vegetation-look.browser.test.ts` and `tools/bench/gpu-checks/render-vegetation-look.ts`
// while `#162` is staged ahead of `#152` `render-hifi-integration`).
export { FRAME_UNIFORMS_BYTES, writeFrameUniforms } from '@arcward/core';

import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildFoliageWgsl } from './foliage.ts';
import { WIND_WGSL } from './wind.ts';

export const PREVIEW_PARAMS_BYTES = 32; // two vec4<f32>

const PREVIEW_BODY_WGSL = /* wgsl */ `
struct PreviewParams {
  // x: viewMode (0 = backlit foliage, 1 = opaque thickness=1 baseline, 2 = split opaque|backlit)
  // y: splitUv (0..1), z: widthPx, w: heightPx
  cfg: vec4<f32>,
  // x: camYawRad, y: camPitchRad, z: paletteKind (0 = crimson redwold, 1 = mixed crimson+turquoise+emerald), w: unused
  look: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> preview: PreviewParams;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = corners[vi];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn previewTerrainH(su: vec2<f32>) -> f32 {
  let rolling = sin(su.x * 0.018 + 0.4) * cos(su.y * 0.022 - 0.2) * 1.4;
  let farRidge = smoothstep(80.0, 2900.0, su.x) * (165.0 + 70.0 * sin(su.y * 0.0028 + 0.9) * cos(su.x * 0.0014));
  let meadowDip = -smoothstep(0.0, 26.0, su.x) * (1.0 - smoothstep(26.0, 70.0, su.x)) * 0.6;
  return rolling + farRidge + meadowDip;
}

fn previewSky(rd: vec3<f32>, sunDir: vec3<f32>, sunCol: vec3<f32>) -> vec3<f32> {
  let up = clamp(rd.z, 0.0, 1.0);
  let zenith = vec3<f32>(0.11, 0.20, 0.39);
  let horizon = vec3<f32>(0.76, 0.52, 0.34);
  let skyGrad = select(0.0, pow(max(up, 1e-6), 0.52), up > 1e-6);
  var col = mix(horizon, zenith, skyGrad);
  let mu = clamp(dot(rd, sunDir), 0.0, 1.0);
  let mu2 = mu * mu;
  let mu4 = mu2 * mu2;
  let mu6 = mu4 * mu2;
  let mu16 = mu4 * mu4 * mu4 * mu4;
  let mu48 = mu16 * mu16 * mu16;
  col += sunCol * (mu6 * 0.36 + mu48 * 0.95);
  let disc = smoothstep(0.9991, 0.9997, mu);
  col += sunCol * disc * 9.0;
  return col;
}

fn previewAces(hdr: vec3<f32>) -> vec3<f32> {
  let x = max(hdr, vec3<f32>(0.0));
  let a = x * (2.51 * x + 0.03);
  let b = x * (2.43 * x + 0.59) + 0.14;
  return clamp(a / max(b, vec3<f32>(1e-5)), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn intersectEllipsoid(ro: vec3<f32>, rd: vec3<f32>, center: vec3<f32>, radii: vec3<f32>) -> vec2<f32> {
  let oc = (ro - center) / radii;
  let rds = rd / radii;
  let a = dot(rds, rds);
  let b = dot(oc, rds);
  let c = dot(oc, oc) - 1.0;
  let disc = b * b - a * c;
  if (a <= 1e-12 || disc <= 0.0) {
    return vec2<f32>(-1.0, -1.0);
  }
  let s = sqrt(disc);
  return vec2<f32>((-b - s) / a, (-b + s) / a);
}

fn evalTreeHit(
  ro: vec3<f32>,
  rd: vec3<f32>,
  baseSU: vec2<f32>,
  heightM: f32,
  crownR: f32,
  crownH: f32,
  phase: f32,
  baseAlb: vec3<f32>,
  tint: f32,
  bestT: f32,
  useBacklit: bool,
  sunDir: vec3<f32>,
  sunCol: vec3<f32>,
  outCol: ptr<function, vec3<f32>>,
) -> f32 {
  let groundZ = previewTerrainH(baseSU);
  var tHit = bestT;

  // Trunk cylinder sway anchored cleanly at root (sway = 0).
  let midDisp = windTreeDisplacement(baseSU, vec3<f32>(0.0, 0.0, heightM * 0.45), 0.45, 0.0, phase, frame.wind);
  let crownDisp = windTreeDisplacement(baseSU, vec3<f32>(0.0, 0.0, heightM), 0.92, 1.0, phase, frame.wind);

  // Simple bounded trunk cylinder test.
  let trunkR = max(0.24, crownR * 0.11);
  let trunkCenterXY = baseSU + midDisp.xy * 0.5;
  let ocXY = ro.xy - trunkCenterXY;
  let aT = dot(rd.xy, rd.xy);
  if (aT > 1e-8) {
    let bT = dot(ocXY, rd.xy);
    let cT = dot(ocXY, ocXY) - trunkR * trunkR;
    let dT = bT * bT - aT * cT;
    if (dT > 0.0) {
      let t = (-bT - sqrt(dT)) / aT;
      if (t > 0.2 && t < tHit) {
        let p = ro + rd * t;
        if (p.z >= groundZ - 0.5 && p.z <= groundZ + heightM * 0.78) {
          let n = foliageSafeNormalize(vec3<f32>(p.x - trunkCenterXY.x, p.y - trunkCenterXY.y, 0.0), vec3<f32>(-1.0, 0.0, 0.0));
          let barkAlb = vec3<f32>(0.11, 0.075, 0.065);
          let ndl = max(dot(n, sunDir), 0.0);
          let hemi = mix(vec3<f32>(0.05, 0.04, 0.035), vec3<f32>(0.17, 0.23, 0.34), 0.5 + 0.5 * n.z);
          *outCol = barkAlb * (hemi * 0.65 + sunCol * ndl * 1.4);
          tHit = t;
        }
      }
    }
  }

  // Dome canopy displaced by windTreeDisplacement + optical thickness derived from ray chord depth.
  let center = vec3<f32>(baseSU.x, baseSU.y, groundZ + heightM) + crownDisp;
  let radii = vec3<f32>(crownR, crownR, crownH);
  let span = intersectEllipsoid(ro, rd, center, radii);
  if (span.y > 0.2 && span.x < tHit) {
    let tEnter = max(span.x, 0.2);
    let p = ro + rd * tEnter;
    let localP = p - center;
    let rawN = foliageSafeNormalize(localP / (radii * radii), vec3<f32>(0.0, 0.0, 1.0));
    var N = rawN;
    var alb = baseAlb;
    var thick = 1.0;
    if (useBacklit) {
      // Slight per-vertex-like canopy leaf flutter modulation in detail lookup space.
      let leafFlutter = windTreeDisplacement(baseSU, localP, 0.95, 1.0, phase + 0.8, frame.wind) - crownDisp;
      let chordFrac = clamp((span.y - tEnter) / max(crownR * 1.75, 0.5), 0.0, 1.0);
      // Thinner optical depth near silhouette edges & upper rim; denser inside lower core.
      let baseThick = clamp(chordFrac * 0.82 - max(localP.z / crownH, 0.0) * 0.16, 0.05, 0.94);
      let clump = foliageClumpDetail(baseAlb, rawN, localP - leafFlutter * 2.0 + vec3<f32>(phase * 3.0), tint, baseThick, tEnter);
      N = clump.normal;
      alb = clump.albedo;
      thick = clump.thickness;
    }
    let V = -rd;
    let ndl = max(dot(N, sunDir), 0.0);
    let heightAo = mix(0.42, 1.05, clamp(localP.z / crownH * 0.5 + 0.5, 0.0, 1.0));
    let hemi = mix(vec3<f32>(0.05, 0.04, 0.035), vec3<f32>(0.18, 0.25, 0.38), 0.5 + 0.5 * N.z);
    let baseLit = alb * hemi * heightAo + alb * sunCol * (ndl * 1.65);
    *outCol = shadeFoliage(baseLit, alb, N, V, sunDir, sunCol, thick, 1.0);
    tHit = tEnter;
  }
  return tHit;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let aspect = preview.cfg.z / max(preview.cfg.w, 1.0);
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let tanHalfFov = 0.55;
  let yaw = preview.look.x;
  let pitch = preview.look.y;
  let fwd = vec3<f32>(cos(pitch) * cos(yaw), cos(pitch) * sin(yaw), sin(pitch));
  let right = vec3<f32>(-sin(yaw), cos(yaw), 0.0);
  let up = vec3<f32>(-sin(pitch) * cos(yaw), -sin(pitch) * sin(yaw), cos(pitch));
  let rd = foliageSafeNormalize(fwd + right * (ndc.x * aspect * tanHalfFov) + up * (ndc.y * tanHalfFov), fwd);

  let ro = vec3<f32>(0.0, 0.0, previewTerrainH(vec2<f32>(0.0, 0.0)) + 2.2);
  let sunDir = foliageSafeNormalize(frame.sunDir.xyz, vec3<f32>(0.985, 0.0, 0.174));
  let sunCol = frame.sunColor.rgb * clamp(frame.sunDir.w, 0.0, 1.0);

  let modeVal = preview.cfg.x;
  let useBacklit = (modeVal < 0.5) || (modeVal > 1.5 && in.uv.x >= preview.cfg.y);

  var bestT: f32 = 4200.0;
  var col = previewSky(rd, sunDir, sunCol);

  // Coarse terrain intersection (near meadow + distant forested ridge past 1800..3000 m impostor fade).
  var tPrev = 0.4;
  var hPrev = ro.z + rd.z * tPrev - previewTerrainH(ro.xy + rd.xy * tPrev);
  for (var i = 0; i < 42; i = i + 1) {
    let fi = f32(i + 1) / 42.0;
    let tCur = 0.4 + fi * fi * fi * 3800.0;
    let pCur = ro + rd * tCur;
    let hCur = pCur.z - previewTerrainH(pCur.xy);
    if (hCur <= 0.0) {
      let frac = clamp(hPrev / max(hPrev - hCur, 1e-4), 0.0, 1.0);
      let tG = mix(tPrev, tCur, frac);
      let pG = ro + rd * tG;
      let eps = max(0.35, tG * 0.008);
      let hx = previewTerrainH(pG.xy + vec2<f32>(eps, 0.0)) - previewTerrainH(pG.xy - vec2<f32>(eps, 0.0));
      let hy = previewTerrainH(pG.xy + vec2<f32>(0.0, eps)) - previewTerrainH(pG.xy - vec2<f32>(0.0, eps));
      let nG = foliageSafeNormalize(vec3<f32>(-hx / (2.0 * eps), -hy / (2.0 * eps), 1.0), vec3<f32>(0.0, 0.0, 1.0));
      let grassAlb = vec3<f32>(0.18, 0.25, 0.10);
      var farAlb = grassAlb;
      if (useBacklit && tG > 1800.0) {
        let forestAlb = vec3<f32>(0.44, 0.08, 0.06);
        let cover = smoothstep(-0.2, 0.45, sin(pG.y * 0.0045 + 0.3) * cos(pG.x * 0.0018));
        farAlb = farForestTerrainColor(grassAlb, forestAlb, cover, tG, 1800.0, 3000.0, nG, -rd);
      }
      // Coherent wind gust ripple + translucent sheen across foreground meadow blades (0..38 m).
      let nearMask = 1.0 - smoothstep(10.0, 44.0, tG);
      var groundAlb = farAlb;
      if (nearMask > 0.0) {
        let wSample = windAt(pG.xy, frame.wind);
        let bDisp = windBladeDisplacementFromSample(pG.xy, 0.72, 1.0, 1.0, 0.0, frame.wind, wSample);
        let bladeWave = 0.5 + 0.5 * sin((pG.x - bDisp.x * 3.2) * 3.1 + (pG.y - bDisp.y * 3.2) * 2.4);
        groundAlb = farAlb * mix(1.0, 0.78 + 0.38 * bladeWave + wSample.z * 0.14, nearMask);
      }
      // Soft under-canopy ambient/shadow pools beneath the grove trees.
      let shadowPool =
        smoothstep(3.5, 9.5, length(pG.xy - vec2<f32>(16.0, -4.4))) *
        smoothstep(3.2, 8.8, length(pG.xy - vec2<f32>(18.5, 4.1))) *
        smoothstep(3.8, 10.2, length(pG.xy - vec2<f32>(25.0, 0.2)));
      let gVis = mix(0.28, 1.0, shadowPool);
      let hemi = mix(vec3<f32>(0.04, 0.04, 0.03), vec3<f32>(0.16, 0.22, 0.34), 0.5 + 0.5 * nG.z);
      let gBase = groundAlb * hemi * mix(0.55, 1.0, shadowPool) + groundAlb * sunCol * (max(dot(nG, sunDir), 0.0) * gVis * 1.8);
      let gThick = select(1.0, mix(1.0, 0.28, nearMask), useBacklit);
      col = shadeFoliage(gBase, groundAlb, nG, -rd, sunDir, sunCol, gThick, gVis);
      bestT = tG;
      break;
    }
    tPrev = tCur;
    hPrev = hCur;
  }

  // Grove silhouettes framing the low star ahead (ref-into-the-star composition).
  let mixed = preview.look.z > 0.5;
  let crimsonA = vec3<f32>(0.48, 0.065, 0.055);
  let crimsonB = vec3<f32>(0.58, 0.13, 0.06);
  let turquoise = select(crimsonB, vec3<f32>(0.10, 0.50, 0.48), mixed);
  let amber = vec3<f32>(0.56, 0.22, 0.06);
  let emerald = select(crimsonA, vec3<f32>(0.16, 0.44, 0.14), mixed);

  bestT = evalTreeHit(ro, rd, vec2<f32>(20.5, -5.0), 6.2, 4.4, 2.9, 0.4, crimsonA, 0.35, bestT, useBacklit, sunDir, sunCol, &col);
  bestT = evalTreeHit(ro, rd, vec2<f32>(21.5, 4.8), 6.6, 4.2, 3.0, 1.7, crimsonB, 0.72, bestT, useBacklit, sunDir, sunCol, &col);
  bestT = evalTreeHit(ro, rd, vec2<f32>(29.0, 0.0), 7.8, 5.1, 3.3, 2.9, amber, 0.85, bestT, useBacklit, sunDir, sunCol, &col);
  bestT = evalTreeHit(ro, rd, vec2<f32>(36.0, -10.5), 8.2, 5.4, 3.5, 4.1, turquoise, 0.55, bestT, useBacklit, sunDir, sunCol, &col);
  bestT = evalTreeHit(ro, rd, vec2<f32>(38.0, 11.2), 7.4, 4.8, 3.1, 5.2, emerald, 0.45, bestT, useBacklit, sunDir, sunCol, &col);

  // Subtle golden aerial perspective haze tying grove & far ridge into the sky.
  if (bestT < 4100.0) {
    let haze = 1.0 - exp(-bestT * 0.00048);
    let mu = clamp(dot(rd, sunDir), 0.0, 1.0);
    let mu2 = mu * mu;
    let mu4 = mu2 * mu2;
    let hazeCol = mix(vec3<f32>(0.42, 0.46, 0.56), sunCol * 0.62, mu4 * 0.72);
    col = mix(col, hazeCol, haze * 0.82);
  }

  // Thin neutral divider when comparing opaque (left) vs backlit (right).
  if (modeVal > 1.5 && abs(in.uv.x - preview.cfg.y) < 1.2 / max(preview.cfg.z, 1.0)) {
    return vec4<f32>(0.95, 0.95, 0.95, 1.0);
  }

  let tm = previewAces(col * 0.92);
  let ldr = select(
    vec3<f32>(0.0),
    pow(max(tm, vec3<f32>(1e-6)), vec3<f32>(1.0 / 2.2)),
    tm > vec3<f32>(1e-6),
  );
  return vec4<f32>(ldr, 1.0);
}
`;

/** Builds the standalone vegetation preview shader with optional `shader-f16` foliage shading. */
export function buildVegetationPreviewWgsl(useF16: boolean): string {
  const composed = composeWgsl(
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    WIND_WGSL,
    buildFoliageWgsl(useF16),
    PREVIEW_BODY_WGSL,
  );
  return useF16 ? `enable f16;\n${composed}` : composed;
}

export const VEGETATION_PREVIEW_WGSL = buildVegetationPreviewWgsl(false);
