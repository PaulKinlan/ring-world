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
};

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

// Interleaved gradient noise (Jimenez 2014) for jittered marching when temporal resolve is active.
fn ignNoise(px: vec2<f32>, frameIdx: f32) -> f32 {
  let p = px + vec2<f32>(frameIdx * 5.588238);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let uv = octEncode(normalize(dir));
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return textureSampleLevel(probeTex, probeSampler, uv, lod).rgb;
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

fn projectPoint(pos: vec3<f32>) -> vec4<f32> {
  let clip = frame.viewProj * vec4<f32>(pos, 1.0);
  if (clip.w <= 1e-5) {
    return vec4<f32>(-10.0, -10.0, 0.0, clip.w);
  }
  let invW = 1.0 / clip.w;
  let ndc = clip.xy * invW;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  return vec4<f32>(uv, clip.z * invW, clip.w);
}

fn loadSceneDepth(uv: vec2<f32>) -> f32 {
  let maxPx = vec2<i32>(i32(sp.sceneSize.x) - 1, i32(sp.sceneSize.y) - 1);
  let px = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxPx);
  return textureLoad(depthTex, px, 0);
}

fn loadHiZDepth(uv: vec2<f32>) -> f32 {
  let maxPx = vec2<i32>(i32(sp.hiz.x) - 1, i32(sp.hiz.y) - 1);
  let px = clamp(vec2<i32>(uv * sp.hiz.xy), vec2<i32>(0), maxPx);
  return textureLoad(hizMip1, px, 0).x;
}

// Returns vec4(hitUv.x, hitUv.y, confidence, 1 if hit else 0).
fn traceSsr(
  originPos: vec3<f32>,
  originDist: f32,
  viewRay: vec3<f32>,
  reflDir: vec3<f32>,
  roughness: f32,
  pxCoord: vec2<f32>,
) -> vec4<f32> {
  let roughFade = calcRoughFade(roughness, sp.trace.z);
  let facingFade = 1.0 - smoothstep(0.65, 0.95, max(dot(-viewRay, reflDir), 0.0));
  let baseWeight = roughFade * facingFade;
  if (sp.flags.y > 0.5 || baseWeight <= 0.002) {
    return vec4<f32>(0.0);
  }

  let steps = max(i32(sp.trace.x), 1);
  let binSteps = clamp(i32(sp.trace.y), 0, 6);
  let startT = max(0.18, originDist * 0.004);
  let maxDist = max(sp.water.z, startT * 2.0);
  let grow = pow(maxDist / startT, 1.0 / f32(steps));
  let jit = select(0.5, ignNoise(pxCoord, sp.flags.w), sp.flags.z > 0.01);

  var tPrev = startT * 0.5;
  var tCur = startT * mix(1.0, grow, jit);
  let useHiZ = sp.hiz.w > 0.5;

  for (var i = 0; i < steps; i++) {
    let probePos = originPos + reflDir * tCur;
    let proj = projectPoint(probePos);
    if (proj.w <= 0.0 || proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0) {
      break;
    }
    let rayZ = linearDepthFromReversedZ(proj.z);
    let span = tCur - tPrev;

    if (useHiZ && i >= 3 && span > 2.5) {
      let coarseDepth = loadHiZDepth(proj.xy);
      if (coarseDepth <= 1e-6 || proj.z > coarseDepth) {
        tPrev = tCur;
        tCur *= grow;
        continue;
      }
    }

    let sceneDepth = loadSceneDepth(proj.xy);
    if (sceneDepth > 1e-6) {
      let sceneZ = linearDepthFromReversedZ(sceneDepth);
      let diff = rayZ - sceneZ;
      let thickness = max(0.45, span * 1.85 + originDist * 0.01);
      if (diff >= 0.0 && diff <= thickness) {
        // Binary refine between tPrev (in front) and tCur (behind) against full-res depth.
        var lo = tPrev;
        var hi = tCur;
        var hitUv = proj.xy;
        var hitT = tCur;
        for (var b = 0; b < binSteps; b++) {
          let mid = 0.5 * (lo + hi);
          let mp = projectPoint(originPos + reflDir * mid);
          if (mp.w <= 0.0) {
            lo = mid;
            continue;
          }
          let md = loadSceneDepth(mp.xy);
          if (md > 1e-6 && linearDepthFromReversedZ(mp.z) >= linearDepthFromReversedZ(md)) {
            hi = mid;
            hitUv = mp.xy;
            hitT = mid;
          } else {
            lo = mid;
          }
        }
        let finalProj = projectPoint(originPos + reflDir * hitT);
        let finalDepth = loadSceneDepth(hitUv);
        if (finalDepth > 1e-6) {
          let finalDiff = abs(
            linearDepthFromReversedZ(finalProj.z) - linearDepthFromReversedZ(finalDepth),
          );
          if (finalDiff <= thickness * 1.5) {
            let edgeFade = calcEdgeFade(hitUv, sp.water.w);
            let distFade = 1.0 - smoothstep(maxDist * 0.72, maxDist, hitT);
            let conf = clamp(baseWeight * edgeFade * distFade, 0.0, 1.0);
            return vec4<f32>(hitUv, conf, 1.0);
          }
        }
      }
    }
    tPrev = tCur;
    tCur *= grow;
  }
  return vec4<f32>(0.0);
}

