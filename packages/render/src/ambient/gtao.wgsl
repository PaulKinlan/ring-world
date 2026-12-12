// Half-resolution Ground-Truth Ambient Occlusion (Jimenez et al. 2016) + depth-aware 3x3 spatial
// bilateral filter + motion-reprojected temporal variance clamp in ONE GPUComputePassEncoder.
// Prepended with FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, and OCTAHEDRAL_WGSL.
//
// Packed intermediate/history format is WebGPU-core-portable `r32uint` via pack2x16float(ao, linZ).
// Works directly with Arcward's camera basis (camera.ts: right x up = +forward, reversed Z).

const PI: f32 = 3.141592653589793;
const HALF_PI: f32 = 1.5707963267948966;
const MAX_PACKED_DEPTH_M: f32 = 65000.0;
const INV_LN2: f32 = 1.4426950408889634;

alias gt_f = f32;
alias gt_v2 = vec2<f32>;
alias gt_v3 = vec3<f32>;
alias gt_v4 = vec4<f32>;
alias bilat_v2 = vec2<f32>;

struct GtaoUniforms {
  // xyz: camera right axis (world local frame), w: 1 / (f / aspect)
  camRightAndInvFa: vec4<f32>,
  // xyz: camera up axis (world local frame), w: 1 / f
  camUpAndInvF: vec4<f32>,
  // xyz: camera forward axis (world local frame), w: projScaleY (= f)
  camFwdAndF: vec4<f32>,
  // x: radiusM, y: falloffStartRatio, z: maxScreenRadiusPx, w: horizonBiasRad
  radiusParams: vec4<f32>,
  // x: fadeStartM, y: fadeEndM, z: temporalAlpha, w: varianceGamma
  temporalParams: vec4<f32>,
  // x: halfW, y: halfH, z: fullW, w: fullH
  dims: vec4<u32>,
  // x: slices, y: stepsPerSide, z: frameIndex, w: flags (bit 0 = historyValid)
  controls: vec4<u32>,
  // x: power, y: sinBias, z: startM, w: invFalloffSpan
  grading: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cfg: GtaoUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(4) var motionTex: texture_2d<f32>;
@group(0) @binding(5) var auxIn: texture_2d<u32>;
@group(0) @binding(6) var historyPrev: texture_2d<u32>;
@group(0) @binding(7) var packedOut: texture_storage_2d<r32uint, write>;

fn ignNoise(p: vec2<f32>) -> f32 {
  let m = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(m.z * fract(dot(p, m.xy)));
}

// Fast polynomial acos (Jimenez 2016 / Eberly minimax, < 6.7e-5 rad max error in f32).
fn fastAcos(x: gt_f) -> gt_f {
  let ax = min(abs(x), gt_f(1.0));
  let res =
    (((gt_f(-0.0187293) * ax + gt_f(0.0742610)) * ax - gt_f(0.2121144)) * ax + gt_f(1.5707288)) *
    sqrt(max(gt_f(0.0), gt_f(1.0) - ax));
  return select(res, gt_f(PI) - res, x < gt_f(0.0));
}

fn integrateHalfArcTrig(h: gt_f, n: gt_f, cosN: gt_f, sinN: gt_f) -> gt_f {
  return gt_f(0.25) * (-cos(gt_f(2.0) * h - n) + cosN + gt_f(2.0) * h * sinN);
}

fn packAoDepth(ao: f32, linZ: f32) -> u32 {
  let safeAo = select(1.0, clamp(ao, 0.0, 1.0), ao >= 0.0);
  let safeZ = select(MAX_PACKED_DEPTH_M, clamp(linZ, 0.0, MAX_PACKED_DEPTH_M), linZ >= 0.0);
  return pack2x16float(vec2<f32>(safeAo, safeZ));
}

fn safeNormalize3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(l2, 1e-12)), l2 > 1e-10);
}

