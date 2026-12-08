// Half-resolution Ground-Truth Ambient Occlusion (Jimenez et al. 2016) + depth-aware 3x3 spatial
// bilateral filter + motion-reprojected temporal variance clamp in ONE GPUComputePassEncoder.
// Prepended with FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, and OCTAHEDRAL_WGSL.
//
// Packed intermediate/history format is WebGPU-core-portable `r32uint` via pack2x16float(ao, linZ).
// Works directly with Arcward's camera basis (camera.ts: right x up = +forward, reversed Z).

const PI: f32 = 3.141592653589793;
const HALF_PI: f32 = 1.5707963267948966;
const MAX_PACKED_DEPTH_M: f32 = 65000.0;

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
  // x: power, yzw: unused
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

fn loadViewPos(fullCoord: vec2<i32>, invFull: vec2<f32>) -> vec4<f32> {
  let d = textureLoad(depthTex, fullCoord, 0);
  if (d <= 0.0) {
    return vec4<f32>(0.0, 0.0, 1e30, 0.0);
  }
  let linZ = REVERSED_Z_NEAR_M / d;
  let uv = (vec2<f32>(fullCoord) + vec2<f32>(0.5)) * invFull;
  // Remove TAA sub-pixel jitter (`clip.xy += jitter.xy * clip.w`) so horizon math stays unjittered.
  let ndcX = uv.x * 2.0 - 1.0 - frame.jitter.x;
  let ndcY = 1.0 - uv.y * 2.0 - frame.jitter.y;
  return vec4<f32>(
    ndcX * cfg.camRightAndInvFa.w * linZ,
    ndcY * cfg.camUpAndInvF.w * linZ,
    linZ,
    1.0,
  );
}

fn integrateHalfArc(h: f32, n: f32) -> f32 {
  return 0.25 * (-cos(2.0 * h - n) + cos(n) + 2.0 * h * sin(n));
}

fn distanceFalloff(distM: f32, radiusM: f32, startRatio: f32) -> f32 {
  if (distM >= radiusM) {
    return 0.0;
  }
  let startM = radiusM * startRatio;
  if (distM <= startM) {
    return 1.0;
  }
  let inv = 1.0 - (distM - startM) / max(1e-4, radiusM - startM);
  return inv * inv;
}

fn packAoDepth(ao: f32, linZ: f32) -> u32 {
  return pack2x16float(vec2<f32>(clamp(ao, 0.0, 1.0), clamp(linZ, 0.0, MAX_PACKED_DEPTH_M)));
}

