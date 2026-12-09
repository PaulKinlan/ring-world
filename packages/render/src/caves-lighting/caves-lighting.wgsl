// Screen-space cave interior lighting pass (`?flags=caves-lighting`, M3-D).
// Renders skylight shaft attenuation & analytic beams down sinkholes/starwells, warm surface-mouth
// bounce, and dynamic suit-lamp / torch point lights using reversed-Z `depthTex` occlusion and
// edge-preserving normal reconstruction. Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

// Four-wide SOA batch of sinkhole/starwell shafts sorted nearest-first on the CPU (`pass.ts`).
struct SoaShaftBatch {
  ds: vec4<f32>,
  du: vec4<f32>,
  topH: vec4<f32>,
  bottomH: vec4<f32>,
  radiusM: vec4<f32>,
  invDecayM: vec4<f32>,
  invDecayLog2: vec4<f32>,
  beamGain: vec4<f32>,
  starwell: vec4<f32>,
  minSurfDist: vec4<f32>,
  maxSpotR2: vec4<f32>,
  maxBeamR2: vec4<f32>,
};

struct CaveLightingUniforms {
  // x: keptShaftCount [0,8], y: keptPointCount [0,4], z: bounceGain, w: timeS
  counts: vec4<f32>,
  // rgb: tinted sky/star skylight radiance, w: depthBelowM
  skyRgb: vec4<f32>,
  // Four-wide SOA point lights (pre-pulsed & sorted closest-first on CPU).
  ptX: vec4<f32>,
  ptY: vec4<f32>,
  ptZ: vec4<f32>,
  ptInvR2: vec4<f32>,
  ptR: vec4<f32>,
  ptG: vec4<f32>,
  ptB: vec4<f32>,
  ptMinDist: vec4<f32>,
  // Two batches of 4 shafts (covering up to MAX_CAVE_SHAFTS = 8).
  b0: SoaShaftBatch,
  b1: SoaShaftBatch,
};

override CL_USE_SPEC: bool = false;
override CL_HAS_POINTS: bool = true;
override CL_SHAFT_MODE: u32 = 2u;
override CL_HAS_BOUNCE: bool = true;
override CL_HAS_STARWELL: bool = true;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cl: CaveLightingUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) clip0: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  // Pre-unproject z=0 plane per vertex so fragments only add col2 * depth (0 mat4 muls/px).
  out.clip0 = frame.invViewProj * vec4<f32>(x, y, 0.0, 1.0);
  return out;
}

fn safeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

fn unprojectSkyRay(clip0: vec4<f32>) -> vec3<f32> {
  let clip = clip0 + frame.invViewProj[2] * 0.5;
  if (abs(clip.w) <= 1e-6) {
    return vec3<f32>(1.0, 0.0, 0.0);
  }
  let rayWorld = clip.xyz / clip.w;
  let rayDir = safeNormalize(rayWorld, vec3<f32>(1.0, 0.0, 0.0));
  return rayDir;
}

fn clampShaftRadii(shOrig: vec4<f32>, shMeta: vec4<f32>) -> vec2<f32> {
  if (shOrig.w <= 1e-4) {
    return vec2<f32>(0.0);
  }
  let radiusM = max(shOrig.w, 1e-3);
  let decayM = max(shMeta.y, 1e-3);
  return vec2<f32>(radiusM, decayM);
}

