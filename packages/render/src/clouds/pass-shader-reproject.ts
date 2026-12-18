// Quarter-resolution temporal reprojection and sparse 32x32 tile classifier WGSL (`CLOUD_REPROJECT_*`).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { CLOUD_PASS_UNIFORMS_WGSL } from './pass-shared.ts';
import { CLOUD_MATH_WGSL } from './wgsl-common.ts';

/**
 * Builds the quarter-res cloud temporal reprojection & sparse 32x32 tile classifier WGSL.
 * When `useSubgroups` is true (Refs #4798), packs the 4x4 local tile footprint (16 tiles x 2 bits)
 * into a single `u32` register and reduces via `subgroupOr()`, eliminating `var<workgroup> wgTiles`,
 * workgroup atomics, and both `workgroupBarrier()` stalls for any `subgroup_size`.
 * When `useF16` is true (Refs #4722), runs bounded `[0, 6]` color sanitization, 5-tap cross
 * variance clamping, and temporal blending in native `f16` (`cvec4`), halving register pressure
 * on Apple Metal 3 while keeping ray/depth/projection math in `f32`.
 */
export function buildCloudReprojectWgsl(useSubgroups = false, useF16 = false): string {
  const directives: string[] = [];
  if (useSubgroups) directives.push('enable subgroups;');
  if (useF16) directives.push('enable f16;');
  const enableHeader = directives.length > 0 ? `${directives.join('\n')}\n` : '';
  const f16Aliases = useF16
    ? 'alias cf16 = f16;\nalias cvec3 = vec3<f16>;\nalias cvec4 = vec4<f16>;\n'
    : 'alias cf16 = f32;\nalias cvec3 = vec3<f32>;\nalias cvec4 = vec4<f32>;\n';
  const wgTilesDecl = useSubgroups ? '' : 'var<workgroup> wgTiles: array<atomic<u32>, 16>;\n';
  const entryFn = useSubgroups
    ? /* wgsl */ `
@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(workgroup_id) wgid: vec3<u32>,
  @builtin(subgroup_invocation_id) sgId: u32,
  @builtin(subgroup_size) sgSize: u32,
) {
  let fullW = i32(cu.sizes.x);
  let fullH = i32(cu.sizes.y);
  let qW = i32(cu.sizes.z);
  let qH = i32(cu.sizes.w);
  let coord = vec2<i32>(gid.xy);
  let scaleX = f32(fullW) / f32(max(qW, 1));
  let scaleY = f32(fullH) / f32(max(qH, 1));
  let wgPx0 = max(0, i32(floor((f32(i32(wgid.x) * 8) - 0.5) * scaleX)));
  let wgPy0 = max(0, i32(floor((f32(i32(wgid.y) * 8) - 0.5) * scaleY)));
  let wgTx0 = wgPx0 >> 5;
  let wgTy0 = wgPy0 >> 5;

  let sparseEnabled = cu.hifi.w > 0.5;
  let scissorH = max(0.0, cu.hifi.z);
  let scissorTilesY = (i32(ceil(scissorH)) + 31) >> 5;
  let activeQRows = select(
    0,
    min(qH, i32(ceil(scissorH * cu.sizes.w * cu.invSizes.y)) + 2),
    scissorH > 0.0,
  );
  let tilesX = (fullW + 31) >> 5;
  let tilesY = (fullH + 31) >> 5;
  let maxTileY = min(tilesY, scissorTilesY) - 1;

  var myTileBits: u32 = 0u;
  if (coord.x < qW && coord.y < qH) {
    let res = reprojPixel(coord, qW, qH, activeQRows);
    let outC = res.col;
    let isCloudy = outC.a < cf16(0.9995) || (outC.r + outC.g + outC.b) > cf16(0.0005);
    let tileMask = select(0u, 1u, isCloudy) | select(0u, 2u, !res.pureSky);
    if (sparseEnabled && tileMask != 0u) {
      let px0 = max(0, i32(floor((f32(coord.x) - 0.55) * scaleX)));
      let px1 = min(fullW - 1, i32(floor((f32(coord.x) + 1.55) * scaleX)));
      let py0 = max(0, i32(floor((f32(coord.y) - 0.55) * scaleY)));
      let py1 = min(fullH - 1, i32(floor((f32(coord.y) + 1.55) * scaleY)));
      let tx0 = px0 >> 5;
      let tx1 = px1 >> 5;
      let ty0 = py0 >> 5;
      let ty1 = py1 >> 5;
      for (var ty = ty0; ty <= ty1; ty = ty + 1) {
        let dy = ty - wgTy0;
        if (ty >= 0 && ty <= maxTileY && dy >= 0 && dy < 4) {
          for (var tx = tx0; tx <= tx1; tx = tx + 1) {
            let dx = tx - wgTx0;
            if (tx >= 0 && tx < tilesX && dx >= 0 && dx < 4) {
              myTileBits = myTileBits | (tileMask << u32((dy * 4 + dx) * 2));
            }
          }
        }
      }
    }
  }

  let sgTileBits = subgroupOr(myTileBits);
  if (sparseEnabled && sgTileBits != 0u) {
    for (var i = sgId; i < 16u; i = i + sgSize) {
      let mask = (sgTileBits >> (i * 2u)) & 3u;
      if (mask != 0u) {
        let dx = i32(i & 3u);
        let dy = i32(i >> 2u);
        let tx = wgTx0 + dx;
        let ty = wgTy0 + dy;
        if (tx >= 0 && tx < tilesX && ty >= 0 && ty <= maxTileY) {
          let tIdx = u32(ty * tilesX + tx);
          let prev = atomicOr(&tileFlags[tIdx], mask);
          if ((mask & 1u) != 0u && (prev & 1u) == 0u) {
            let slot = atomicAdd(&drawArgs[1], 1u);
            tileCoords[slot] = (u32(tx) & 0xFFFFu) | ((u32(ty) & 0xFFFFu) << 16u);
          }
        }
      }
    }
  }
}`
    : /* wgsl */ `
@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
  @builtin(workgroup_id) wgid: vec3<u32>,
) {
  if (lidx < 16u) {
    atomicStore(&wgTiles[lidx], 0u);
  }
  workgroupBarrier();

  let fullW = i32(cu.sizes.x);
  let fullH = i32(cu.sizes.y);
  let qW = i32(cu.sizes.z);
  let qH = i32(cu.sizes.w);
  let coord = vec2<i32>(gid.xy);
  let scaleX = f32(fullW) / f32(max(qW, 1));
  let scaleY = f32(fullH) / f32(max(qH, 1));
  let wgPx0 = max(0, i32(floor((f32(i32(wgid.x) * 8) - 0.5) * scaleX)));
  let wgPy0 = max(0, i32(floor((f32(i32(wgid.y) * 8) - 0.5) * scaleY)));
  let wgTx0 = wgPx0 >> 5;
  let wgTy0 = wgPy0 >> 5;

  let sparseEnabled = cu.hifi.w > 0.5;
  let scissorH = max(0.0, cu.hifi.z);
  let scissorTilesY = (i32(ceil(scissorH)) + 31) >> 5;
  let activeQRows = select(
    0,
    min(qH, i32(ceil(scissorH * cu.sizes.w * cu.invSizes.y)) + 2),
    scissorH > 0.0,
  );
  let tilesX = (fullW + 31) >> 5;
  let tilesY = (fullH + 31) >> 5;
  let maxTileY = min(tilesY, scissorTilesY) - 1;

  if (coord.x < qW && coord.y < qH) {
    let res = reprojPixel(coord, qW, qH, activeQRows);
    let outC = res.col;
    let isCloudy = outC.a < cf16(0.9995) || (outC.r + outC.g + outC.b) > cf16(0.0005);
    let tileMask = select(0u, 1u, isCloudy) | select(0u, 2u, !res.pureSky);
    if (sparseEnabled && tileMask != 0u) {
      let px0 = max(0, i32(floor((f32(coord.x) - 0.55) * scaleX)));
      let px1 = min(fullW - 1, i32(floor((f32(coord.x) + 1.55) * scaleX)));
      let py0 = max(0, i32(floor((f32(coord.y) - 0.55) * scaleY)));
      let py1 = min(fullH - 1, i32(floor((f32(coord.y) + 1.55) * scaleY)));
      let tx0 = px0 >> 5;
      let tx1 = px1 >> 5;
      let ty0 = py0 >> 5;
      let ty1 = py1 >> 5;
      for (var ty = ty0; ty <= ty1; ty = ty + 1) {
        let dy = ty - wgTy0;
        if (ty >= 0 && ty <= maxTileY && dy >= 0 && dy < 4) {
          for (var tx = tx0; tx <= tx1; tx = tx + 1) {
            let dx = tx - wgTx0;
            if (tx >= 0 && tx < tilesX && dx >= 0 && dx < 4) {
              atomicOr(&wgTiles[dy * 4 + dx], tileMask);
            }
          }
        }
      }
    }
  }

  workgroupBarrier();
  if (sparseEnabled && lidx < 16u) {
    let mask = atomicLoad(&wgTiles[lidx]);
    if (mask != 0u) {
      let dx = i32(lidx & 3u);
      let dy = i32(lidx >> 2u);
      let tx = wgTx0 + dx;
      let ty = wgTy0 + dy;
      if (tx >= 0 && tx < tilesX && ty >= 0 && ty <= maxTileY) {
        let tIdx = u32(ty * tilesX + tx);
        let prev = atomicOr(&tileFlags[tIdx], mask);
        if ((mask & 1u) != 0u && (prev & 1u) == 0u) {
          let slot = atomicAdd(&drawArgs[1], 1u);
          tileCoords[slot] = (u32(tx) & 0xFFFFu) | ((u32(ty) & 0xFFFFu) << 16u);
        }
      }
    }
  }
}`;

  return /* wgsl */ `${enableHeader}${f16Aliases}
${FRAME_UNIFORMS_WGSL}
${CLOUD_MATH_WGSL}
${CLOUD_PASS_UNIFORMS_WGSL}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cu: CloudPassUniforms;
@group(0) @binding(2) var rawColorTex: texture_2d<f32>;
@group(0) @binding(3) var rawDepthTex: texture_2d<f32>;
@group(0) @binding(4) var histColorTex: texture_2d<f32>;
@group(0) @binding(5) var histDepthTex: texture_2d<f32>;
@group(0) @binding(6) var clampSampler: sampler;
@group(0) @binding(7) var outColor: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var outDepth: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<storage, read_write> drawArgs: array<atomic<u32>>;
@group(0) @binding(10) var<storage, read_write> tileFlags: array<atomic<u32>>;
@group(0) @binding(11) var<storage, read_write> tileCoords: array<u32>;

${wgTilesDecl}struct ReprojOut {
  col: cvec4,
  pureSky: bool,
};

fn sanitizeCloudRgba(c: vec4<f32>) -> vec4<f32> {
  // Ordered comparisons strip NaN/negative/Inf radiance and default poisoned transmittance to clear sky (1.0).
  let rgb = min(select(vec3<f32>(0.0), c.rgb, c.rgb >= vec3<f32>(0.0)), vec3<f32>(100.0));
  let a = select(1.0, clamp(c.a, 0.0, 1.0), c.a >= 0.0);
  return vec4<f32>(rgb, a);
}

fn sanitizeCloudRgbaH(c: vec4<f32>) -> cvec4 {
  return cvec4(sanitizeCloudRgba(c));
}

fn reprojPixel(coord: vec2<i32>, qW: i32, qH: i32, activeQRows: i32) -> ReprojOut {
  if (coord.y >= activeQRows) {
    let c = cvec4(cf16(0.0), cf16(0.0), cf16(0.0), cf16(1.0));
    textureStore(outColor, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, coord, vec4<f32>(0.0, 0.0, 0.0, 0.0));
    return ReprojOut(c, false);
  }
  // Check rawDepthTex BEFORE loading rawColorTex so occluded/shell-miss pixels skip the rgba16float color load.
  // Clear shell-miss pixels write (farKm, farKm, 0, farKm); mark them pureSky so clear edges keep 1-tap composite.
  let farKm = max(cu.range.x, 1000.0) * 0.001 - 0.05;
  let rawD = textureLoad(rawDepthTex, coord, 0);
  if (rawD.z < 0.5) {
    let c = cvec4(cf16(0.0), cf16(0.0), cf16(0.0), cf16(1.0));
    textureStore(outColor, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 0.0, 0.0));
    return ReprojOut(c, rawD.w >= farKm);
  }
  let rawC = sanitizeCloudRgbaH(textureLoad(rawColorTex, coord, 0));
  let pureSky = rawD.w >= farKm;

  let maxFrames = max(cu.temporal.x, 1.0);
  if (cu.temporal.y > 0.5 || maxFrames <= 1.0) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }

  let uv = (vec2<f32>(coord) + vec2<f32>(0.5)) * cu.invSizes.zw;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) + frame.jitter.xy;
  let clip1 = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  if (abs(clip1.w) <= 1e-6) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }
  let rawDir = clip1.xyz / clip1.w;
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }
  let dir = rawDir * inverseSqrt(max(dirLen2, 1e-12));
  let reprojM = rawD.y * 1000.0;
  let marchEndNowM = rawD.x * 1000.0;

  let reprojPos = vec4<f32>(dir * reprojM, 1.0);
  var prevClip = frame.prevViewProj * reprojPos;
  if (cu.temporal.z > 0.5) {
    prevClip = cu.fallbackPrevViewProj * reprojPos;
  }
  if (prevClip.w <= 0.0) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }
  let prevUv = vec2<f32>(
    (prevClip.x / prevClip.w) * 0.5 + 0.5,
    0.5 - (prevClip.y / prevClip.w) * 0.5,
  );
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }

  // Depth-validated 2x2 fetch from history prevents occluded pixels bleeding across edges.
  let fCoord = prevUv * cu.sizes.zw - vec2<f32>(0.5);
  let base = vec2<i32>(floor(fCoord));
  let frac = fract(fCoord);
  let maxIdx = max(vec2<i32>(qW - 1, qH - 1), vec2<i32>(0));

  let c00 = clamp(base, vec2<i32>(0), maxIdx);
  let c10 = clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxIdx);
  let c01 = clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxIdx);
  let c11 = clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxIdx);

  let d00 = textureLoad(histDepthTex, c00, 0);
  let d10 = textureLoad(histDepthTex, c10, 0);
  let d01 = textureLoad(histDepthTex, c01, 0);
  let d11 = textureLoad(histDepthTex, c11, 0);

  let rawEndKm = rawD.x;
  let histTolKm =
    max(CLOUD_HISTORY_DEPTH_TOLERANCE * marchEndNowM, CLOUD_HISTORY_DEPTH_SLACK_M) * 0.001;
  let v00 = d00.z > 0.5 && abs(rawEndKm - d00.x) <= histTolKm;
  let v10 = d10.z > 0.5 && abs(rawEndKm - d10.x) <= histTolKm;
  let v01 = d01.z > 0.5 && abs(rawEndKm - d01.x) <= histTolKm;
  let v11 = d11.z > 0.5 && abs(rawEndKm - d11.x) <= histTolKm;

  var histC = cvec4(cf16(0.0));
  var prevAccum: f32 = 0.0;
  var hasHist = false;

  if (v00 && v10 && v01 && v11) {
    histC = sanitizeCloudRgbaH(textureSampleLevel(histColorTex, clampSampler, prevUv, 0.0));
    prevAccum = min(min(d00.w, d10.w), min(d01.w, d11.w));
    hasHist = true;
  } else {
    let w00 = select(0.0, (1.0 - frac.x) * (1.0 - frac.y), v00);
    let w10 = select(0.0, frac.x * (1.0 - frac.y), v10);
    let w01 = select(0.0, (1.0 - frac.x) * frac.y, v01);
    let w11 = select(0.0, frac.x * frac.y, v11);
    let wSum = w00 + w10 + w01 + w11;
    if (wSum > 1e-4) {
      let invW = 1.0 / wSum;
      var hSum = cvec4(cf16(0.0));
      if (v00) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c00, 0)) * cf16(w00);
      }
      if (v10) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c10, 0)) * cf16(w10);
      }
      if (v01) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c01, 0)) * cf16(w01);
      }
      if (v11) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c11, 0)) * cf16(w11);
      }
      histC = sanitizeCloudRgbaH(vec4<f32>(hSum) * invW);
      prevAccum = (d00.w * w00 + d10.w * w10 + d01.w * w01 + d11.w * w11) * invW;
      hasHist = true;
    }
  }

  if (!hasHist) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }

  let accum = min(prevAccum + 1.0, maxFrames);
  // Seen from above, the quarter-res grid spans large stretches of the deck.
  // Include clear edge pixels too, or filtering only cloudy centres erodes the rim.
  let flightFilter = 0.625 * smoothstep(0.0, 500.0, cu.shell0.x - cu.layer.y);
  if (flightFilter == 0.0 && rawC.a >= cf16(0.9995) && histC.a >= cf16(0.9995)) {
    let c = cvec4(cf16(0.0), cf16(0.0), cf16(0.0), cf16(1.0));
    textureStore(outColor, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, accum));
    return ReprojOut(c, pureSky);
  }

  // Depth-aware 5-tap cross variance clamp (reusing rawC at center) removes drifting-weather trails
  // at 2.25x fewer texture loads than a 3x3 box while preserving temporal jitter smoothing.
  // Bounded [0, 100] color guarantees 5 * s^2 <= 50000 < 65504 so cvec4 accumulation never overflows f16.
  var m1 = rawC;
  var m2 = rawC * rawC;
  var count: cf16 = cf16(1.0);
  let xm = max(coord.x - 1, 0); let xp = min(coord.x + 1, maxIdx.x);
  let ym = max(coord.y - 1, 0); let yp = min(coord.y + 1, maxIdx.y);
  for (var k: i32 = 0; k < 4; k = k + 1) {
    let nc = vec2<i32>(select(coord.x, select(xm, xp, k == 1), k < 2), select(select(ym, yp, k == 3), coord.y, k < 2));
    let nd = textureLoad(rawDepthTex, nc, 0);
    if (nd.z > 0.5 && abs(rawEndKm - nd.x) <= histTolKm) {
      let s = sanitizeCloudRgbaH(textureLoad(rawColorTex, nc, 0)); m1 += s; m2 += s * s; count += cf16(1.0);
    }
  }
  var current = rawC;
  if (count >= cf16(2.0)) {
    let invCount = cf16(1.0) / count;
    let mean = m1 * invCount;
    // Reuse the depth-tested cross: half centre, one eighth per neighbour
    // with all five taps. Filter only the new estimate, never accumulated history.
    current = mix(rawC, mean, cf16(flightFilter));
    let variance = max(m2 * invCount - mean * mean, cvec4(cf16(0.0)));
    let sigma = sqrt(variance) * cf16(1.75);
    histC = clamp(histC, mean - sigma, mean + sigma);
  }

  let alpha = cf16(1.0 / accum);
  let blended = mix(histC, current, alpha);
  let outC = sanitizeCloudRgbaH(vec4<f32>(blended));
  textureStore(outColor, coord, vec4<f32>(outC));
  textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, accum));
  return ReprojOut(outC, pureSky);
}
${entryFn}
`;
}

export const CLOUD_REPROJECT_WGSL = buildCloudReprojectWgsl(false, false);
export const CLOUD_REPROJECT_SUBGROUP_WGSL = buildCloudReprojectWgsl(true, false);
export const CLOUD_REPROJECT_F16_WGSL = buildCloudReprojectWgsl(false, true);
export const CLOUD_REPROJECT_SUBGROUP_F16_WGSL = buildCloudReprojectWgsl(true, true);