@compute @workgroup_size(8, 8)
fn csGtao(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= cfg.dims.x || gid.y >= cfg.dims.y) {
    return;
  }
  let fullSizeI = vec2<i32>(i32(cfg.dims.z), i32(cfg.dims.w));
  let maxFull = fullSizeI - vec2<i32>(1);
  let invFull = vec2<f32>(1.0 / f32(cfg.dims.z), 1.0 / f32(cfg.dims.w));
  // Checkerboard-free texel center inside the 2x2 internal footprint.
  let centerFull = min(vec2<i32>(gid.xy * 2u), maxFull);
  let centerSample = loadViewPos(centerFull, invFull);
  if (centerSample.w <= 0.0) {
    textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(1.0, MAX_PACKED_DEPTH_M), 0u, 0u, 0u));
    return;
  }

  let linZ = centerSample.z;
  let fadeStart = cfg.temporalParams.x;
  let fadeEnd = cfg.temporalParams.y;
  if (linZ >= fadeEnd) {
    textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(1.0, linZ), 0u, 0u, 0u));
    return;
  }

  let P = centerSample.xyz;
  let V = normalize(-P);
  let nr = textureLoad(normalRoughTex, centerFull, 0);
  let nWorld = octDecode(nr.rg);
  let N = normalize(vec3<f32>(
    dot(nWorld, cfg.camRightAndInvFa.xyz),
    dot(nWorld, cfg.camUpAndInvF.xyz),
    dot(nWorld, cfg.camFwdAndF.xyz),
  ));

  let radiusM = cfg.radiusParams.x;
  let falloffStart = cfg.radiusParams.y;
  let maxRadPx = cfg.radiusParams.z;
  let biasRad = cfg.radiusParams.w;
  let sinBias = sin(biasRad);
  let projHalfH = f32(cfg.dims.y) * 0.5 * cfg.camFwdAndF.w;
  let screenRadHalf = clamp((radiusM * projHalfH) / max(0.05, linZ), 1.5, maxRadPx);
  let screenRadFull = screenRadHalf * 2.0;

  let temporalIdx = f32(cfg.controls.z & 15u);
  let pF = vec2<f32>(gid.xy);
  let noisePhi = fract(ignNoise(pF) + temporalIdx * 0.61803398875);
  let noiseStep = fract(ignNoise(pF + vec2<f32>(19.0, 37.0)) + temporalIdx * 0.38196601125);

  let slices = max(1u, cfg.controls.x);
  let steps = max(1u, cfg.controls.y);
  let invSlices = 1.0 / f32(slices);
  let invSteps = 1.0 / f32(steps);
  let centerFullF = vec2<f32>(centerFull);
  let nLimit = HALF_PI - 1e-4;

  var visSum: f32 = 0.0;
  var weightSum: f32 = 0.0;

  for (var sIdx: u32 = 0u; sIdx < slices; sIdx = sIdx + 1u) {
    let phi = (f32(sIdx) + noisePhi) * (PI * invSlices);
    let omega = vec2<f32>(cos(phi), sin(phi));
    // Screen +v runs downward while view +y runs upward.
    let dirStepFull = vec2<f32>(omega.x, -omega.y);

    let dirVec = vec3<f32>(omega.x, omega.y, 0.0);
    let orthoDir = normalize(dirVec - dot(dirVec, V) * V);
    let sliceAxis = normalize(cross(orthoDir, V));
    let projN = N - sliceAxis * dot(N, sliceAxis);
    let projNLen = length(projN);
    if (projNLen <= 1e-4) {
      continue;
    }
    let invProjN = 1.0 / projNLen;
    let cosGamma = clamp(dot(projN, V) * invProjN, -1.0, 1.0);
    let sinSign = select(-1.0, 1.0, dot(projN, orthoDir) >= 0.0);
    let n = clamp(sinSign * acos(cosGamma), -nLimit, nLimit);

    let minH1 = max(-PI, n - HALF_PI);
    let maxH2 = min(PI, n + HALF_PI);
    let cosMinH1 = cos(minH1);
    let cosMaxH2 = cos(maxH2);
    var cosH1 = cosMinH1;
    var cosH2 = cosMaxH2;

    for (var j: u32 = 0u; j < steps; j = j + 1u) {
      let sNorm = (f32(j) + noiseStep) * invSteps;
      // Quadratic distribution concentrates precision on tight contact crevices near trunk bases.
      let offsetPx = max(1.0, sNorm * sNorm * screenRadFull);
      let deltaPx = dirStepFull * offsetPx;

      let cPos = clamp(vec2<i32>(round(centerFullF + deltaPx)), vec2<i32>(0), maxFull);
      let sPos = loadViewPos(cPos, invFull);
      if (sPos.w > 0.0) {
        let diff = sPos.xyz - P;
        let dist2 = dot(diff, diff);
        if (dist2 > 1e-6) {
          let invDist = inverseSqrt(dist2);
          let dirToSample = diff * invDist;
          // Reject samples on/below the tangent plane (prevents grazing flat-plane occlusion from integer pixel snapping).
          if (dot(dirToSample, N) > sinBias) {
            let distM = dist2 * invDist;
            let w = distanceFalloff(distM, radiusM, falloffStart);
            if (w > 0.0) {
              let hCos = dot(dirToSample, V);
              // Distance-attenuated blend back toward the tangent floor removes halos around thin trunks.
              cosH2 = max(cosH2, mix(cosMaxH2, hCos, w));
            }
          }
        }
      }

      let cNeg = clamp(vec2<i32>(round(centerFullF - deltaPx)), vec2<i32>(0), maxFull);
      let sNeg = loadViewPos(cNeg, invFull);
      if (sNeg.w > 0.0) {
        let diff = sNeg.xyz - P;
        let dist2 = dot(diff, diff);
        if (dist2 > 1e-6) {
          let invDist = inverseSqrt(dist2);
          let dirToSample = diff * invDist;
          if (dot(dirToSample, N) > sinBias) {
            let distM = dist2 * invDist;
            let w = distanceFalloff(distM, radiusM, falloffStart);
            if (w > 0.0) {
              let hCos = dot(dirToSample, V);
              cosH1 = max(cosH1, mix(cosMinH1, hCos, w));
            }
          }
        }
      }
    }

    var h1 = -acos(clamp(cosH1, -1.0, 1.0));
    var h2 = acos(clamp(cosH2, -1.0, 1.0));
    // Apply subtle horizon angle bias only away from the tangent plane to eliminate flat-plane striping.
    h1 = min(0.0, max(minH1, h1 - biasRad));
    h2 = max(0.0, min(maxH2, h2 + biasRad));

    let maxVis = cos(n) + n * sin(n);
    let sliceVis = clamp((integrateHalfArc(h1, n) + integrateHalfArc(h2, n)) / max(1e-4, maxVis), 0.0, 1.0);
    visSum = visSum + projNLen * sliceVis;
    weightSum = weightSum + projNLen;
  }

  let rawAo = select(1.0, clamp(visSum / weightSum, 0.0, 1.0), weightSum > 1e-4);
  let distFade = smoothstep(fadeStart, fadeEnd, linZ);
  let gradedAo = select(pow(rawAo, cfg.grading.x), rawAo, abs(cfg.grading.x - 1.0) < 1e-3);
  let ao = mix(gradedAo, 1.0, distFade);
  textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(ao, linZ), 0u, 0u, 0u));
}