fn reconstructSurfaceNormal(
  px: vec2<i32>,
  dimsM1: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  clipW: f32,
  pC: vec3<f32>,
) -> vec3<f32> {
  let dR = textureLoad(depthTex, min(px + vec2<i32>(1, 0), dimsM1), 0);
  let dL = textureLoad(depthTex, max(px - vec2<i32>(1, 0), vec2<i32>(0)), 0);
  let dD = textureLoad(depthTex, min(px + vec2<i32>(0, 1), dimsM1), 0);
  let dU = textureLoad(depthTex, max(px - vec2<i32>(0, 1), vec2<i32>(0)), 0);

  let useR = dR > 0.0 && (dL <= 0.0 || abs(dR - depthC) <= abs(dL - depthC));
  let useU = dU > 0.0 && (dD <= 0.0 || abs(dU - depthC) <= abs(dD - depthC));
  let dX = select(dL, dR, useR);
  let dY = select(dD, dU, useU);
  if (dX <= 0.0 || dY <= 0.0) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  let col0x = frame.invViewProj[0] * (2.0 * invDims.x);
  let col1y = frame.invViewProj[1] * (2.0 * invDims.y);
  let col2 = frame.invViewProj[2];
  let ddX = dX - depthC;
  let ddY = dY - depthC;
  let clipXw = clipW + select(-col0x.w, col0x.w, useR) + col2.w * ddX;
  let clipYw = clipW + select(-col1y.w, col1y.w, useU) + col2.w * ddY;
  if (abs(clipXw) <= 1e-6 || abs(clipYw) <= 1e-6) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  // Keep clip-space scale in vX/vY directly so dot(nRaw, nRaw) scales cleanly by (clipXw * clipYw)^2.
  let deltaX = col0x + col2 * select(-ddX, ddX, useR);
  let deltaY = col1y + col2 * select(-ddY, ddY, useU);
  let vX = deltaX.xyz - pC * deltaX.w;
  let vY = deltaY.xyz - pC * deltaY.w;
  let nRaw = cross(vX, vY);
  let nLen2 = dot(nRaw, nRaw);
  let scaleW = clipXw * clipYw;
  if (nLen2 < 1e-8 * scaleW * scaleW) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }
  var n = nRaw * inverseSqrt(nLen2);
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }
  return n;
}