@compute @workgroup_size(8, 8, 1)
fn csWaterSsr(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  if (gid.x >= outW || gid.y >= outH) {
    return;
  }
  let pxF = vec2<f32>(gid.xy) + vec2<f32>(0.5);
  let uv = pxF * sp.reflSize.zw;
  let maxScenePx = vec2<i32>(i32(sp.sceneSize.x) - 1, i32(sp.sceneSize.y) - 1);
  let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);

  let ws = textureLoad(waterSurface, scenePx, 0);
  if (ws.a <= 0.001) {
    textureStore(rawOut, vec2<i32>(gid.xy), vec4<f32>(0.0));
    return;
  }

  let ndc = pixelToNdc(vec2<f32>(scenePx) + vec2<f32>(0.5), sp.sceneSize.zw);
  let viewRay = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));

  var originPos = vec3<f32>(0.0);
  var originDist = -1.0;
  if (sp.flags.x > 0.5) {
    let wd = textureLoad(waterDepthTex, scenePx, 0).r;
    if (wd > 1e-6) {
      originPos = unprojectReversedZ(ndc, wd, frame.invViewProj);
      originDist = length(originPos);
    }
  } else {
    originDist = intersectWaterDist(viewRay);
    if (originDist >= 0.0) {
      originPos = viewRay * originDist;
    }
  }

  let waveN = octDecode(clamp(ws.rg, vec2<f32>(0.0), vec2<f32>(1.0)));
  var reflDir = reflect(viewRay, waveN);
  reflDir.z = max(reflDir.z, 0.004);
  reflDir = normalize(reflDir);
  let roughness = clamp(max(sp.trace.w, ws.b), 0.0, 1.0);
  let probeCol = sampleProbe(reflDir, roughness);

  if (originDist < 0.0) {
    textureStore(rawOut, vec2<i32>(gid.xy), vec4<f32>(probeCol, 0.0));
    return;
  }

  let hit = traceSsr(originPos, originDist, viewRay, reflDir, roughness, pxF);
  var outCol = probeCol;
  if (hit.w > 0.5 && hit.z > 0.0) {
    let hitCol = max(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb, vec3<f32>(0.0));
    outCol = mix(probeCol, hitCol, hit.z);
  }
  textureStore(rawOut, vec2<i32>(gid.xy), vec4<f32>(outCol, hit.z));
}

@compute @workgroup_size(8, 8, 1)
fn csWetOpaqueSsr(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outW = u32(sp.sceneSize.x);
  let outH = u32(sp.sceneSize.y);
  if (gid.x >= outW || gid.y >= outH) {
    return;
  }
  let px = vec2<i32>(gid.xy);
  let nr = textureLoad(normalRoughness, px, 0);
  let wetness = nr.a;
  let roughness = nr.b;
  if (wetness <= 0.01 || roughness > sp.trace.z) {
    textureStore(rawOut, px, vec4<f32>(0.0));
    return;
  }
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth <= 1e-6) {
    textureStore(rawOut, px, vec4<f32>(0.0));
    return;
  }
  let pxF = vec2<f32>(gid.xy) + vec2<f32>(0.5);
  let ndc = pixelToNdc(pxF, sp.sceneSize.zw);
  let originPos = unprojectReversedZ(ndc, sceneDepth, frame.invViewProj);
  let originDist = length(originPos);
  let viewRay = originPos / max(originDist, 1e-5);
  let nrm = octDecode(nr.rg);
  let reflDir = normalize(reflect(viewRay, nrm));
  let probeCol = sampleProbe(reflDir, roughness);

  let hit = traceSsr(originPos, originDist, viewRay, reflDir, roughness, pxF);
  var reflCol = probeCol;
  if (hit.w > 0.5 && hit.z > 0.0) {
    let hitCol = max(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb, vec3<f32>(0.0));
    reflCol = mix(probeCol, hitCol, hit.z);
  }
  let ndv = max(dot(nrm, -viewRay), 0.0);
  let fresnel = (0.04 + 0.96 * pow(1.0 - ndv, 5.0)) * (1.0 - roughness * 0.75);
  textureStore(rawOut, px, vec4<f32>(reflCol * fresnel * wetness, 1.0));
}