// 10x10 shared tile (8x8 workgroup + 1-texel apron) cuts rawTex loads from 576 to 100 per workgroup.
var<workgroup> tileAoZ: array<u32, 100>;

@compute @workgroup_size(8, 8)
fn csTemporalBilateral(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let halfSizeI = vec2<i32>(i32(cfg.dims.x), i32(cfg.dims.y));
  let maxHalf = halfSizeI - vec2<i32>(1);
  let tileOrigin = vec2<i32>(wid.xy * 8u) - vec2<i32>(1);

  // Uniform cooperative load of all 100 packed texels before barrier (no divergent early exit).
  for (var slot: u32 = lidx; slot < 100u; slot = slot + 64u) {
    let ty = i32(slot / 10u);
    let tx = i32(slot % 10u);
    let sc = clamp(tileOrigin + vec2<i32>(tx, ty), vec2<i32>(0), maxHalf);
    tileAoZ[slot] = textureLoad(auxIn, sc, 0).r;
  }
  workgroupBarrier();

  if (gid.x >= cfg.dims.x || gid.y >= cfg.dims.y) {
    return;
  }
  let coord = vec2<i32>(gid.xy);
  let lx = i32(lid.x) + 1;
  let ly = i32(lid.y) + 1;
  let center = unpack2x16float(tileAoZ[ly * 10 + lx]);
  let centerAo = center.x;
  let centerZ = center.y;

  if (centerZ >= MAX_PACKED_DEPTH_M * 0.99 || centerZ >= cfg.temporalParams.y) {
    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));
    return;
  }

  // Depth-aware 3x3 Gaussian-bilateral spatial denoise + variance bounds for temporal clamping.
  let invDepthSigma = 1.0 / max(0.12, centerZ * 0.05);
  var aoAccum: f32 = 0.0;
  var wAccum: f32 = 0.0;
  var m1: f32 = 0.0;
  var m2: f32 = 0.0;

  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    let wy = select(0.5, 1.0, dy == 0);
    let rowBase = (ly + dy) * 10 + lx;
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      let wx = select(0.5, 1.0, dx == 0);
      let s = unpack2x16float(tileAoZ[rowBase + dx]);
      let dz = abs(s.y - centerZ) * invDepthSigma;
      let wDepth = exp(-dz * dz);
      let w = wx * wy * wDepth;
      aoAccum = aoAccum + s.x * w;
      wAccum = wAccum + w;
      let clampedSample = select(centerAo, s.x, dz < 2.2);
      m1 = m1 + clampedSample;
      m2 = m2 + clampedSample * clampedSample;
    }
  }

  let spatialAo = aoAccum / max(1e-4, wAccum);
  var finalAo = spatialAo;

  if ((cfg.controls.w & 1u) != 0u) {
    let maxFull = vec2<i32>(i32(cfg.dims.z) - 1, i32(cfg.dims.w) - 1);
    let fullCoord = min(coord * 2, maxFull);
    let motion = textureLoad(motionTex, fullCoord, 0).rg;
    let uv = (vec2<f32>(coord) + vec2<f32>(0.5)) / vec2<f32>(halfSizeI);
    var prevUv = uv - motion;
    // Compatibility with render-taa MOTION_CLEAR_VALUE = (2, 2): fall back to static depth reprojection.
    if (abs(motion.x) >= 1.5 || abs(motion.y) >= 1.5) {
      let fullUv = (vec2<f32>(fullCoord) + vec2<f32>(0.5)) / vec2<f32>(f32(cfg.dims.z), f32(cfg.dims.w));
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
      let prevCoord = clamp(vec2<i32>(floor(prevUv * vec2<f32>(halfSizeI))), vec2<i32>(0), maxHalf);
      let prev = unpack2x16float(textureLoad(historyPrev, prevCoord, 0).r);
      let relErr = abs(prev.y - centerZ);
      if (relErr <= max(0.15, centerZ * 0.08)) {
        let mean = m1 * (1.0 / 9.0);
        let sigma = sqrt(max(0.0, m2 * (1.0 / 9.0) - mean * mean));
        let gamma = cfg.temporalParams.w;
        let prevClamped = clamp(prev.x, max(0.0, mean - gamma * sigma), min(1.0, mean + gamma * sigma));
        finalAo = mix(prevClamped, spatialAo, cfg.temporalParams.z);
      }
    }
  }

  textureStore(packedOut, coord, vec4<u32>(packAoDepth(finalAo, centerZ), 0u, 0u, 0u));
}