fn evalShaftBatch(
  b: SoaShaftBatch,
  hasSurface: bool,
  surfDist: f32,
  pC: vec3<f32>,
  px: vec2<i32>,
  dimsM1: vec2<i32>,
  invDims: vec2<f32>,
  sceneDepth: f32,
  clipW: f32,
  hasN: ptr<function, bool>,
  nC: ptr<function, vec3<f32>>,
  rayDir: vec3<f32>,
  invRayXY2: f32,
  beamSurfScale: f32,
  shaftSky: vec3<f32>,
  starwellSky: vec3<f32>,
  surfRgb: ptr<function, vec3<f32>>,
  beamRgb: ptr<function, vec3<f32>>,
) {
  if (!any(vec4<f32>(surfDist) >= b.minSurfDist)) {
    return;
  }
  let c2d = rayDir.x * b.du - rayDir.y * b.ds;
  let perpRay2 = (c2d * c2d) * invRayXY2;
  let hitSpotMask = (perpRay2 < b.maxSpotR2) & (b.beamGain > vec4<f32>(0.0));
  if (!any(hitSpotMask)) {
    return;
  }

  let hitBeamMask = hitSpotMask & (perpRay2 < b.maxBeamR2);
  if (any(hitBeamMask)) {
    let tClosest = clamp(
      (rayDir.x * b.ds + rayDir.y * b.du) * invRayXY2,
      vec4<f32>(0.0),
      vec4<f32>(surfDist),
    );
    let cx = rayDir.x * tClosest;
    let cy = rayDir.y * tClosest;
    let cz = rayDir.z * tClosest;
    let zOk = (cz >= b.bottomH - 6.0) & (cz <= b.topH + 6.0);
    let ox = cx - b.ds;
    let oy = cy - b.du;
    let beamPerp2 = ox * ox + oy * oy;
    let bMask = hitBeamMask & zOk & (beamPerp2 < b.maxBeamR2);
    if (any(bMask)) {
      let radialBeam = vec4<f32>(1.0) - smoothstep(b.radiusM * 0.2, b.radiusM * 1.4, sqrt(beamPerp2));
      let shaftAtten = exp2(max(vec4<f32>(0.0), b.topH - cz) * b.invDecayLog2);
      let mF = select(vec4<f32>(0.0), b.beamGain, bMask);
      let bw = dot(radialBeam * shaftAtten * mF, vec4<f32>(1.0)) * (0.16 * beamSurfScale);
      *beamRgb += shaftSky * bw;
      if (!CL_USE_SPEC || CL_HAS_STARWELL) {
        let nadir = vec4<f32>(1.0) - smoothstep(b.bottomH, b.bottomH + 45.0, cz);
        let sw = dot(radialBeam * nadir * b.starwell * mF, vec4<f32>(1.0)) * 0.22;
        *beamRgb += starwellSky * sw;
      }
    }
  }

  if (hasSurface) {
    let zOk = (vec4<f32>(pC.z) >= b.bottomH - 4.0) & (vec4<f32>(pC.z) <= b.topH + 4.0);
    let sPreMask = hitSpotMask & zOk;
    if (any(sPreMask)) {
      let depthBelowTop = max(vec4<f32>(0.0), b.topH - pC.z);
      let expandR = b.radiusM * (vec4<f32>(1.0) + 0.35 * clamp(depthBelowTop * b.invDecayM, vec4<f32>(0.0), vec4<f32>(1.0)));
      let hx = pC.x - b.ds;
      let hy = pC.y - b.du;
      let horiz2 = hx * hx + hy * hy;
      let spotOuter = expandR * 1.8;
      let sMask = sPreMask & (horiz2 < spotOuter * spotOuter);
      if (any(sMask)) {
        if (!(CL_USE_SPEC && CL_HAS_BOUNCE) && !*hasN) {
          *nC = reconstructSurfaceNormal(px, dimsM1, invDims, sceneDepth, clipW, pC);
          *hasN = true;
        }
        let nCur = *nC;
        let spot = vec4<f32>(1.0) - smoothstep(expandR * 0.45, spotOuter, sqrt(horiz2));
        let shaftAtten = exp2(depthBelowTop * b.invDecayLog2);
        let dz = b.topH - pC.z;
        let blen2 = hx * hx + hy * hy + dz * dz;
        let invB = inverseSqrt(max(blen2, vec4<f32>(1e-8)));
        let safeNdB = select(vec4<f32>(nCur.z), (-hx * nCur.x - hy * nCur.y + dz * nCur.z) * invB, blen2 > vec4<f32>(1e-8));
        let ndotl = max(vec4<f32>(0.18), safeNdB);
        let mF = select(vec4<f32>(0.0), b.beamGain, sMask);
        let sW = dot(spot * shaftAtten * ndotl * mF, vec4<f32>(1.0)) * 0.85;
        *surfRgb += shaftSky * sW;
        if (!CL_USE_SPEC || CL_HAS_STARWELL) {
          let nadirGlow = vec4<f32>(1.0) - smoothstep(b.bottomH, b.bottomH + 30.0, vec4<f32>(pC.z));
          let swW = dot(spot * nadirGlow * b.starwell * mF, vec4<f32>(1.0)) * 0.55;
          *surfRgb += starwellSky * swW;
        }
      }
    }
  }
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let dimsM1 = dims - vec2<i32>(1);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dimsM1);
  let sceneDepth = textureLoad(depthTex, px, 0);
  let hasSurface = sceneDepth > 1e-6;
  let runtimeShafts = min(u32(max(cl.counts.x + 0.5, 0.0)), 8u);
  let runtimePoints = min(u32(max(cl.counts.y + 0.5, 0.0)), 4u);
  let hasShafts = select(runtimeShafts > 0u, CL_SHAFT_MODE > 0u, CL_USE_SPEC);
  let hasShaftB1 = select(runtimeShafts > 4u, CL_SHAFT_MODE > 1u, CL_USE_SPEC);
  let hasPoints = select(runtimePoints > 0u, CL_HAS_POINTS, CL_USE_SPEC);
  let hasBounce = select(cl.counts.z > 0.002, CL_HAS_BOUNCE, CL_USE_SPEC);
  if (!hasSurface && !hasShafts) {
    // Reject all non-surface sky pixels immediately with zero matrix math when no shafts exist.
    return vec4<f32>(0.0);
  }

  let invDims = 1.0 / vec2<f32>(dims);

  var pC = vec3<f32>(0.0);
  var nC = vec3<f32>(0.0, 0.0, 1.0);
  var hasN = false;
  var clipCw = 1.0;
  var rayDir = vec3<f32>(1.0, 0.0, 0.0);
  var surfDist = 360.0;
  var distFade = 1.0;

  if (hasSurface) {
    let clipC = in.clip0 + frame.invViewProj[2] * sceneDepth;
    if (abs(clipC.w) <= 1e-6) {
      return vec4<f32>(0.0);
    }
    clipCw = clipC.w;
    pC = clipC.xyz / clipCw;
    let d2 = dot(pC, pC);
    if (d2 > 129600.0) {
      return vec4<f32>(0.0);
    }
    let invSurfDist = inverseSqrt(max(d2, 1e-8));
    surfDist = d2 * invSurfDist;
    distFade = 1.0 - smoothstep(260.0, 360.0, surfDist);
    rayDir = pC * invSurfDist;
    if (CL_USE_SPEC && CL_HAS_BOUNCE) {
      nC = reconstructSurfaceNormal(px, dimsM1, invDims, sceneDepth, clipCw, pC);
      hasN = true;
    }
  } else {
    rayDir = unprojectSkyRay(in.clip0);
  }

  var surfRgb = vec3<f32>(0.0);
  var beamRgb = vec3<f32>(0.0);

  // 1. Dynamic suit-lamp / torch point lights evaluated 4-wide in SOA registers.
  if (hasSurface && hasPoints && any(vec4<f32>(surfDist) >= cl.ptMinDist)) {
    let dx = cl.ptX - pC.x;
    let dy = cl.ptY - pC.y;
    let dz = cl.ptZ - pC.z;
    let d2 = dx * dx + dy * dy + dz * dz;
    let cut = max(vec4<f32>(0.0), vec4<f32>(1.0) - d2 * cl.ptInvR2);
    if (any(cut > vec4<f32>(0.0))) {
      if (!(CL_USE_SPEC && CL_HAS_BOUNCE) && !hasN) {
        nC = reconstructSurfaceNormal(px, dimsM1, invDims, sceneDepth, clipCw, pC);
        hasN = true;
      }
      let invD = inverseSqrt(max(d2, vec4<f32>(1e-4)));
      let atten = (cut * cut) / (vec4<f32>(1.0) + d2 * 0.08);
      let ndl = (dx * nC.x + dy * nC.y + dz * nC.z) * invD;
      let ndotl = max(vec4<f32>(0.2), vec4<f32>(0.35) + 0.65 * ndl);
      let w = atten * ndotl;
      surfRgb += vec3<f32>(dot(cl.ptR, w), dot(cl.ptG, w), dot(cl.ptB, w));
    }
  }

  // 2. Skylight sinkhole/mouth shafts + cosmic starwell nadir glow + analytic beam scatter.
  if (hasShafts) {
    let shaftSky = cl.skyRgb.xyz;
    let starwellSky = vec3<f32>(0.22, 0.56, 1.05);
    let invRayXY2 = 1.0 / max(dot(rayDir.xy, rayDir.xy), 1e-5);
    let beamSurfScale = clamp(surfDist * (1.0 / 12.0), 0.15, 1.0);
    evalShaftBatch(
      cl.b0,
      hasSurface,
      surfDist,
      pC,
      px,
      dimsM1,
      invDims,
      sceneDepth,
      clipCw,
      &hasN,
      &nC,
      rayDir,
      invRayXY2,
      beamSurfScale,
      shaftSky,
      starwellSky,
      &surfRgb,
      &beamRgb,
    );
    if (hasShaftB1) {
      evalShaftBatch(
        cl.b1,
        hasSurface,
        surfDist,
        pC,
        px,
        dimsM1,
        invDims,
        sceneDepth,
        clipCw,
        &hasN,
        &nC,
        rayDir,
        invRayXY2,
        beamSurfScale,
        shaftSky,
        starwellSky,
        &surfRgb,
        &beamRgb,
      );
    }
  }

  // 3. Gentle warm soil/rock mouth indirect bounce just inside shallow cave mouths.
  if (hasSurface && hasBounce && cl.counts.z > 0.002) {
    if (!(CL_USE_SPEC && CL_HAS_BOUNCE) && !hasN) {
      nC = reconstructSurfaceNormal(px, dimsM1, invDims, sceneDepth, clipCw, pC);
      hasN = true;
    }
    let upBounce = max(0.0, 0.5 - 0.5 * nC.z);
    let nearFade = exp2(surfDist * (-0.025 * 1.44269504));
    surfRgb += cl.skyRgb.xyz * vec3<f32>(1.05, 0.88, 0.72) * (cl.counts.z * upBounce * nearFade);
  }

  let totalRgb = surfRgb * distFade + beamRgb;
  if (dot(totalRgb, totalRgb) <= 1e-8) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(totalRgb, 0.0);
}
