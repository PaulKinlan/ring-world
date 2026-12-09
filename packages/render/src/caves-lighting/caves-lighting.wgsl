// Screen-space cave interior lighting pass (`?flags=caves-lighting`, M3-D).
// Renders skylight shaft attenuation & analytic beams down sinkholes/starwells, warm surface-mouth
// bounce, and dynamic suit-lamp / torch point lights using reversed-Z `depthTex` occlusion and
// edge-preserving normal reconstruction. Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const CAVE_LIGHT_TWO_PI: f32 = 6.283185307179586;

struct CaveLightingUniforms {
  // x: shaftCount, y: pointCount, z: enclosure [0,1], w: timeS
  counts: vec4<f32>,
  // x: skyGain, y: bounceGain, z: headlampFocus, w: maxPulseHz (<= 0.35 Hz)
  bounceAndLamp: vec4<f32>,
  // rgb: tinted sky/star skylight radiance, w: depthBelowM
  skyRgb: vec4<f32>,
  // xyz: camera-relative shaft top (ds, du, topRelH), w: radiusM
  shaftOrigin: array<vec4<f32>, 8>,
  // x: bottomRelH, y: decayM, z: isStarwell (0 or 1), w: shaftGain
  shaftMeta: array<vec4<f32>, 8>,
  // xyz: camera-relative point light pos (ds, du, dh), w: 1 / radiusM^2
  pointPos: array<vec4<f32>, 4>,
  // rgb: linear HDR rgb * intensity, w: 0 = steady (headlamp), >0 = ember phase (rad)
  pointColor: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cl: CaveLightingUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  return out;
}

fn loadDepthChecked(coord: vec2<i32>, dims: vec2<i32>) -> f32 {
  if (coord.x < 0 || coord.x >= dims.x || coord.y < 0 || coord.y >= dims.y) {
    return 0.0;
  }
  return textureLoad(depthTex, coord, 0);
}

fn safeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

fn unprojectPixel(coord: vec2<i32>, depth: f32, invDims: vec2<f32>) -> vec3<f32> {
  let ndcX = ((f32(coord.x) + 0.5) * invDims.x) * 2.0 - 1.0;
  let ndcY = 1.0 - ((f32(coord.y) + 0.5) * invDims.y) * 2.0;
  let clip = frame.invViewProj * vec4<f32>(ndcX, ndcY, depth, 1.0);
  if (abs(clip.w) <= 1e-6) {
    return vec3<f32>(0.0);
  }
  return clip.xyz / clip.w;
}