fn safeNormalize3H(v: gt_v3, fallback: gt_v3) -> gt_v3 {
  let l2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(l2, gt_f(1e-4))), l2 > gt_f(1e-4));
}

fn evalGtaoTap(
  sampleCoord: vec2<i32>,
  d: f32,
  P: vec3<f32>,
  N: vec3<f32>,
  V: vec3<f32>,
  linZ: f32,
  scaleX: f32,
  biasX: f32,
  scaleY: f32,
  biasY: f32,
  dMin: f32,
  dMax: f32,
  radiusM2: f32,
  startM: f32,
  invFalloffSpan: f32,
  sinBias2: f32,
  cosFloor: gt_f,
  cosH: gt_f,
) -> gt_f {
  // Precomputed reversed-Z bounds cull sky (d == 0) and |z - linZ| >= radiusM before division.
  if (d <= dMin || d >= dMax) {
    return cosH;
  }
  let z = REVERSED_Z_NEAR_M / d;
  let dz = z - linZ;
  let cf = vec2<f32>(sampleCoord);
  let diff = vec3<f32>(
    (cf.x * scaleX + biasX) * z - P.x,
    (cf.y * scaleY + biasY) * z - P.y,
    dz,
  );
  let dist2 = dot(diff, diff);
  if (dist2 <= 1e-6 || dist2 >= radiusM2) {
    return cosH;
  }
  // Reject samples on/below the tangent bias plane BEFORE inverseSqrt(dist2).
  let dotDiffN = dot(diff, N);
  if (dotDiffN <= 0.0 || dotDiffN * dotDiffN <= sinBias2 * dist2) {
    return cosH;
  }
  let invDist = inverseSqrt(dist2);
  let hCos = gt_f(dot(diff, V) * invDist);
  let distM = dist2 * invDist;
  let invW = clamp(
    gt_f(1.0) - gt_f(distM - startM) * gt_f(invFalloffSpan),
    gt_f(0.0),
    gt_f(1.0),
  );
  let w = invW * invW;
  return max(cosH, mix(cosFloor, hCos, w));
}

// 8x32 workgroup (256 threads = 8 Apple SIMDgroups) raises latency occupancy over 8x8 by ~19-20%
// on Metal 3 while remaining bit-exact (`gt=0, maxD=0`) and within baseline WebGPU limits (256).
// @gtao-entry-begin
@compute @workgroup_size(8, 32)
fn csGtao(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= cfg.dims.x || gid.y >= cfg.dims.y) {
    return;
  }
  let fullSizeI = vec2<i32>(i32(cfg.dims.z), i32(cfg.dims.w));
  let maxFull = max(fullSizeI - vec2<i32>(1), vec2<i32>(0));
  // Checkerboard-free texel center inside the 2x2 internal footprint.
  let centerFull = min(vec2<i32>(gid.xy * 2u), maxFull);
  let centerDepth = textureLoad(depthTex, centerFull, 0);
  if (centerDepth <= 0.0) {
    textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(1.0, MAX_PACKED_DEPTH_M), 0u, 0u, 0u));
    return;
  }

  let linZ = REVERSED_Z_NEAR_M / centerDepth;
  let fadeStart = cfg.temporalParams.x;
  let fadeEnd = cfg.temporalParams.y;
  if (linZ >= fadeEnd) {
    textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(1.0, linZ), 0u, 0u, 0u));
    return;
  }
