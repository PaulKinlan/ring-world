// Hierarchical-depth screen-space reflections (water + hero wet opaque surfaces) with smooth
// fallback to the pre-filtered octahedral sky-and-arch probe and 3x3-clamped temporal resolve.
// Composed with FRAME_UNIFORMS_WGSL, OCTAHEDRAL_WGSL, and DEPTH_RECONSTRUCT_WGSL in ssr.ts.
//
// Water origin precision (#349, decision 2026-12-08-water-surface-depth-precision): reads the
// full-precision `r32float` `waterDepth` target (reversed-Z clip depth `in.pos.z`, `0.0` = no
// water) when bound (`flags.x > 0.5`), or falls back to exact Citardauq inner-cylinder / plane
// intersection (`water.x = relH`). `waterSurface` (`rgba8unorm`) packs `.rg` = octahedral
// normal, `.b` = roughness or foam mask, and `.a` = water kind/flags (`0.0` = no water).

struct SsrParams {
  // xy: reflection texture size, zw: 1 / reflection texture size
  reflSize: vec4<f32>,
  // xy: scene internal size, zw: 1 / scene internal size
  sceneSize: vec4<f32>,
  // x: waterHeightCamRelM (float64-differenced), y: ringRadiusM, z: maxTraceDistM, w: edgeMargin
  water: vec4<f32>,
  // x: maxSteps, y: binarySteps, z: maxRoughness, w: defaultWaterRoughness
  trace: vec4<f32>,
  // x: useWaterDepthTex (0/1), y: probeOnly (0/1), z: temporalAlpha (0..0.95), w: jitterFrame
  flags: vec4<f32>,
  // x: hizMip1Width, y: hizMip1Height, z: probeMaxMip (4.0), w: hizEnabled (0/1)
  hiz: vec4<f32>,
  // x: tilesX, y: tilesY, z: quarterTrace (0/1), w: wetClassify (0/1)
  tile: vec4<f32>,
  // x: wetW, y: wetH, z: 1 / wetW, w: 1 / wetH
  wetSize: vec4<f32>,
};

// Pipeline-overridable compile-time constants for resolution and pass-mode specialization.
override SSR_SAME_RES: bool = false;
override SSR_USE_SPEC: bool = false;
override SSR_HIZ_ENABLED: bool = false;
override SSR_TEMPORAL: bool = true;
override SSR_PROBE_ONLY: bool = false;
override SSR_USE_WATER_DEPTH: bool = false;
override SSR_SPEC_HIZ: bool = false;
override SSR_SPEC_WATER_DEPTH: bool = false;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sp: SsrParams;
@group(0) @binding(2) var sceneCopy: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var hizMip1: texture_2d<f32>;
@group(0) @binding(5) var waterSurface: texture_2d<f32>;
@group(0) @binding(6) var waterDepthTex: texture_2d<f32>;
@group(0) @binding(7) var normalRoughness: texture_2d<f32>;
@group(0) @binding(8) var probeTex: texture_2d<f32>;
@group(0) @binding(9) var linSampler: sampler;
@group(0) @binding(10) var probeSampler: sampler;
@group(0) @binding(11) var rawOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(12) var<storage, read_write> wetFlag: atomic<u32>;

@group(1) @binding(0) var<storage, read> waterTiles: array<u32>;
@group(1) @binding(1) var<storage, read> clearWaterTiles: array<u32>;
@group(1) @binding(2) var<storage, read> wetTiles: array<u32>;
@group(1) @binding(3) var<storage, read> clearWetTiles: array<u32>;

// Interleaved gradient noise (Jimenez 2014) for jittered marching when temporal resolve is active.
fn ignNoise(px: vec2<f32>, frameIdx: f32) -> f32 {
  let p = px + vec2<f32>(frameIdx * 5.588238);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn sanitizeSsrRgb(rgb: vec3<f32>) -> vec3<f32> {
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(65504.0));
  return select(
    select(vec3<f32>(0.0), vec3<f32>(65504.0), rgb > vec3<f32>(65504.0)),
    rgb,
    ok,
  );
}

fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb);
}

fn calcEdgeFade(uv: vec2<f32>, margin: f32) -> f32 {
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let m = max(margin, 1e-4);
  return 1.0 - smoothstep(1.0 - m, 1.0, edge);
}

fn calcRoughFade(roughness: f32, maxRough: f32) -> f32 {
  return 1.0 - smoothstep(maxRough * 0.55, max(maxRough, 1e-4), roughness);
}

