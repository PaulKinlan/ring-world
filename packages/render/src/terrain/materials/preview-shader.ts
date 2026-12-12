// Standalone full-screen ray-marched terrain preview exercising `terrain-material.wgsl` and the
// real `SurfaceLibrary` texture arrays at 2 m close-up, 50 m slope/cliff mid-range, and 1 km
// distant vista across authored `@arcward/content` provinces (#161).
export { FRAME_UNIFORMS_BYTES, writeFrameUniforms } from '@arcward/core';

import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { composeWgsl } from '../../wgsl/index.ts';
import { SEASON_LOOK_TERRAIN_MIRROR_WGSL } from './season-mirror.ts';
import { terrainMaterialWgsl } from './shader.ts';

export const SURFACE_PREVIEW_PARAMS_BYTES = 48; // three vec4<f32>

export const SURFACE_PREVIEW_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  SEASON_LOOK_TERRAIN_MIRROR_WGSL,
  terrainMaterialWgsl(1),
  /* wgsl */ `
struct SurfacePreviewParams {
  // xyz: camera position in local tangent metres (s, u, heightM); w: fovTanY
  camPos: vec4<f32>,
  // x: yaw rad, y: pitch rad, z: baseMaterialId (1..5), w: maxDistM
  camLook: vec4<f32>,
  // rgb: base M1 terrain albedo, a: base M1 roughness
  baseMat: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> preview: SurfacePreviewParams;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VsOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pts[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

// Synthetic terrain combining a broad gently rippled flat apron, rising scree talus slopes,
// and steep cliff bluffs so 2 m, 50 m, and 1 km views exercise planar, height-blend, strata,
// triplanar cliff mapping, and distant average fade simultaneously.
fn previewHeight(su: vec2<f32>) -> f32 {
  let gentle =
    sin(su.x * 0.045) * cos(su.y * 0.038) * 1.05 +
    sin(su.x * 0.24 + su.y * 0.17) * 0.14 +
    sin(su.x * 0.0065 - su.y * 0.0052) * 14.0;
  // Escarpment rising ~52 m ahead along +s across [18, 58] m to expose steep cliff strata at 50 m.
  let bluffT = surfaceSmooth(18.0, 58.0, su.x + sin(su.y * 0.048) * 10.0);
  let bluff = bluffT * bluffT * 52.0;
  // Broad terraced mountain ridge spanning 260..920 m ahead for the 1 km distance-fade vista.
  let ridgeT = surfaceSmooth(260.0, 920.0, su.x + sin(su.y * 0.0045) * 160.0);
  let ridge = ridgeT * 260.0 + sin(su.x * 0.0038 + su.y * 0.0032) * ridgeT * 72.0;
  let totalRise = bluff + ridge;
  let mesaStep = floor(totalRise / 38.0) * 38.0;
  let mesaFrac = fract(totalRise / 38.0);
  let terraced = mesaStep + surfaceSmooth(0.18, 0.84, mesaFrac) * 38.0;
  return gentle + mix(totalRise, terraced, 0.45);
}

fn previewNormal(su: vec2<f32>, eps: f32) -> vec3<f32> {
  let hx = previewHeight(su + vec2<f32>(eps, 0.0)) - previewHeight(su - vec2<f32>(eps, 0.0));
  let hy = previewHeight(su + vec2<f32>(0.0, eps)) - previewHeight(su - vec2<f32>(0.0, eps));
  return normalize(vec3<f32>(-hx / (2.0 * eps), -hy / (2.0 * eps), 1.0));
}

fn acesPreview(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let aspect = frame.viewport.x * frame.viewport.w;
  let ndc = vec2<f32>((in.uv.x * 2.0 - 1.0) * aspect, 1.0 - in.uv.y * 2.0);
  let tanY = preview.camPos.w;
  let yaw = preview.camLook.x;
  let pitch = preview.camLook.y;
  let cy = cos(yaw);
  let sy = sin(yaw);
  let cp = cos(pitch);
  let sp = sin(pitch);
  let fwd = vec3<f32>(cy * cp, sy * cp, sp);
  let right = normalize(vec3<f32>(sy, -cy, 0.0));
  let up = cross(right, fwd);
  let rd = normalize(fwd + right * (ndc.x * tanY) + up * (ndc.y * tanY));
  let ro = preview.camPos.xyz;
  let maxDist = preview.camLook.w;

  let sunDir = normalize(frame.sunDir.xyz);
  let sunCol = frame.sunColor.rgb * clamp(frame.sunDir.w, 0.0, 1.0);
  let skyT = clamp(rd.z * 0.5 + 0.5, 0.0, 1.0);
  var sky = mix(vec3<f32>(0.76, 0.80, 0.86), vec3<f32>(0.22, 0.44, 0.78), pow(skyT, 0.65));
  let sunCos = max(dot(rd, sunDir), 0.0);
  sky += sunCol * (pow(sunCos, 96.0) * 0.45 + pow(sunCos, 8.0) * 0.10);

  let startT = max(0.25, max(ro.z - previewHeight(ro.xy), 0.0) * 0.25);
  var t = startT;
  var prevT = startT;
  var hit = false;
  for (var i = 0; i < 104; i++) {
    let stepLen = max(0.08, t * 0.085);
    t += stepLen;
    if (t > maxDist) {
      break;
    }
    let p = ro + rd * t;
    let diff = p.z - previewHeight(p.xy);
    if (diff <= 0.0) {
      var lo = prevT;
      var hi = t;
      for (var b = 0; b < 5; b++) {
        let mid = (lo + hi) * 0.5;
        let mp = ro + rd * mid;
        if (mp.z - previewHeight(mp.xy) <= 0.0) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      t = (lo + hi) * 0.5;
      hit = true;
      break;
    }
    prevT = t;
  }

  let hitPos = ro + rd * select(maxDist, t, hit);
  // Analytic pixel footprint in tangent metres avoids grazing horizon derivative spikes across silhouettes.
  let foot = max(0.002, t * tanY * frame.viewport.w * 2.0);
  let posDx = right * foot;
  let posDy = (up - rd * dot(up, rd)) * (foot / max(abs(rd.z), 0.18));

  let nEps = clamp(t * 0.004, 0.04, 2.5);
  let macroN = previewNormal(hitPos.xy, nEps);
  let moisture = clamp(1.0 - surfaceSmooth(-1.4, 2.4, hitPos.z), 0.0, 1.0);
  let matId = u32(preview.camLook.z);
  let surf = evaluateTerrainSurfaceGrad(
    hitPos,
    posDx,
    posDy,
    macroN,
    preview.baseMat.rgb,
    preview.baseMat.a,
    moisture,
    matId,
    t,
    vec2<f32>(1.0, 0.0),
  );

  if (!hit) {
    let ldrSky = pow(acesPreview(sky), vec3<f32>(1.0 / 2.2));
    return vec4<f32>(ldrSky, 1.0);
  }

  let N = surf.normal;
  let V = -rd;
  let ndotl = max(dot(N, sunDir), 0.0);
  let H = normalize(sunDir + V);
  let ndoth = max(dot(N, H), 0.0);
  let rough = surf.roughness;
  let shininess = mix(112.0, 4.0, rough * rough);
  let specWeight = mix(0.36, 0.02, rough);
  let spec = sunCol * (pow(ndoth, shininess) * specWeight * ndotl);
  let hemi = mix(vec3<f32>(0.05, 0.048, 0.045), vec3<f32>(0.18, 0.25, 0.36), 0.5 + 0.5 * N.z);
  var col = surf.albedo * (hemi + sunCol * (ndotl * 1.05)) + spec;

  // Light depth-matched aerial haze keeps 1 km cues readable without washing out province averages.
  let fog = 1.0 - exp(-t * 0.00022);
  col = mix(col, mix(sky, vec3<f32>(0.58, 0.66, 0.76), 0.45), fog * 0.62);
  let ldr = pow(acesPreview(col), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(ldr, 1.0);
}
`,
);