// @gtao-entry-end

  // Hoist unprojection affine transform once per thread (saves ~72 ALU ops across 9 taps).
  let invFull = vec2<f32>(
    1.0 / max(1.0, f32(cfg.dims.z)),
    1.0 / max(1.0, f32(cfg.dims.w)),
  );
  let invFa = cfg.camRightAndInvFa.w;
  let invF = cfg.camUpAndInvF.w;
  let scaleX = 2.0 * invFull.x * invFa;
  let biasX = (invFull.x - 1.0 - frame.jitter.x) * invFa;
  let scaleY = -2.0 * invFull.y * invF;
  let biasY = (1.0 - invFull.y - frame.jitter.y) * invF;

  let centerFullF = vec2<f32>(centerFull);
  let P = vec3<f32>(
    (centerFullF.x * scaleX + biasX) * linZ,
    (centerFullF.y * scaleY + biasY) * linZ,
    linZ,
  );
  let V32 = safeNormalize3(-P, vec3<f32>(0.0, 0.0, -1.0));
  let V = gt_v3(V32);
  let nr = textureLoad(normalRoughTex, centerFull, 0);
  let nWorld = gt_v3(octDecode(nr.rg));
  let N = safeNormalize3H(
    gt_v3(
      dot(nWorld, gt_v3(cfg.camRightAndInvFa.xyz)),
      dot(nWorld, gt_v3(cfg.camUpAndInvF.xyz)),
      dot(nWorld, gt_v3(cfg.camFwdAndF.xyz)),
    ),
    gt_v3(gt_f(0.0), gt_f(0.0), gt_f(-1.0)),
  );
  let N32 = vec3<f32>(N);

  let radiusM = cfg.radiusParams.x;
  let radiusM2 = radiusM * radiusM;
  let dMin = REVERSED_Z_NEAR_M / (linZ + radiusM);
  let dMax = select(2.0, REVERSED_Z_NEAR_M / (linZ - radiusM), linZ > radiusM);
  let maxRadPx = cfg.radiusParams.z;
  let biasRad = gt_f(cfg.radiusParams.w);
  let sinBias = cfg.grading.y;
  let sinBias2 = sinBias * sinBias;
  let startM = cfg.grading.z;
  let invFalloffSpan = cfg.grading.w;
  let projHalfH = f32(cfg.dims.y) * 0.5 * cfg.camFwdAndF.w;
  let screenRadHalf = clamp((radiusM * projHalfH) / max(0.05, linZ), 1.5, maxRadPx);
  let screenRadFull = screenRadHalf * 2.0;

  let temporalIdx = f32(cfg.controls.z & 15u);
  let pF = vec2<f32>(gid.xy);
  let noisePhi = fract(ignNoise(pF) + temporalIdx * 0.61803398875);
  let noiseStep = fract(ignNoise(pF + vec2<f32>(19.0, 37.0)) + temporalIdx * 0.38196601125);

  let slices = max(1u, cfg.controls.x);
  let baseSteps = max(1u, cfg.controls.y);
  // Keep full 4-step precision on near foreground (< 10 m), taper mid terrain (10..100 m),
  // and use 1 opposing pair (temporally accumulated) in the 100..220 m fade-out tail.
  let steps = select(
    baseSteps,
    select(select(1u, 2u, linZ < 100.0), 3u, linZ < 20.0),
    baseSteps >= 4u && linZ >= 10.0,
  );
  let invSteps = 1.0 / f32(steps);
  let stepScale = screenRadFull * invSteps * invSteps;
  let nLimit = gt_f(HALF_PI - 2e-3);
  let dPhi = select(PI / f32(slices), PI, slices == 1u);
  let phi0 = noisePhi * dPhi;
  var omega = gt_v2(gt_f(cos(phi0)), gt_f(sin(phi0)));
  var dRot = gt_v2(gt_f(-1.0), gt_f(0.0));
  if (slices > 1u) {
    dRot = gt_v2(gt_f(cos(dPhi)), gt_f(sin(dPhi)));
  }

  var singleRawAo: f32 = 1.0;
  var visSum: f32 = 0.0;
  var weightSum: f32 = 0.0;

  for (var sIdx: u32 = 0u; sIdx < slices; sIdx = sIdx + 1u) {
    if (sIdx > 0u) {
      omega = gt_v2(
        omega.x * dRot.x - omega.y * dRot.y,
        omega.x * dRot.y + omega.y * dRot.x,
      );
    }
    // Screen +v runs downward while view +y runs upward.
    let dirStepFull = vec2<f32>(f32(omega.x), -f32(omega.y));

    let dirDotV = omega.x * V.x + omega.y * V.y;
    let orthoLen2 = gt_f(1.0) - dirDotV * dirDotV;
    if (orthoLen2 <= gt_f(1e-4)) {
      continue;
    }
    let orthoDir = (gt_v3(omega.x, omega.y, gt_f(0.0)) - dirDotV * V) * inverseSqrt(max(orthoLen2, gt_f(1e-4)));
    // orthoDir and V are orthonormal, so cross(orthoDir, V) is already unit-length.
    let sliceAxis = cross(orthoDir, V);
    let projN = N - sliceAxis * dot(N, sliceAxis);
    let projNLen2 = dot(projN, projN);
    if (projNLen2 <= gt_f(1e-4)) {
      continue;
    }
    let invProjN = inverseSqrt(projNLen2);
    let cosGamma = clamp(dot(projN, V) * invProjN, gt_f(-1.0), gt_f(1.0));
    let sinSign = select(gt_f(-1.0), gt_f(1.0), dot(projN, orthoDir) >= gt_f(0.0));

    // Since n is clamped to [-HALF_PI + 2e-3, HALF_PI - 2e-3], cos(n) >= 1e-3 even for
    // back-facing double-sided foliage where cosGamma < 0; cos(n -/+ HALF_PI) == +/-sin(n).
    let cosN = max(cosGamma, gt_f(1e-3));
    let sinN = sinSign * sqrt(max(gt_f(0.0), gt_f(1.0) - cosN * cosN));
    let cosMinH1 = sinN;
    let cosMaxH2 = -sinN;
    var cosH1 = cosMinH1;
    var cosH2 = cosMaxH2;

    // Issue 4 depth loads back-to-back per 2-step burst to overlap L2/DRAM latency on Metal 3.
    var j: u32 = 0u;
    for (; j + 1u < steps; j = j + 2u) {
      let s0 = f32(j) + noiseStep;
      let s1 = s0 + 1.0;
      let dp0 = dirStepFull * max(1.0, s0 * s0 * stepScale);
      let dp1 = dirStepFull * max(1.0, s1 * s1 * stepScale);
      let cP0 = clamp(vec2<i32>(round(centerFullF + dp0)), vec2<i32>(0), maxFull);
      let cN0 = clamp(vec2<i32>(round(centerFullF - dp0)), vec2<i32>(0), maxFull);
      let cP1 = clamp(vec2<i32>(round(centerFullF + dp1)), vec2<i32>(0), maxFull);
      let cN1 = clamp(vec2<i32>(round(centerFullF - dp1)), vec2<i32>(0), maxFull);
      let dP0 = textureLoad(depthTex, cP0, 0);
      let dN0 = textureLoad(depthTex, cN0, 0);
      let dP1 = textureLoad(depthTex, cP1, 0);
      let dN1 = textureLoad(depthTex, cN1, 0);
      cosH2 = evalGtaoTap(
        cP0, dP0, P, N32, V32, linZ, scaleX, biasX, scaleY, biasY,
        dMin, dMax, radiusM2, startM, invFalloffSpan, sinBias2, cosMaxH2, cosH2,
      );
      cosH1 = evalGtaoTap(
        cN0, dN0, P, N32, V32, linZ, scaleX, biasX, scaleY, biasY,
        dMin, dMax, radiusM2, startM, invFalloffSpan, sinBias2, cosMinH1, cosH1,
      );
      cosH2 = evalGtaoTap(
        cP1, dP1, P, N32, V32, linZ, scaleX, biasX, scaleY, biasY,
        dMin, dMax, radiusM2, startM, invFalloffSpan, sinBias2, cosMaxH2, cosH2,
      );
      cosH1 = evalGtaoTap(
        cN1, dN1, P, N32, V32, linZ, scaleX, biasX, scaleY, biasY,
        dMin, dMax, radiusM2, startM, invFalloffSpan, sinBias2, cosMinH1, cosH1,
      );
    }
    if (j < steps) {
      let sOff = f32(j) + noiseStep;
      // Quadratic distribution concentrates precision on tight contact crevices near trunk bases.
      let offsetPx = max(1.0, sOff * sOff * stepScale);
      let deltaPx = dirStepFull * offsetPx;
      let cPos = clamp(vec2<i32>(round(centerFullF + deltaPx)), vec2<i32>(0), maxFull);
      let cNeg = clamp(vec2<i32>(round(centerFullF - deltaPx)), vec2<i32>(0), maxFull);
      let dPos = textureLoad(depthTex, cPos, 0);
      let dNeg = textureLoad(depthTex, cNeg, 0);
      cosH2 = evalGtaoTap(
        cPos, dPos, P, N32, V32, linZ, scaleX, biasX, scaleY, biasY,
        dMin, dMax, radiusM2, startM, invFalloffSpan, sinBias2, cosMaxH2, cosH2,
      );
      cosH1 = evalGtaoTap(
        cNeg, dNeg, P, N32, V32, linZ, scaleX, biasX, scaleY, biasY,
        dMin, dMax, radiusM2, startM, invFalloffSpan, sinBias2, cosMinH1, cosH1,
      );
    }

    // Fast path: when neither horizon rose above the tangent floor, slice visibility is identically 1.0
    // (defers fastAcos(cosGamma) and tangent arc integration to occluded pixels only).
    var sliceVis: gt_f = gt_f(1.0);
    if (cosH1 > cosMinH1 || cosH2 > cosMaxH2) {
      let n = clamp(sinSign * fastAcos(cosGamma), -nLimit, nLimit);
      let minH1 = n - gt_f(HALF_PI);
      let maxH2 = n + gt_f(HALF_PI);
      let rawH1 = select(
        minH1,
        -fastAcos(clamp(cosH1, gt_f(-1.0), gt_f(1.0))) - biasRad,
        cosH1 > cosMinH1,
      );
      let rawH2 = select(
        maxH2,
        fastAcos(clamp(cosH2, gt_f(-1.0), gt_f(1.0))) + biasRad,
        cosH2 > cosMaxH2,
      );
      // Apply subtle horizon angle bias only away from the tangent plane to eliminate flat-plane striping.
      let h1 = min(gt_f(0.0), max(minH1, rawH1));
      let h2 = max(gt_f(0.0), min(maxH2, rawH2));
      let maxVis = cosN + n * sinN;
      sliceVis = clamp(
        (integrateHalfArcTrig(h1, n, cosN, sinN) + integrateHalfArcTrig(h2, n, cosN, sinN)) /
          max(gt_f(1e-3), maxVis),
        gt_f(0.0),
        gt_f(1.0),
      );
    }
    if (slices == 1u) {
      singleRawAo = clamp(f32(sliceVis), 0.0, 1.0);
      break;
    }
    let projNLen = projNLen2 * invProjN;
    visSum = visSum + f32(projNLen * sliceVis);
    weightSum = weightSum + f32(projNLen);
  }

  let rawAo = select(
    select(1.0, clamp(visSum / max(weightSum, 1e-4), 0.0, 1.0), weightSum > 1e-4),
    singleRawAo,
    slices == 1u,
  );
  var ao: f32 = 1.0;
  if (rawAo < 0.9999) {
    let fadeEndSafe = max(fadeEnd, fadeStart + 1.0);
    let distFade = smoothstep(fadeStart, fadeEndSafe, linZ);
    var gradedAo = rawAo;
    if (abs(cfg.grading.x - 1.0) >= 1e-3) {
      if (rawAo > 1e-6) {
        gradedAo = exp2(log2(max(rawAo, 1e-6)) * max(cfg.grading.x, 0.01));
      } else {
        gradedAo = 0.0;
      }
    }
    ao = mix(gradedAo, 1.0, distFade);
  }
  textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(ao, linZ), 0u, 0u, 0u));
}