// Cancellation-free Citardauq ray-cylinder water intersection converging cleanly to `relH / dz`.
fn intersectWaterDist(ray: vec3<f32>) -> f32 {
  let relH = sp.water.x;
  let radius = max(sp.water.y, 1000.0);
  let maxDist = sp.water.z;
  if (abs(relH) < 1e-4) {
    return 0.0;
  }
  if (radius > 1e9) {
    if ((relH < 0.0 && ray.z >= -1e-6) || (relH > 0.0 && ray.z <= 1e-6)) {
      return -1.0;
    }
    let tPlane = relH / ray.z;
    return select(-1.0, tPlane, tPlane >= 0.0 && tPlane <= maxDist);
  }
  let a = ray.x * ray.x + ray.z * ray.z;
  let relRatio = relH / radius;
  let b = (1.0 + relRatio) * ray.z;
  let c = relH * (2.0 + relRatio);
  let disc = b * b - (a / radius) * c;
  if (disc < 0.0) {
    return -1.0;
  }
  let root = sqrt(disc);
  var dist = -1.0;
  if (relH < 0.0 && b < 0.0) {
    dist = (-c) / max(-b + root, 1e-6);
  } else if (relH < 0.0 && a > 1e-12) {
    dist = (b + root) * (radius / a);
  } else if (relH > 0.0 && b > 0.0) {
    dist = c / max(b + root, 1e-6);
  }
  return select(-1.0, dist, dist >= 0.0 && dist <= maxDist);
}

fn refineSsrHit(
  sPrev: vec3<f32>,
  sCur: vec3<f32>,
  sceneDepth: f32,
  stepIdx: i32,
  binSteps: i32,
  sceneSize: vec2<f32>,
  sceneMax: vec2<i32>,
  originDist: f32,
  jit: f32,
  invSteps: f32,
  aMax: f32,
  w0: f32,
  w1: f32,
  startT: f32,
  tEnd: f32,
  maxDist: f32,
  baseWeight: f32,
) -> vec4<f32> {
  let invZ = REVERSED_Z_NEAR_M / vec3<f32>(sCur.z, sceneDepth, max(sPrev.z, 1e-6));
  let spanZ = abs(invZ.x - invZ.z);
  let diff = invZ.x - invZ.y;
  let thickness = max(0.65, spanZ * 1.85 + originDist * 0.015);
  if (diff > thickness) {
    return vec4<f32>(0.0);
  }
  // Pure screen-space binary refinement between sPrev and sCur (zero matrix ops or divisions).
  var lo = sPrev;
  var hi = sCur;
  var hitS = sCur;
  var hitDepth = sceneDepth;
  for (var b = 0; b < binSteps; b++) {
    let mid = 0.5 * (lo + hi);
    let mpx = min(vec2<i32>(mid.xy * sceneSize), sceneMax);
    let md = textureLoad(depthTex, mpx, 0);
    if (md > 1e-6 && mid.z <= md) {
      hi = mid;
      hitS = mid;
      hitDepth = md;
    } else {
      lo = mid;
    }
  }
  let hitInvZ = REVERSED_Z_NEAR_M / vec2<f32>(max(hitS.z, 1e-6), max(hitDepth, 1e-6));
  let finalDiff = abs(hitInvZ.x - hitInvZ.y);
  if (finalDiff > thickness * 1.5) {
    return vec4<f32>(0.0);
  }
  let edgeFade = calcEdgeFade(hitS.xy, sp.water.w);
  let aHit = clamp((f32(stepIdx) + jit) * invSteps * aMax, 0.0, 1.0);
  let uHit = (aHit * w0) / max((1.0 - aHit) * w1 + aHit * w0, 1e-5);
  let hitT = startT + tEnd * uHit;
  let distFade = 1.0 - smoothstep(maxDist * 0.72, maxDist, hitT);
  let conf = clamp(baseWeight * edgeFade * distFade, 0.0, 1.0);
  return vec4<f32>(hitS.xy, conf, 1.0);
}