fn reconstructSurfaceNormal(
  px: vec2<i32>,
  dims: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  pC: vec3<f32>,
) -> vec3<f32> {
  let dR = loadDepthChecked(px + vec2<i32>(1, 0), dims);
  let dL = loadDepthChecked(px + vec2<i32>(-1, 0), dims);
  let dD = loadDepthChecked(px + vec2<i32>(0, 1), dims);
  let dU = loadDepthChecked(px + vec2<i32>(0, -1), dims);

  let useR = dR > 0.0 && (dL <= 0.0 || abs(dR - depthC) <= abs(dL - depthC));
  let useU = dU > 0.0 && (dD <= 0.0 || abs(dU - depthC) <= abs(dD - depthC));
  let dX = select(dL, dR, useR);
  let dY = select(dD, dU, useU);
  if (dX <= 0.0 || dY <= 0.0) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  let pX = unprojectPixel(px + vec2<i32>(select(-1, 1, useR), 0), dX, invDims);
  let pY = unprojectPixel(px + vec2<i32>(0, select(1, -1, useU)), dY, invDims);
  let vX = select(pC - pX, pX - pC, useR);
  let vY = select(pC - pY, pY - pC, useU);
  let nRaw = cross(vX, vY);
  let nLen2 = dot(nRaw, nRaw);
  if (nLen2 < 1e-8) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }
  var n = nRaw * inverseSqrt(nLen2);
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }
  return n;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let invDims = 1.0 / vec2<f32>(dims);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  let hasSurface = sceneDepth > 1e-6;

  let rayWorld = unprojectPixel(px, 0.5, invDims);
  let rayDir = safeNormalize(rayWorld, vec3<f32>(1.0, 0.0, 0.0));

  let shaftCount = min(u32(max(cl.counts.x + 0.5, 0.0)), 8u);
  let pointCount = min(u32(max(cl.counts.y + 0.5, 0.0)), 4u);

  var pC = vec3<f32>(0.0);
  var nC = vec3<f32>(0.0, 0.0, 1.0);
  var surfDist = 360.0;
  var distFade = 1.0;

  if (hasSurface) {
    pC = unprojectPixel(px, sceneDepth, invDims);
    let d2 = dot(pC, pC);
    surfDist = sqrt(max(d2, 1e-8));
    if (surfDist > 360.0) {
      return vec4<f32>(0.0);
    }
    distFade = 1.0 - smoothstep(260.0, 360.0, surfDist);
    nC = reconstructSurfaceNormal(px, dims, invDims, sceneDepth, pC);
  } else if (shaftCount == 0u) {
    // Reject all non-surface sky pixels immediately when no sinkhole/starwell shafts are visible.
    return vec4<f32>(0.0);
  }

  var totalRgb = vec3<f32>(0.0);

  // 1. Dynamic suit-lamp / torch point lights on solid cave geometry.
  if (hasSurface && pointCount > 0u) {
    let timeS = cl.counts.w;
    let pulseHz = cl.bounceAndLamp.w;
    for (var i = 0u; i < pointCount; i++) {
      let ptPos = cl.pointPos[i];
      let ptCol = cl.pointColor[i];
      let toLight = ptPos.xyz - pC;
      let d2 = dot(toLight, toLight);
      let cut = max(0.0, 1.0 - d2 * ptPos.w);
      if (cut <= 0.0) {
        continue;
      }
      let invD = inverseSqrt(max(d2, 1e-4));
      let lDir = toLight * invD;
      let atten = (cut * cut) / (1.0 + d2 * 0.08);
      let ndotl = max(0.2, 0.35 + 0.65 * dot(nC, lDir));
      var pulse = 1.0;
      if (ptCol.w > 0.001) {
        let wave = sin(timeS * pulseHz * CAVE_LIGHT_TWO_PI + ptCol.w);
        pulse = 0.88 + 0.12 * wave;
      }
      totalRgb += ptCol.rgb * (atten * ndotl * pulse * distFade);
    }
  }

  // 2. Skylight sinkhole/mouth shafts + cosmic starwell nadir glow + analytic beam scatter.
  if (shaftCount > 0u) {
    let shaftSky = cl.skyRgb.xyz;
    let starwellSky = vec3<f32>(0.22, 0.56, 1.05);
    for (var s = 0u; s < shaftCount; s++) {
      let shOrig = cl.shaftOrigin[s];
      let shMeta = cl.shaftMeta[s];
      let topH = shOrig.z;
      let bottomH = shMeta.x;
      if (shOrig.w <= 1e-4) {
        continue;
      }
      let radiusM = max(shOrig.w, 1e-3);
      let decayM = max(shMeta.y, 1e-3);
      let isStarwell = shMeta.z > 0.5;
      let gain = shMeta.w;

      // Analytic closest distance along depth-occluded view ray to vertical shaft axis (p = t*rayDir).
      let r2d2 = max(dot(rayDir.xy, rayDir.xy), 1e-5);
      let tClosest = clamp(dot(rayDir.xy, shOrig.xy) / r2d2, 0.0, surfDist);
      let closestPt = rayDir * tClosest;
      let beamPerp = length(closestPt.xy - shOrig.xy);
      if (beamPerp < radiusM * 1.45 && closestPt.z >= bottomH - 6.0 && closestPt.z <= topH + 6.0) {
        let radialBeam = 1.0 - smoothstep(radiusM * 0.2, radiusM * 1.4, beamPerp);
        let depthFromTop = max(0.0, topH - closestPt.z);
        let shaftAtten = exp(-depthFromTop / decayM);
        let beamWeight = radialBeam * shaftAtten * 0.16 * gain * clamp(surfDist / 12.0, 0.15, 1.0);
        totalRgb += shaftSky * beamWeight;
        if (isStarwell) {
          let nadirProximity = 1.0 - smoothstep(bottomH, bottomH + 45.0, closestPt.z);
          totalRgb += starwellSky * (radialBeam * nadirProximity * 0.22 * gain);
        }
      }

      if (hasSurface) {
        let horizDist = length(pC.xy - shOrig.xy);
        let depthBelowTop = max(0.0, topH - pC.z);
        let expandR = radiusM * (1.0 + 0.35 * clamp(depthBelowTop / decayM, 0.0, 1.0));
        if (horizDist < expandR * 1.8 && pC.z >= bottomH - 4.0 && pC.z <= topH + 4.0) {
          let spot = 1.0 - smoothstep(expandR * 0.45, expandR * 1.8, horizDist);
          let shaftAtten = exp(-depthBelowTop / decayM);
          let bounceDir = safeNormalize(
            vec3<f32>(shOrig.x - pC.x, shOrig.y - pC.y, topH - pC.z),
            vec3<f32>(0.0, 0.0, 1.0),
          );
          let ndotl = max(0.18, dot(nC, bounceDir));
          totalRgb += shaftSky * (spot * shaftAtten * ndotl * 0.85 * gain * distFade);
          if (isStarwell) {
            let nadirGlow = 1.0 - smoothstep(bottomH, bottomH + 30.0, pC.z);
            totalRgb += starwellSky * (spot * nadirGlow * 0.55 * gain * distFade);
          }
        }
      }
    }
  }

  // 3. Gentle warm soil/rock mouth indirect bounce just inside shallow cave mouths.
  if (hasSurface && cl.bounceAndLamp.y > 0.002) {
    let upBounce = max(0.0, 0.5 - 0.5 * nC.z);
    let nearFade = exp(-surfDist * 0.025);
    totalRgb += cl.skyRgb.xyz * vec3<f32>(1.05, 0.88, 0.72) * (cl.bounceAndLamp.y * upBounce * nearFade * distFade);
  }

  if (dot(totalRgb, totalRgb) <= 1e-8) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(totalRgb, 0.0);
}