// @gtao-bilat-begin
// 18x10 unpacked shared tile (16x8 workgroup + 1-texel apron) reduces apron amplification
// from 1.56x to 1.41x and doubles horizontal coalescing (720 B when shader-f16 is active).
var<workgroup> tileAoZ: array<bilat_v2, 180>;

@compute @workgroup_size(16, 8)
fn csTemporalBilateral(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let halfSizeI = vec2<i32>(i32(cfg.dims.x), i32(cfg.dims.y));
  let maxHalf = max(halfSizeI - vec2<i32>(1), vec2<i32>(0));
  let tileOrigin = vec2<i32>(wid.xy * vec2<u32>(16u, 8u)) - vec2<i32>(1);

  // Uniform cooperative load + unpack of all 180 texels before barrier (no divergent early exit).
  for (var slot: u32 = lidx; slot < 180u; slot = slot + 128u) {
    let ty = i32(slot / 18u);
    let tx = i32(slot % 18u);
    let sc = clamp(tileOrigin + vec2<i32>(tx, ty), vec2<i32>(0), maxHalf);
    tileAoZ[slot] = bilat_v2(unpack2x16float(textureLoad(auxIn, sc, 0).r));
  }
  workgroupBarrier();

  if (gid.x >= cfg.dims.x || gid.y >= cfg.dims.y) {
    return;
  }
  let coord = vec2<i32>(gid.xy);
  let lx = i32(lid.x) + 1;
  let ly = i32(lid.y) + 1;
  let rowC = ly * 18 + lx;
  let center = tileAoZ[rowC];
  let centerAo = gt_f(center.x);
  let centerZ = f32(center.y);

  if (centerZ >= MAX_PACKED_DEPTH_M * 0.99 || centerZ >= cfg.temporalParams.y) {
    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));
    return;
  }

  let n0 = tileAoZ[rowC - 18];
  let n1 = tileAoZ[rowC - 1];
  let n2 = tileAoZ[rowC + 1];
  let n3 = tileAoZ[rowC + 18];
  let d0 = tileAoZ[rowC - 19];
  let d1 = tileAoZ[rowC - 17];
  let d2 = tileAoZ[rowC + 17];
  let d3 = tileAoZ[rowC + 19];
  let axAo = gt_v4(gt_f(n0.x), gt_f(n1.x), gt_f(n2.x), gt_f(n3.x));
  let diAo = gt_v4(gt_f(d0.x), gt_f(d1.x), gt_f(d2.x), gt_f(d3.x));
  let axMin = min(min(axAo.x, axAo.y), min(axAo.z, axAo.w));
  let diMin = min(min(diAo.x, diAo.y), min(diAo.z, diAo.w));
  if (centerAo >= gt_f(0.9999) && min(axMin, diMin) >= gt_f(0.9999)) {
    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));
    return;
  }

  // Depth-aware 3x3 Gaussian-bilateral spatial denoise + variance bounds for temporal clamping.
  let depthSigma = max(0.12, centerZ * 0.05);
  let depthK = -INV_LN2 / (depthSigma * depthSigma);
  let maxDiffZ = 2.2 * depthSigma;
  let axDz = abs(vec4<f32>(f32(n0.y), f32(n1.y), f32(n2.y), f32(n3.y)) - centerZ);
  let diDz = abs(vec4<f32>(f32(d0.y), f32(d1.y), f32(d2.y), f32(d3.y)) - centerZ);
  let axW = gt_v4(exp2((axDz * axDz) * depthK) * 0.5);
  let diW = gt_v4(exp2((diDz * diDz) * depthK) * 0.25);
  let ones4 = gt_v4(gt_f(1.0));
  let aoAccum = centerAo + dot(axAo, axW) + dot(diAo, diW);
  let wAccum = gt_f(1.0) + dot(axW, ones4) + dot(diW, ones4);
  let axC = select(gt_v4(centerAo), axAo, axDz < vec4<f32>(maxDiffZ));
  let diC = select(gt_v4(centerAo), diAo, diDz < vec4<f32>(maxDiffZ));
  let m1 = f32(centerAo) + f32(dot(axC, ones4)) + f32(dot(diC, ones4));
  let axC32 = vec4<f32>(axC);
  let diC32 = vec4<f32>(diC);
  let m2 = f32(centerAo) * f32(centerAo) + dot(axC32, axC32) + dot(diC32, diC32);

  let spatialAo = aoAccum / max(gt_f(1e-4), wAccum);
  var finalAo: gt_f = spatialAo;

  // When the entire 3x3 neighborhood is open unoccluded surface (m1 >= 8.999 -> mean >= 0.99988, sigma ~ 0),
  // variance clamping pins history within [0.999, 1.0], bypassing motionTex & historyPrev bandwidth cleanly.
  if ((cfg.controls.w & 1u) != 0u && m1 < 8.999) {
    let maxFull = max(vec2<i32>(i32(cfg.dims.z) - 1, i32(cfg.dims.w) - 1), vec2<i32>(0));
    let fullCoord = min(coord * 2, maxFull);
    let motion = textureLoad(motionTex, fullCoord, 0).rg;
    let halfSizeF = max(vec2<f32>(halfSizeI), vec2<f32>(1.0));
    let uv = (vec2<f32>(coord) + vec2<f32>(0.5)) / halfSizeF;
    var prevUv = uv - motion;
    // Compatibility with render-taa MOTION_CLEAR_VALUE = (2, 2): fall back to static depth reprojection.
    if (abs(motion.x) >= 1.5 || abs(motion.y) >= 1.5) {
      let fullUv =
        (vec2<f32>(fullCoord) + vec2<f32>(0.5)) /
        max(vec2<f32>(f32(cfg.dims.z), f32(cfg.dims.w)), vec2<f32>(1.0));
      let ndcX = fullUv.x * 2.0 - 1.0 - frame.jitter.x;
      let ndcY = 1.0 - fullUv.y * 2.0 - frame.jitter.y;
      let camRel =
        cfg.camRightAndInvFa.xyz * (ndcX * cfg.camRightAndInvFa.w * centerZ) +
        cfg.camUpAndInvF.xyz * (ndcY * cfg.camUpAndInvF.w * centerZ) +
        cfg.camFwdAndF.xyz * centerZ;
      let prevClip = frame.prevViewProj * vec4<f32>(camRel, 1.0);
      if (prevClip.w > 1e-5) {
        let pNdc = prevClip.xy / prevClip.w;
        prevUv = vec2<f32>(pNdc.x * 0.5 + 0.5, 0.5 - pNdc.y * 0.5);
      } else {
        prevUv = vec2<f32>(-1.0, -1.0);
      }
    }
    if (prevUv.x >= 0.0 && prevUv.x <= 1.0 && prevUv.y >= 0.0 && prevUv.y <= 1.0) {
      let prevCoord = clamp(vec2<i32>(floor(prevUv * halfSizeF)), vec2<i32>(0), maxHalf);
      let prev = unpack2x16float(textureLoad(historyPrev, prevCoord, 0).r);
      let relErr = abs(prev.y - centerZ);
      if (relErr <= max(0.15, centerZ * 0.08)) {
        let mean = m1 * (1.0 / 9.0);
        let sigma = sqrt(max(0.0, m2 * (1.0 / 9.0) - mean * mean));
        let gamma = max(cfg.temporalParams.w, 0.0);
        let prevClamped = gt_f(clamp(prev.x, max(0.0, mean - gamma * sigma), min(1.0, mean + gamma * sigma)));
        finalAo = mix(prevClamped, spatialAo, gt_f(cfg.temporalParams.z));
      }
    }
  }

  textureStore(packedOut, coord, vec4<u32>(packAoDepth(f32(finalAo), centerZ), 0u, 0u, 0u));
}
// @gtao-bilat-end