// Returns vec4(hitUv.x, hitUv.y, confidence, 1 if hit else 0).
fn traceSsr(
  originPos: vec3<f32>,
  originDist: f32,
  viewRay: vec3<f32>,
  reflDir: vec3<f32>,
  roughness: f32,
  pxCoord: vec2<f32>,
  maxStepsCap: i32,
  binStepsCap: i32,
  minStartT: f32,
  useJitter: bool,
) -> vec4<f32> {
  let roughFade = calcRoughFade(roughness, sp.trace.z);
  let facingFade = 1.0 - smoothstep(0.65, 0.95, max(dot(-viewRay, reflDir), 0.0));
  let baseWeight = roughFade * facingFade;
  if ((SSR_USE_SPEC && SSR_PROBE_ONLY) || sp.flags.y > 0.5 || baseWeight <= 0.002) {
    return vec4<f32>(0.0);
  }

  let steps = clamp(i32(sp.trace.x), 1, maxStepsCap);
  let binSteps = clamp(i32(sp.trace.y), 0, binStepsCap);
  let startT = max(minStartT, originDist * 0.004);
  let maxDist = max(sp.water.z, startT * 2.0);

  // Project ray endpoints once and march linearly in screen-space (u, v, reversedZ):
  // projective geometry preserves 3D lines as straight lines in (u, v, z_ndc), eliminating
  // per-step mat4 multiplies, perspective divides, sub-pixel clustering, and vanishing-point stalls.
  let clip0 = frame.viewProj * vec4<f32>(originPos + reflDir * startT, 1.0);
  if (clip0.w <= 1e-4) {
    return vec4<f32>(0.0);
  }
  let clipD = frame.viewProj * vec4<f32>(reflDir, 0.0);
  var tEnd = maxDist - startT;
  if (clip0.w + clipD.w * tEnd < 0.05) {
    tEnd = (0.05 - clip0.w) / min(clipD.w, -1e-6);
  }
  if (tEnd <= 0.0) {
    return vec4<f32>(0.0);
  }
  let clip1 = clip0 + clipD * tEnd;
  let w0 = clip0.w;
  let w1 = clip1.w;
  let invW0 = 1.0 / w0;
  let invW1 = 1.0 / w1;
  let uv0 = vec2<f32>(clip0.x * invW0 * 0.5 + 0.5, 0.5 - clip0.y * invW0 * 0.5);
  if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
    return vec4<f32>(0.0);
  }
  let uv1 = vec2<f32>(clip1.x * invW1 * 0.5 + 0.5, 0.5 - clip1.y * invW1 * 0.5);
  let s0 = vec3<f32>(uv0, clip0.z * invW0);
  let s1 = vec3<f32>(uv1, clip1.z * invW1);
  let dsFull = s1 - s0;

  var aMax = 1.0;
  if (dsFull.x > 1e-6) {
    aMax = min(aMax, (0.9999 - s0.x) / dsFull.x);
  } else if (dsFull.x < -1e-6) {
    aMax = min(aMax, (0.0001 - s0.x) / dsFull.x);
  }
  if (dsFull.y > 1e-6) {
    aMax = min(aMax, (0.9999 - s0.y) / dsFull.y);
  } else if (dsFull.y < -1e-6) {
    aMax = min(aMax, (0.0001 - s0.y) / dsFull.y);
  }
  if (aMax <= 0.0) {
    return vec4<f32>(0.0);
  }
  let ds = dsFull * aMax;
  let pxDelta = abs(ds.xy * sp.sceneSize.xy);
  let pxLen = max(pxDelta.x, pxDelta.y);
  let effSteps = clamp(i32(ceil(pxLen * 0.5)), 1, steps);
  let invSteps = 1.0 / f32(effSteps);
  let sStep = ds * invSteps;
  let jit = select(0.5, ignNoise(pxCoord, sp.flags.w), useJitter);

  var sPrev = s0;
  var sCur = s0 + sStep * jit;
  let useHiZ = select(sp.hiz.w > 0.5, SSR_HIZ_ENABLED, SSR_USE_SPEC || SSR_SPEC_HIZ);
  let sceneSize = sp.sceneSize.xy;
  let sceneMax = vec2<i32>(i32(sceneSize.x) - 1, i32(sceneSize.y) - 1);

  if (!useHiZ) {
    // 4-wide exact-order parallel depthTex prefetch hides DRAM latency on temporal/wet SSR
    // while keeping exact scalar sCur += sStep addition order and A->B->C->D hit precedence (0 bit diffs).
    var i = 0;
    loop {
      if (i + 3 >= effSteps) {
        break;
      }
      let sA = sCur;
      let sB = sA + sStep;
      let sC = sB + sStep;
      let sD = sC + sStep;
      let dA = textureLoad(depthTex, min(vec2<i32>(sA.xy * sceneSize), sceneMax), 0);
      let dB = textureLoad(depthTex, min(vec2<i32>(sB.xy * sceneSize), sceneMax), 0);
      let dC = textureLoad(depthTex, min(vec2<i32>(sC.xy * sceneSize), sceneMax), 0);
      let dD = textureLoad(depthTex, min(vec2<i32>(sD.xy * sceneSize), sceneMax), 0);
      let hA = dA > 1e-6 && sA.z <= dA;
      let hB = dB > 1e-6 && sB.z <= dB;
      let hC = dC > 1e-6 && sC.z <= dC;
      let hD = dD > 1e-6 && sD.z <= dD;
      if (hA || hB || hC || hD) {
        if (hA) {
          let r = refineSsrHit(
            sPrev, sA, dA, i, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
        if (hB) {
          let r = refineSsrHit(
            sA, sB, dB, i + 1, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
        if (hC) {
          let r = refineSsrHit(
            sB, sC, dC, i + 2, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
        if (hD) {
          let r = refineSsrHit(
            sC, sD, dD, i + 3, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      sPrev = sD;
      sCur = sD + sStep;
      i += 4;
    }
    for (; i < effSteps; i++) {
      let spx = min(vec2<i32>(sCur.xy * sceneSize), sceneMax);
      let sceneDepth = textureLoad(depthTex, spx, 0);
      if (sceneDepth > 1e-6 && sCur.z <= sceneDepth) {
        let r = refineSsrHit(
          sPrev, sCur, sceneDepth, i, binSteps, sceneSize, sceneMax,
          originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
        );
        if (r.w > 0.5) {
          return r;
        }
      }
      sPrev = sCur;
      sCur += sStep;
    }
    return vec4<f32>(0.0);
  }

  let hizSize = sp.hiz.xy;
  let hizMax = vec2<i32>(i32(hizSize.x) - 1, i32(hizSize.y) - 1);
  // 8-wide exact-order parallel hizMip1 prefetch hides texture latency across the
  // 1/16-size L2-resident quarter Hi-Z mip while preserving exact scalar sCur += sStep
  // addition order and A->H hit precedence (0 bit diffs vs scalar Hi-Z march).
  var i = 0;
  loop {
    if (i + 7 >= effSteps) {
      break;
    }
    let sA = sCur;
    let sB = sA + sStep;
    let sC = sB + sStep;
    let sD = sC + sStep;
    let sE = sD + sStep;
    let sF = sE + sStep;
    let sG = sF + sStep;
    let sH = sG + sStep;
    let cA = textureLoad(hizMip1, min(vec2<i32>(sA.xy * hizSize), hizMax), 0).x;
    let cB = textureLoad(hizMip1, min(vec2<i32>(sB.xy * hizSize), hizMax), 0).x;
    let cC = textureLoad(hizMip1, min(vec2<i32>(sC.xy * hizSize), hizMax), 0).x;
    let cD = textureLoad(hizMip1, min(vec2<i32>(sD.xy * hizSize), hizMax), 0).x;
    let cE = textureLoad(hizMip1, min(vec2<i32>(sE.xy * hizSize), hizMax), 0).x;
    let cF = textureLoad(hizMip1, min(vec2<i32>(sF.xy * hizSize), hizMax), 0).x;
    let cG = textureLoad(hizMip1, min(vec2<i32>(sG.xy * hizSize), hizMax), 0).x;
    let cH = textureLoad(hizMip1, min(vec2<i32>(sH.xy * hizSize), hizMax), 0).x;
    let mA = cA > 1e-6 && sA.z <= cA;
    let mB = cB > 1e-6 && sB.z <= cB;
    let mC = cC > 1e-6 && sC.z <= cC;
    let mD = cD > 1e-6 && sD.z <= cD;
    let mE = cE > 1e-6 && sE.z <= cE;
    let mF = cF > 1e-6 && sF.z <= cF;
    let mG = cG > 1e-6 && sG.z <= cG;
    let mH = cH > 1e-6 && sH.z <= cH;
    if (mA || mB || mC || mD || mE || mF || mG || mH) {
      if (mA) {
        let dA = textureLoad(depthTex, min(vec2<i32>(sA.xy * sceneSize), sceneMax), 0);
        if (dA > 1e-6 && sA.z <= dA) {
          let r = refineSsrHit(
            sPrev, sA, dA, i, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mB) {
        let dB = textureLoad(depthTex, min(vec2<i32>(sB.xy * sceneSize), sceneMax), 0);
        if (dB > 1e-6 && sB.z <= dB) {
          let r = refineSsrHit(
            sA, sB, dB, i + 1, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mC) {
        let dC = textureLoad(depthTex, min(vec2<i32>(sC.xy * sceneSize), sceneMax), 0);
        if (dC > 1e-6 && sC.z <= dC) {
          let r = refineSsrHit(
            sB, sC, dC, i + 2, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mD) {
        let dD = textureLoad(depthTex, min(vec2<i32>(sD.xy * sceneSize), sceneMax), 0);
        if (dD > 1e-6 && sD.z <= dD) {
          let r = refineSsrHit(
            sC, sD, dD, i + 3, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mE) {
        let dE = textureLoad(depthTex, min(vec2<i32>(sE.xy * sceneSize), sceneMax), 0);
        if (dE > 1e-6 && sE.z <= dE) {
          let r = refineSsrHit(
            sD, sE, dE, i + 4, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mF) {
        let dF = textureLoad(depthTex, min(vec2<i32>(sF.xy * sceneSize), sceneMax), 0);
        if (dF > 1e-6 && sF.z <= dF) {
          let r = refineSsrHit(
            sE, sF, dF, i + 5, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mG) {
        let dG = textureLoad(depthTex, min(vec2<i32>(sG.xy * sceneSize), sceneMax), 0);
        if (dG > 1e-6 && sG.z <= dG) {
          let r = refineSsrHit(
            sF, sG, dG, i + 6, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
      if (mH) {
        let dH = textureLoad(depthTex, min(vec2<i32>(sH.xy * sceneSize), sceneMax), 0);
        if (dH > 1e-6 && sH.z <= dH) {
          let r = refineSsrHit(
            sG, sH, dH, i + 7, binSteps, sceneSize, sceneMax,
            originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
          );
          if (r.w > 0.5) {
            return r;
          }
        }
      }
    }
    sPrev = sH;
    sCur = sH + sStep;
    i += 8;
  }
  for (; i < effSteps; i++) {
    let hpx = min(vec2<i32>(sCur.xy * hizSize), hizMax);
    let coarseDepth = textureLoad(hizMip1, hpx, 0).x;
    if (coarseDepth <= 1e-6 || sCur.z > coarseDepth) {
      sPrev = sCur;
      sCur += sStep;
      continue;
    }

    let spx = min(vec2<i32>(sCur.xy * sceneSize), sceneMax);
    let sceneDepth = textureLoad(depthTex, spx, 0);
    // Reversed-Z: ray is behind scene iff sCur.z <= sceneDepth.
    if (sceneDepth > 1e-6 && sCur.z <= sceneDepth) {
      let r = refineSsrHit(
        sPrev, sCur, sceneDepth, i, binSteps, sceneSize, sceneMax,
        originDist, jit, invSteps, aMax, w0, w1, startT, tEnd, maxDist, baseWeight,
      );
      if (r.w > 0.5) {
        return r;
      }
    }
    sPrev = sCur;
    sCur += sStep;
  }
  return vec4<f32>(0.0);
}

fn evalWaterSsrSample(
  reflPx: vec2<u32>,
  outPx: vec2<i32>,
  waterPx: vec2<i32>,
  ws: vec4<f32>,
) {
  let pxF = vec2<f32>(reflPx) + vec2<f32>(0.5);
  let waterHalf = (u32(sp.tile.z + 0.5) & 2u) != 0u;
  let waterDims = select(
    vec2<u32>(u32(sp.sceneSize.x), u32(sp.sceneSize.y)),
    (vec2<u32>(u32(sp.sceneSize.x), u32(sp.sceneSize.y)) + vec2<u32>(1u)) >> vec2<u32>(1u),
    waterHalf,
  );
  let invWater = select(sp.sceneSize.zw, vec2<f32>(1.0) / vec2<f32>(waterDims), waterHalf);
  let ndc = pixelToNdc(vec2<f32>(waterPx) + vec2<f32>(0.5), invWater);

  let waveN = octDecode(clamp(ws.rg, vec2<f32>(0.0), vec2<f32>(1.0)));
  let roughness = clamp(max(sp.trace.w, ws.b), 0.0, 1.0);
  let roughFade = calcRoughFade(roughness, sp.trace.z);
  let probeOnlyFlag = (SSR_USE_SPEC && SSR_PROBE_ONLY) || sp.flags.y > 0.5;
  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }

  var originPos = vec3<f32>(0.0);
  var originDist = -1.0;
  var viewRay = vec3<f32>(0.0, 0.0, -1.0);
  if (select(sp.flags.x > 0.5, SSR_USE_WATER_DEPTH, SSR_USE_SPEC || SSR_SPEC_WATER_DEPTH)) {
    let wd = textureLoad(waterDepthTex, waterPx, 0).r;
    if (wd > 1e-6) {
      originPos = unprojectReversedZ(ndc, wd, frame.invViewProj);
      let d2 = dot(originPos, originPos);
      let invD = inverseSqrt(max(d2, 1e-10));
      originDist = d2 * invD;
      viewRay = originPos * invD;
    } else {
      viewRay = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    }
  } else {
    viewRay = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    originDist = intersectWaterDist(viewRay);
    if (originDist >= 0.0) {
      originPos = viewRay * originDist;
    }
  }

  var reflDir = reflect(viewRay, waveN);
  reflDir.z = max(reflDir.z, 0.004);
  reflDir = normalize(reflDir);

  if (originDist < 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }

  let temporalActive = select(sp.flags.z > 0.01, SSR_TEMPORAL, SSR_USE_SPEC);
  // Keep enough march resolution under temporal resolve to catch coastal mountains, islands,
  // and shoreline forests cleanly while Hi-Z mip1 still skips empty sky rays (#1082).
  let waterMaxSteps = select(32, select(16, 10, roughness > 0.15), temporalActive);
  let waterBinSteps = select(6, 3, temporalActive);
  let hit = traceSsr(
    originPos,
    originDist,
    viewRay,
    reflDir,
    roughness,
    pxF,
    waterMaxSteps,
    waterBinSteps,
    0.18,
    temporalActive,
  );
  var outCol: vec3<f32>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
    outCol = mix(probeCol, hitCol, hit.z);
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(outCol, hit.z));
}

fn evalWaterSsrPixel(reflPx: vec2<u32>, outPx: vec2<i32>) {
  let waterHalf = (u32(sp.tile.z + 0.5) & 2u) != 0u;
  let sceneDims = vec2<u32>(u32(sp.sceneSize.x), u32(sp.sceneSize.y));
  let waterDims = select(sceneDims, (sceneDims + vec2<u32>(1u)) >> vec2<u32>(1u), waterHalf);
  var waterPx: vec2<i32>;
  if (!waterHalf && SSR_SAME_RES) {
    waterPx = vec2<i32>(reflPx);
  } else {
    let maxWaterPx = vec2<i32>(i32(waterDims.x) - 1, i32(waterDims.y) - 1);
    let uv = (vec2<f32>(reflPx) + vec2<f32>(0.5)) * sp.reflSize.zw;
    waterPx = clamp(vec2<i32>(uv * vec2<f32>(waterDims)), vec2<i32>(0), maxWaterPx);
  }
  let ws = textureLoad(waterSurface, waterPx, 0);
  if (ws.a <= 0.001) {
    textureStore(rawOut, outPx, vec4<f32>(0.0));
    return;
  }
  evalWaterSsrSample(reflPx, outPx, waterPx, ws);
}

@compute @workgroup_size(8, 8, 1)
fn csClearWaterTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  if ((u32(sp.tile.z + 0.5) & 1u) != 0u) {
    let packed = clearWaterTiles[wid.x];
    let tx = packed & 0xffffu;
    let ty = (packed >> 16u) & 0x7fffu;
    let traceW = (u32(sp.reflSize.x) + 1u) >> 1u;
    let traceH = (u32(sp.reflSize.y) + 1u) >> 1u;
    let px = vec2<u32>(tx * 8u + lid.x, ty * 8u + lid.y);
    if (px.x < traceW && px.y < traceH) {
      textureStore(rawOut, vec2<i32>(px), vec4<f32>(0.0));
    }
    return;
  }
  let packed = clearWaterTiles[wid.x >> 2u];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let sub = wid.x & 3u;
  let px = vec2<u32>(
    tx * 16u + (sub & 1u) * 8u + lid.x,
    ty * 16u + (sub >> 1u) * 8u + lid.y,
  );
  if (px.x < u32(sp.reflSize.x) && px.y < u32(sp.reflSize.y)) {
    textureStore(rawOut, vec2<i32>(px), vec4<f32>(0.0));
  }
}

@compute @workgroup_size(8, 8, 1)
fn csWaterSsr(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let packed = waterTiles[wid.x >> 2u];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let sub = wid.x & 3u;
  let px = vec2<u32>(
    tx * 16u + (sub & 1u) * 8u + lid.x,
    ty * 16u + (sub >> 1u) * 8u + lid.y,
  );
  if (px.x >= outW || px.y >= outH) {
    return;
  }
  evalWaterSsrPixel(px, vec2<i32>(px));
}

fn traceQuarterWaterTexel(rawPx: vec2<u32>, outW: u32, outH: u32, allWater: bool) {
  let baseRefl = rawPx * 2u;
  let maxRefl = vec2<u32>(outW - 1u, outH - 1u);
  let j = u32(sp.flags.w) & 3u;
  var picked = min(baseRefl + vec2<u32>(j & 1u, (j >> 1u) & 1u), maxRefl);
  let waterHalf = (u32(sp.tile.z + 0.5) & 2u) != 0u;
  let sceneDims = vec2<u32>(u32(sp.sceneSize.x), u32(sp.sceneSize.y));
  let waterDims = select(sceneDims, (sceneDims + vec2<u32>(1u)) >> vec2<u32>(1u), waterHalf);
  let waterW = waterDims.x;
  let waterH = waterDims.y;
  let traceW = (outW + 1u) >> 1u;
  let traceH = (outH + 1u) >> 1u;
  if (waterW == traceW && waterH == traceH) {
    let waterPx = vec2<i32>(min(rawPx, vec2<u32>(waterW - 1u, waterH - 1u)));
    let ws = textureLoad(waterSurface, waterPx, 0);
    if (!allWater && ws.a <= 0.001) {
      textureStore(rawOut, vec2<i32>(rawPx), vec4<f32>(0.0));
      return;
    }
    evalWaterSsrSample(picked, vec2<i32>(rawPx), waterPx, ws);
    return;
  }
  let maxWaterPx = vec2<i32>(i32(waterW) - 1, i32(waterH) - 1);
  let waterSizeF = vec2<f32>(waterDims);
  var waterPx: vec2<i32>;
  if (!waterHalf && SSR_SAME_RES) {
    waterPx = vec2<i32>(picked);
  } else {
    let uv = (vec2<f32>(picked) + vec2<f32>(0.5)) * sp.reflSize.zw;
    waterPx = clamp(vec2<i32>(uv * waterSizeF), vec2<i32>(0), maxWaterPx);
  }
  var ws = textureLoad(waterSurface, waterPx, 0);
  if (!allWater && ws.a <= 0.001) {
    var found = false;
    for (var k = 0u; k < 4u; k++) {
      if (k == j) {
        continue;
      }
      let cand = min(baseRefl + vec2<u32>(k & 1u, k >> 1u), maxRefl);
      var cwpx: vec2<i32>;
      if (!waterHalf && SSR_SAME_RES) {
        cwpx = vec2<i32>(cand);
      } else {
        let cuv = (vec2<f32>(cand) + vec2<f32>(0.5)) * sp.reflSize.zw;
        cwpx = clamp(vec2<i32>(cuv * waterSizeF), vec2<i32>(0), maxWaterPx);
      }
      let cws = textureLoad(waterSurface, cwpx, 0);
      if (cws.a > 0.001) {
        picked = cand;
        waterPx = cwpx;
        ws = cws;
        found = true;
        break;
      }
    }
    if (!found) {
      textureStore(rawOut, vec2<i32>(rawPx), vec4<f32>(0.0));
      return;
    }
  }
  evalWaterSsrSample(picked, vec2<i32>(rawPx), waterPx, ws);
}

@compute @workgroup_size(8, 8, 1)
fn csWaterSsrQuarter(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let traceW = (outW + 1u) >> 1u;
  let traceH = (outH + 1u) >> 1u;
  let packed = waterTiles[wid.x];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let rawPx = vec2<u32>(tx * 8u + lid.x, ty * 8u + lid.y);
  if (rawPx.x >= traceW || rawPx.y >= traceH) {
    return;
  }
  traceQuarterWaterTexel(rawPx, outW, outH, allWater);
}

@compute @workgroup_size(8, 4, 1)
fn csWaterSsrChecker(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let traceW = (outW + 1u) >> 1u;
  let traceH = (outH + 1u) >> 1u;
  let packed = waterTiles[wid.x];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let parity = (u32(sp.flags.w) >> 2u) & 1u;
  let odd = (lid.x ^ parity) & 1u;
  let qx = tx * 8u + lid.x;
  let qy = ty * 8u + lid.y * 2u + odd;
  let skipQy = qy ^ 1u;
  if (qx < traceW && skipQy < traceH) {
    textureStore(rawOut, vec2<i32>(i32(qx), i32(skipQy)), vec4<f32>(0.0));
  }
  if (qx >= traceW || qy >= traceH) {
    return;
  }
  traceQuarterWaterTexel(vec2<u32>(qx, qy), outW, outH, allWater);
}

@compute @workgroup_size(8, 8, 1)
fn csClearWetTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let outDims = textureDimensions(rawOut);
  let scaleHalf = u32(sp.wetSize.x) > u32(sp.tile.x) * 8u;
  let packed = clearWetTiles[select(wid.x, wid.x >> 2u, scaleHalf)];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let sub = wid.x & 3u;
  let px = select(
    vec2<u32>(tx * 8u + lid.x, ty * 8u + lid.y),
    vec2<u32>(tx * 16u + (sub & 1u) * 8u + lid.x, ty * 16u + (sub >> 1u) * 8u + lid.y),
    scaleHalf,
  );
  if (px.x < outDims.x && px.y < outDims.y) {
    textureStore(rawOut, vec2<i32>(px), vec4<f32>(0.0));
  }
}

@compute @workgroup_size(8, 8, 1)
fn csWetOpaqueSsr(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let outDims = textureDimensions(rawOut);
  let scaleHalf = u32(sp.wetSize.x) > u32(sp.tile.x) * 8u;
  let packed = wetTiles[select(wid.x, wid.x >> 2u, scaleHalf)];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let sub = wid.x & 3u;
  let outU = select(
    vec2<u32>(tx * 8u + lid.x, ty * 8u + lid.y),
    vec2<u32>(tx * 16u + (sub & 1u) * 8u + lid.x, ty * 16u + (sub >> 1u) * 8u + lid.y),
    scaleHalf,
  );
  var threadWet = false;

  if (outU.x < outDims.x && outU.y < outDims.y) {
    let outPx = vec2<i32>(outU);
    let uv = (vec2<f32>(outU) + vec2<f32>(0.5)) / vec2<f32>(outDims);
    let maxScenePx = vec2<i32>(i32(sp.sceneSize.x) - 1, i32(sp.sceneSize.y) - 1);
    let scenePx = min(vec2<i32>(uv * sp.sceneSize.xy), maxScenePx);
    let nr = textureLoad(normalRoughness, scenePx, 0);
    let wetness = nr.a;
    let roughness = nr.b;
    if (wetness <= 0.01 || roughness > sp.trace.z || wetness * (1.0 - roughness * 0.75) <= 0.002) {
      textureStore(rawOut, outPx, vec4<f32>(0.0));
    } else {
      let sceneDepth = textureLoad(depthTex, scenePx, 0);
      if (sceneDepth <= 1e-6) {
        textureStore(rawOut, outPx, vec4<f32>(0.0));
      } else {
        let pxF = vec2<f32>(scenePx) + vec2<f32>(0.5);
        let ndc = pixelToNdc(pxF, sp.sceneSize.zw);
        let originPos = unprojectReversedZ(ndc, sceneDepth, frame.invViewProj);
        let d2 = dot(originPos, originPos);
        let invD = inverseSqrt(max(d2, 1e-10));
        let originDist = d2 * invD;
        let viewRay = originPos * invD;
        let nrm = octDecode(nr.rg);
        let ndv = max(dot(nrm, -viewRay), 0.0);
        let om = 1.0 - ndv;
        let om2 = om * om;
        let fresnel = (0.04 + 0.96 * (om2 * om2 * om)) * (1.0 - roughness * 0.75);
        let scale = fresnel * wetness;
        if (scale <= 0.002) {
          textureStore(rawOut, outPx, vec4<f32>(0.0));
        } else {
          let reflDir = normalize(reflect(viewRay, nrm));
          let roughFade = calcRoughFade(roughness, sp.trace.z);
          let facingFade = 1.0 - smoothstep(0.65, 0.95, max(dot(-viewRay, reflDir), 0.0));
          var reflCol: vec3<f32>;
          if (
            (SSR_USE_SPEC && SSR_PROBE_ONLY)
            || sp.flags.y > 0.5
            || scale * roughFade * facingFade <= 0.025
          ) {
            reflCol = sampleProbe(reflDir, roughness);
          } else {
            // Bias ray origin slightly off wet opaque surface to clear its own 4x4 Hi-Z cell and avoid self-hits.
            // Wet opaque output is not temporally resolved, so keep step jitter disabled (deterministic 0.5).
            let biasedOrigin = originPos + nrm * max(0.15, originDist * 0.015);
            let wetSteps = select(10, 6, roughness > 0.14);
            let hit = traceSsr(
              biasedOrigin,
              originDist,
              viewRay,
              reflDir,
              roughness,
              pxF,
              wetSteps,
              2,
              0.45,
              false,
            );
            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
                reflCol = mix(probeCol, hitCol, hit.z);
              } else {
                reflCol = probeCol;
              }
            }
          }
          let col = reflCol * scale;
          textureStore(rawOut, outPx, vec4<f32>(col, 1.0));
          if (col.x + col.y + col.z > 1e-5) {
            threadWet = true;
          }
        }
      }
    }
  }
  if (threadWet && atomicLoad(&wetFlag) == 0u) {
    atomicStore(&wetFlag, 1u);
  }
}
