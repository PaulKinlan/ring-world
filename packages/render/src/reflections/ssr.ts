// Hierarchical-depth screen-space reflection engine, reversed-Z max Hi-Z pyramid, temporal
// 3x3-clamped reprojection resolve, and pure CPU geometry helpers (docs/tasks/render-reflections.md).
import {
  FRAME_UNIFORMS_WGSL,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type Quality,
  RENDER_TARGETS,
  renderTargetExtent,
} from '@arcward/core';
import {
  type HdrRgbStorageFormat,
  MAX_RG11B10_FLOAT,
  selectHdrRgbStorageFormat,
} from '../device/capabilities.ts';
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { DEPTH_RECONSTRUCT_WGSL } from '../wgsl/depth.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import hizWgsl from './hiz.wgsl?raw';
import { PROBE_MIPS } from './probe.ts';
import ssrBodyWgsl from './ssr.wgsl?raw';

const REFLECTION_FORMAT = RENDER_TARGETS.reflection.format;

export const HIZ_MAX_MIPS = 6;
export const DEFAULT_EDGE_MARGIN = 0.16;
export const DEFAULT_MAX_ROUGHNESS = 0.55;
export const DEFAULT_MAX_TRACE_DIST_M = 25_000;
export const DEFAULT_TEMPORAL_ALPHA = 0.82;

const WG_SIZE = 8;
const TILE_PX = 16;
const QUARTER_TRACE_MIN_WIDTH = 640;
const CHECKER_TRACE_MIN_WIDTH = 1920;
const SSR_PARAMS_FLOATS = 32; // 8 vec4<f32>
const SSR_PARAMS_BYTES = SSR_PARAMS_FLOATS * 4; // 128
const RESOLVE_PARAMS_BYTES = 32; // 8 u32/f32
const INDIRECT_SLOTS = 7;
const INDIRECT_BYTES = INDIRECT_SLOTS * 16; // 112 bytes (6 compute slots + 1 drawIndirect slot at byte 96)
const WET_DRAW_INDIRECT_OFFSET = 96;
const WET_FLAG_ZERO = new Uint32Array([0]);

export const HIZ_WGSL = hizWgsl;
export const SSR_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  ssrBodyWgsl,
);

function replaceExactOnce(src: string, target: string, replacement: string): string {
  const idx = src.indexOf(target);
  if (idx < 0) {
    throw new Error(`buildSsrWgsl missing expected WGSL slice: ${target.slice(0, 64)}`);
  }
  return `${src.slice(0, idx)}${replacement}${src.slice(idx + target.length)}`;
}

const SSR_STORAGE_DECL = 'var rawOut: texture_storage_2d<rgba16float, write>;';

/**
 * Returns the SSR compute WGSL module, optionally enabling half-precision (`shader-f16`) on
 * HDR probe/color blending while keeping ray marching, depth, and fade math in `f32`, and
 * optionally switching `rawOut` to `rg11b10ufloat` (`-50%` VRAM & bandwidth on RGB-only wet opaque).
 */
export function buildSsrWgsl(
  useShaderF16: boolean,
  storageFormat: HdrRgbStorageFormat = 'rgba16float',
): string {
  const applyFormat = (src: string): string => {
    if (storageFormat !== 'rg11b10ufloat') return src;
    if (!src.includes('65504.0')) {
      throw new Error('buildSsrWgsl missing expected sanitizeSsrRgb 65504.0 clamp');
    }
    return replaceExactOnce(
      src,
      SSR_STORAGE_DECL,
      'var rawOut: texture_storage_2d<rg11b10ufloat, write>;',
    ).replaceAll('65504.0', MAX_RG11B10_FLOAT.toFixed(1));
  };
  if (!useShaderF16) return applyFormat(SSR_WGSL);
  let code = `enable f16;\n${SSR_WGSL}`;
  code = replaceExactOnce(
    code,
    `fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb);
}`,
    `fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f16> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return vec3<f16>(sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb));
}`,
  );
  code = replaceExactOnce(
    code,
    `  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }`,
    `  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));
    return;
  }`,
  );
  code = replaceExactOnce(
    code,
    `  if (originDist < 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }`,
    `  if (originDist < 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));
    return;
  }`,
  );
  code = replaceExactOnce(
    code,
    `  var outCol: vec3<f32>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
    outCol = mix(probeCol, hitCol, hit.z);
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(outCol, hit.z));`,
    `  var outCol: vec3<f16>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
    outCol = mix(probeCol, hitCol, f16(hit.z));
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(outCol), hit.z));`,
  );
  code = replaceExactOnce(code, 'var reflCol: vec3<f32>;', 'var reflCol: vec3<f16>;');
  code = replaceExactOnce(
    code,
    `            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
                reflCol = mix(probeCol, hitCol, hit.z);
              } else {
                reflCol = probeCol;
              }
            }`,
    `            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
                reflCol = mix(probeCol, hitCol, f16(hit.z));
              } else {
                reflCol = probeCol;
              }
            }`,
  );
  code = replaceExactOnce(
    code,
    `          let col = reflCol * scale;
          textureStore(rawOut, outPx, vec4<f32>(col, 1.0));
          if (col.x + col.y + col.z > 1e-5) {`,
    `          let col = reflCol * f16(scale);
          textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(col), 1.0));
          if (col.x + col.y + col.z > 1e-5h) {`,
  );
  return applyFormat(code);
}

const SSR_CLASSIFY_HEADER_WGSL = /* wgsl */ `
struct SsrClassifyParams {
  reflSize: vec4<f32>,
  sceneSize: vec4<f32>,
  water: vec4<f32>,
  trace: vec4<f32>,
  flags: vec4<f32>,
  hiz: vec4<f32>,
  tile: vec4<f32>,
  wetSize: vec4<f32>,
};

@group(0) @binding(0) var<uniform> sp: SsrClassifyParams;
@group(0) @binding(1) var waterSurface: texture_2d<f32>;
@group(0) @binding(2) var normalRoughness: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> indirect: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> tileState: array<u32>;
@group(0) @binding(5) var<storage, read_write> waterTiles: array<u32>;
@group(0) @binding(6) var<storage, read_write> clearWaterTiles: array<u32>;
@group(0) @binding(7) var<storage, read_write> wetTiles: array<u32>;
@group(0) @binding(8) var<storage, read_write> clearWetTiles: array<u32>;
@group(0) @binding(9) var nearestSampler: sampler;
`;

const SSR_CLASSIFY_COMMIT_WGSL = /* wgsl */ `
    let tileIdx = ty * tilesX + tx;
    let prev = tileState[tileIdx];
    let prevW = prev & 3u;
    let curW = (flags & 1u) != 0u;
    let allW = curW && ((flags & 4u) == 0u);
    let packed = (ty << 16u) | tx;
    let packedWater = packed | select(0u, 0x80000000u, allW);
    let quarter = sp.tile.z > 0.5;
    let wStep = select(4u, 1u, quarter);
    if (!wetOnly) {
      if (curW) {
        let rOld = atomicAdd(&indirect[4], wStep);
        waterTiles[select(rOld >> 2u, rOld, quarter)] = packedWater;
      } else if (prevW != 0u) {
        let cOld = atomicAdd(&indirect[12], wStep);
        clearWaterTiles[select(cOld >> 2u, cOld, quarter)] = packed;
      }
    }

    let prevWet = (prev >> 2u) & 1u;
    let curWet = (flags & 2u) != 0u;
    let wetStep = select(1u, 4u, scaleWetHalf);
    if (curWet) {
      let wOld = atomicAdd(&indirect[16], wetStep);
      wetTiles[select(wOld, wOld >> 2u, scaleWetHalf)] = packed;
      let _dOld = atomicAdd(&indirect[25], 1u);
    } else if (prevWet != 0u) {
      let cwOld = atomicAdd(&indirect[20], wetStep);
      clearWetTiles[select(cwOld, cwOld >> 2u, scaleWetHalf)] = packed;
    }

    if ((curW || curWet) && sp.hiz.w > 0.5) {
      let hizWgX = (u32(sp.hiz.x) + 7u) >> 3u;
      atomicStore(&indirect[0], hizWgX);
    }

    let nextW = ((prevW & 1u) << 1u) | select(0u, 1u, curW);
    let nextWet = select(0u, 4u, curWet);
    tileState[tileIdx] = nextW | nextWet;
`;

/**
 * Builds the 16x16 active/transition tile classifier WGSL (`csClassifyTiles`).
 * When `useSubgroups` is true (requires `subgroups` with `subgroupMinSize >= 32`, Refs #4798),
 * packs two independent 32-lane 16x16 tiles into each `(64, 1, 1)` workgroup (halving dispatch
 * count along X), pipelines both vertical `textureGather` quads (ILP=2), and reduces `localBits`
 * via `subgroupOr` / `subgroupShuffleXor` with zero `var<workgroup>`, zero `workgroupBarrier()`,
 * and zero workgroup atomics.
 */
export function buildSsrClassifyWgsl(useSubgroups = false): string {
  if (!useSubgroups) {
    return /* wgsl */ `${SSR_CLASSIFY_HEADER_WGSL}
var<workgroup> wgFlags: atomic<u32>;

@compute @workgroup_size(8, 8, 1)
fn csClassifyTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
) {
  if (lidx == 0u) {
    atomicStore(&wgFlags, 0u);
  }
  workgroupBarrier();

  let tx = wid.x;
  let ty = wid.y;
  let tilesX = u32(sp.tile.x);
  let tilesY = u32(sp.tile.y);
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let sceneW = u32(sp.sceneSize.x);
  let sceneH = u32(sp.sceneSize.y);
  let maxScenePx = vec2<i32>(i32(sceneW) - 1, i32(sceneH) - 1);
  let wetW = u32(sp.wetSize.x);
  let wetH = u32(sp.wetSize.y);
  let scaleWetHalf = wetW > tilesX * 8u;

  var foundW = false;
  var foundWet = false;
  var hasDry = false;
  let wantWet = sp.tile.w > 0.5;
  let wetOnly = sp.tile.w > 1.5;

  if (tx < tilesX && ty < tilesY) {
    if (!wetOnly) {
      let bx = tx * 16u + lid.x * 2u;
      let by = ty * 16u + lid.y * 2u;
      if (outW == sceneW && outH == sceneH && bx + 1u < outW && by + 1u < outH) {
        let gUv = vec2<f32>(f32(bx + 1u), f32(by + 1u)) * sp.sceneSize.zw;
        let wsA = textureGather(3, waterSurface, nearestSampler, gUv);
        let hit4 = wsA > vec4<f32>(0.001);
        foundW = any(hit4);
        hasDry = !all(hit4);
      } else {
        if (bx + 1u >= outW || by + 1u >= outH) {
          hasDry = true;
        }
        for (var dy = 0u; dy < 2u; dy++) {
          let py = by + dy;
          if (py >= outH) {
            continue;
          }
          for (var dx = 0u; dx < 2u; dx++) {
            let px = bx + dx;
            if (px >= outW) {
              continue;
            }
            let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * sp.reflSize.zw;
            let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
            if (textureLoad(waterSurface, scenePx, 0).a > 0.001) {
              foundW = true;
            } else {
              hasDry = true;
            }
          }
        }
      }
    }

    if (wantWet) {
      if (!scaleWetHalf) {
        let wetPx = vec2<u32>(tx * 8u + lid.x, ty * 8u + lid.y);
        if (wetPx.x < wetW && wetPx.y < wetH) {
          let uv = (vec2<f32>(wetPx) + vec2<f32>(0.5)) * sp.wetSize.zw;
          let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
          let nr = textureLoad(normalRoughness, scenePx, 0);
          if (nr.a > 0.01 && nr.b <= sp.trace.z) {
            foundWet = true;
          }
        }
      } else {
        let wbx = tx * 16u + lid.x * 2u;
        let wby = ty * 16u + lid.y * 2u;
        for (var dy = 0u; dy < 2u; dy++) {
          let wy = wby + dy;
          if (wy >= wetH) {
            continue;
          }
          for (var dx = 0u; dx < 2u; dx++) {
            let wx = wbx + dx;
            if (wx >= wetW) {
              continue;
            }
            let uv = (vec2<f32>(f32(wx), f32(wy)) + vec2<f32>(0.5)) * sp.wetSize.zw;
            let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
            let nr = textureLoad(normalRoughness, scenePx, 0);
            if (nr.a > 0.01 && nr.b <= sp.trace.z) {
              foundWet = true;
            }
          }
        }
      }
    }
  }

  let localBits = u32(foundW) | (u32(foundWet) << 1u) | (u32(hasDry) << 2u);
  if (localBits != 0u) {
    atomicOr(&wgFlags, localBits);
  }
  workgroupBarrier();

  if (lidx == 0u && tx < tilesX && ty < tilesY) {
    let flags = atomicLoad(&wgFlags);${SSR_CLASSIFY_COMMIT_WGSL}
  }
}
`;
  }

  return /* wgsl */ `enable subgroups;
${SSR_CLASSIFY_HEADER_WGSL}
// Two-tile-per-workgroup SIMD32+ classifier (64 threads = 2 independent 32-lane 16x16 tiles):
// halves threadgroup dispatch count (7,220 vs 14,440 WGs at Retina 2429x1518), pipelines both
// vertical textureGather quads per lane (ILP=2), and reduces via subgroupOr (SIMD32) or
// 5-step subgroupShuffleXor (Wave64+) with zero shared memory and zero barrier stalls.
@compute @workgroup_size(64, 1, 1)
fn csClassifyTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
  @builtin(subgroup_invocation_id) sgId: u32,
  @builtin(subgroup_size) sgSize: u32,
) {
  let sg = select(min(subgroupBroadcastFirst(lidx) >> 5u, 1u), sgId >> 5u, sgSize >= 64u);
  let lane = sgId & 31u;
  let lx = lane & 7u;
  let ly = lane >> 3u;
  let tx = wid.x * 2u + sg;
  let ty = wid.y;
  let tilesX = u32(sp.tile.x);
  let tilesY = u32(sp.tile.y);
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let sceneW = u32(sp.sceneSize.x);
  let sceneH = u32(sp.sceneSize.y);
  let maxScenePx = vec2<i32>(i32(sceneW) - 1, i32(sceneH) - 1);
  let wetW = u32(sp.wetSize.x);
  let wetH = u32(sp.wetSize.y);
  let scaleWetHalf = wetW > tilesX * 8u;

  var foundW = false;
  var foundWet = false;
  var hasDry = false;
  let wantWet = sp.tile.w > 0.5;
  let wetOnly = sp.tile.w > 1.5;

  if (tx < tilesX && ty < tilesY) {
    let bx = tx * 16u + lx * 2u;
    let row0 = ly * 2u;
    let row1 = row0 + 1u;
    if (!wetOnly) {
      let by0 = ty * 16u + row0 * 2u;
      let by1 = ty * 16u + row1 * 2u;
      if (outW == sceneW && outH == sceneH && bx + 1u < outW && by1 + 1u < outH) {
        let gUv0 = vec2<f32>(f32(bx + 1u), f32(by0 + 1u)) * sp.sceneSize.zw;
        let gUv1 = vec2<f32>(f32(bx + 1u), f32(by1 + 1u)) * sp.sceneSize.zw;
        let wsA0 = textureGather(3, waterSurface, nearestSampler, gUv0);
        let wsA1 = textureGather(3, waterSurface, nearestSampler, gUv1);
        let hit0 = wsA0 > vec4<f32>(0.001);
        let hit1 = wsA1 > vec4<f32>(0.001);
        foundW = any(hit0) || any(hit1);
        hasDry = !all(hit0) || !all(hit1);
      } else {
        for (var subY = 0u; subY < 2u; subY++) {
          let by = ty * 16u + (row0 + subY) * 2u;
          if (bx + 1u >= outW || by + 1u >= outH) {
            hasDry = true;
          }
          for (var dy = 0u; dy < 2u; dy++) {
            let py = by + dy;
            if (py >= outH) {
              continue;
            }
            for (var dx = 0u; dx < 2u; dx++) {
              let px = bx + dx;
              if (px >= outW) {
                continue;
              }
              let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * sp.reflSize.zw;
              let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
              if (textureLoad(waterSurface, scenePx, 0).a > 0.001) {
                foundW = true;
              } else {
                hasDry = true;
              }
            }
          }
        }
      }
    }

    if (wantWet) {
      if (!scaleWetHalf) {
        let wx = tx * 8u + lx;
        let wy0 = ty * 8u + row0;
        let wy1 = ty * 8u + row1;
        if (wx < wetW && wy0 < wetH) {
          let uv0 = (vec2<f32>(f32(wx), f32(wy0)) + vec2<f32>(0.5)) * sp.wetSize.zw;
          let scenePx0 = clamp(vec2<i32>(uv0 * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
          let nr0 = textureLoad(normalRoughness, scenePx0, 0);
          if (nr0.a > 0.01 && nr0.b <= sp.trace.z) {
            foundWet = true;
          }
        }
        if (wx < wetW && wy1 < wetH) {
          let uv1 = (vec2<f32>(f32(wx), f32(wy1)) + vec2<f32>(0.5)) * sp.wetSize.zw;
          let scenePx1 = clamp(vec2<i32>(uv1 * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
          let nr1 = textureLoad(normalRoughness, scenePx1, 0);
          if (nr1.a > 0.01 && nr1.b <= sp.trace.z) {
            foundWet = true;
          }
        }
      } else {
        for (var subY = 0u; subY < 2u; subY++) {
          let wby = ty * 16u + (row0 + subY) * 2u;
          for (var dy = 0u; dy < 2u; dy++) {
            let wy = wby + dy;
            if (wy >= wetH) {
              continue;
            }
            for (var dx = 0u; dx < 2u; dx++) {
              let wx = bx + dx;
              if (wx >= wetW) {
                continue;
              }
              let uv = (vec2<f32>(f32(wx), f32(wy)) + vec2<f32>(0.5)) * sp.wetSize.zw;
              let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
              let nr = textureLoad(normalRoughness, scenePx, 0);
              if (nr.a > 0.01 && nr.b <= sp.trace.z) {
                foundWet = true;
              }
            }
          }
        }
      }
    }
  }

  let localBits = u32(foundW) | (u32(foundWet) << 1u) | (u32(hasDry) << 2u);
  var flags: u32 = 0u;
  if (sgSize == 32u) {
    flags = subgroupOr(localBits);
  } else {
    var b = localBits;
    b = b | subgroupShuffleXor(b, 1u);
    b = b | subgroupShuffleXor(b, 2u);
    b = b | subgroupShuffleXor(b, 4u);
    b = b | subgroupShuffleXor(b, 8u);
    b = b | subgroupShuffleXor(b, 16u);
    flags = b;
  }

  if (lane == 0u && tx < tilesX && ty < tilesY) {${SSR_CLASSIFY_COMMIT_WGSL}
  }
}
`;
}

/** Tile classifier building compact 16x16 active & transition-clear lists for indirect dispatch. */
export const SSR_CLASSIFY_WGSL = buildSsrClassifyWgsl(false);
/** Zero-barrier SIMD32+ subgroup tile classifier (`enable subgroups;`, Refs #4798). */
export const SSR_CLASSIFY_SUBGROUP_WGSL = buildSsrClassifyWgsl(true);

/** 5-tap cross neighborhood-clamped temporal reflection resolver (runs over active 16x16 tiles). */
const SSR_RESOLVE_BODY_WGSL = /* wgsl */ `
alias sr_hf = f32;
alias sr_hvec3 = vec3<f32>;
alias sr_hvec4 = vec4<f32>;

struct ResolveParams {
  width: u32,
  height: u32,
  alpha: f32,
  quarterTrace: f32,
  sceneW: u32,
  sceneH: u32,
  invSceneW: f32,
  invSceneH: f32,
};

@group(0) @binding(0) var<uniform> rp: ResolveParams;
@group(0) @binding(1) var curTex: texture_2d<f32>;
@group(0) @binding(2) var prevTex: texture_2d<f32>;
@group(0) @binding(3) var motionTex: texture_2d<f32>;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var dstTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var waterSurface: texture_2d<f32>;
@group(0) @binding(7) var nearestSampler: sampler;

@group(1) @binding(0) var<storage, read> waterTiles: array<u32>;
@group(1) @binding(1) var<storage, read> clearWaterTiles: array<u32>;

@compute @workgroup_size(8, 8, 1)
fn csClearResolveTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let quarter = rp.quarterTrace > 0.5;
  let packed = clearWaterTiles[select(wid.x >> 2u, wid.x, quarter)];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  if (quarter) {
    let bx = tx * 16u + lid.x * 2u;
    let by = ty * 16u + lid.y * 2u;
    for (var dy = 0u; dy < 2u; dy++) {
      let py = by + dy;
      if (py >= rp.height) {
        continue;
      }
      for (var dx = 0u; dx < 2u; dx++) {
        let px = bx + dx;
        if (px < rp.width) {
          textureStore(dstTex, vec2<i32>(i32(px), i32(py)), vec4<f32>(0.0));
        }
      }
    }
    return;
  }
  let sub = wid.x & 3u;
  let px = vec2<u32>(
    tx * 16u + (sub & 1u) * 8u + lid.x,
    ty * 16u + (sub >> 1u) * 8u + lid.y,
  );
  if (px.x < rp.width && px.y < rp.height) {
    textureStore(dstTex, vec2<i32>(px), vec4<f32>(0.0));
  }
}

@compute @workgroup_size(8, 8, 1)
fn csResolve(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let packed = waterTiles[wid.x >> 2u];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let sub = wid.x & 3u;
  let pxU = vec2<u32>(
    tx * 16u + (sub & 1u) * 8u + lid.x,
    ty * 16u + (sub >> 1u) * 8u + lid.y,
  );
  if (pxU.x >= rp.width || pxU.y >= rp.height) {
    return;
  }
  let px = vec2<i32>(pxU);
  let uv = (vec2<f32>(pxU) + vec2<f32>(0.5)) / vec2<f32>(f32(rp.width), f32(rp.height));
  if (!allWater) {
    let maxScenePx = vec2<i32>(i32(rp.sceneW) - 1, i32(rp.sceneH) - 1);
    let scenePx = clamp(vec2<i32>(uv * vec2<f32>(f32(rp.sceneW), f32(rp.sceneH))), vec2<i32>(0), maxScenePx);
    if (textureLoad(waterSurface, scenePx, 0).a <= 0.001) {
      textureStore(dstTex, px, vec4<f32>(0.0));
      return;
    }
  }

  let curMax = vec2<i32>(i32(rp.width) - 1, i32(rp.height) - 1);
  let cur = sr_hvec4(textureLoad(curTex, px, 0));
  if (cur.r + cur.g + cur.b + cur.a <= sr_hf(0.0) || rp.alpha <= 0.001) {
    textureStore(dstTex, px, vec4<f32>(cur));
    return;
  }
  let motion = textureSampleLevel(motionTex, linSampler, uv, 0.0).xy;
  let prevUv = uv - motion;
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    textureStore(dstTex, px, vec4<f32>(cur));
    return;
  }
  let rawL = sr_hvec4(textureLoad(curTex, vec2<i32>(max(px.x - 1, 0), px.y), 0));
  let rawR = sr_hvec4(textureLoad(curTex, vec2<i32>(min(px.x + 1, curMax.x), px.y), 0));
  let rawU = sr_hvec4(textureLoad(curTex, vec2<i32>(px.x, max(px.y - 1, 0)), 0));
  let rawD = sr_hvec4(textureLoad(curTex, vec2<i32>(px.x, min(px.y + 1, curMax.y)), 0));
  let nL = select(cur.rgb, rawL.rgb, rawL.r + rawL.g + rawL.b + rawL.a > sr_hf(0.0));
  let nR = select(cur.rgb, rawR.rgb, rawR.r + rawR.g + rawR.b + rawR.a > sr_hf(0.0));
  let nU = select(cur.rgb, rawU.rgb, rawU.r + rawU.g + rawU.b + rawU.a > sr_hf(0.0));
  let nD = select(cur.rgb, rawD.rgb, rawD.r + rawD.g + rawD.b + rawD.a > sr_hf(0.0));
  let boxMin = min(cur.rgb, min(min(nL, nR), min(nU, nD)));
  let boxMax = max(cur.rgb, max(max(nL, nR), max(nU, nD)));
  let prev = sr_hvec4(textureSampleLevel(prevTex, linSampler, prevUv, 0.0));
  let clampedRgb = clamp(prev.rgb, boxMin, boxMax);
  let blend = sr_hf(clamp(rp.alpha, 0.0, 0.95));
  let outRgb = mix(cur.rgb, clampedRgb, blend);
  let outConf = mix(cur.a, prev.a, blend);
  textureStore(dstTex, px, vec4<f32>(sr_hvec4(outRgb, outConf)));
}

// Quarter-trace resolve: one thread per 2x2 output block. The 5-tap cross is read straight from
// curTex (no workgroup staging + barrier: Metal 3 measured -10%..-14% at 1440p, bit-exact), blocks
// with no traced neighbour store their four zeros early, and fully interior temporal blocks resolve
// all four texels in one unrolled step (per-texel uv / prevUv / water test identical to the loop).
@compute @workgroup_size(8, 8, 1)
fn csResolveQuarter(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let packed = waterTiles[wid.x];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let bx = tx * 16u + lid.x * 2u;
  let by = ty * 16u + lid.y * 2u;
  if (bx >= rp.width || by >= rp.height) {
    return;
  }

  let curMax = vec2<i32>(
    i32((rp.width + 1u) >> 1u) - 1,
    i32((rp.height + 1u) >> 1u) - 1,
  );
  let cq = vec2<i32>(i32(tx * 8u + lid.x), i32(ty * 8u + lid.y));
  let cqClamped = min(cq, curMax);
  var cur = sr_hvec4(textureLoad(curTex, cqClamped, 0));
  var curHas = cur.r + cur.g + cur.b + cur.a > sr_hf(0.0);
  let rawL = sr_hvec4(textureLoad(curTex, vec2<i32>(max(cqClamped.x - 1, 0), cqClamped.y), 0));
  let rawR = sr_hvec4(textureLoad(curTex, vec2<i32>(min(cqClamped.x + 1, curMax.x), cqClamped.y), 0));
  let rawU = sr_hvec4(textureLoad(curTex, vec2<i32>(cqClamped.x, max(cqClamped.y - 1, 0)), 0));
  let rawD = sr_hvec4(textureLoad(curTex, vec2<i32>(cqClamped.x, min(cqClamped.y + 1, curMax.y)), 0));
  let hasL = rawL.r + rawL.g + rawL.b + rawL.a > sr_hf(0.0);
  let hasR = rawR.r + rawR.g + rawR.b + rawR.a > sr_hf(0.0);
  let hasU = rawU.r + rawU.g + rawU.b + rawU.a > sr_hf(0.0);
  let hasD = rawD.r + rawD.g + rawD.b + rawD.a > sr_hf(0.0);
  if (!curHas) {
    var sum = vec4<f32>(0.0);
    var cnt = 0.0;
    if (hasL) { sum += vec4<f32>(rawL); cnt += 1.0; }
    if (hasR) { sum += vec4<f32>(rawR); cnt += 1.0; }
    if (hasU) { sum += vec4<f32>(rawU); cnt += 1.0; }
    if (hasD) { sum += vec4<f32>(rawD); cnt += 1.0; }
    if (cnt > 0.0) {
      cur = sr_hvec4(sum / cnt);
      curHas = true;
    }
  }
  let interior = (bx + 1u < rp.width) && (by + 1u < rp.height);
  if (!curHas && interior) {
    let ibx = i32(bx);
    let iby = i32(by);
    textureStore(dstTex, vec2<i32>(ibx, iby), vec4<f32>(0.0));
    textureStore(dstTex, vec2<i32>(ibx + 1, iby), vec4<f32>(0.0));
    textureStore(dstTex, vec2<i32>(ibx, iby + 1), vec4<f32>(0.0));
    textureStore(dstTex, vec2<i32>(ibx + 1, iby + 1), vec4<f32>(0.0));
    return;
  }

  let doTemp = curHas && rp.alpha > 0.001;
  var boxMin = cur.rgb;
  var boxMax = cur.rgb;
  var motion = vec2<f32>(0.0);
  let reflSz = vec2<f32>(f32(rp.width), f32(rp.height));
  let invRefl = vec2<f32>(1.0) / reflSz;
  if (doTemp) {
    let nL = select(cur.rgb, rawL.rgb, hasL);
    let nR = select(cur.rgb, rawR.rgb, hasR);
    let nU = select(cur.rgb, rawU.rgb, hasU);
    let nD = select(cur.rgb, rawD.rgb, hasD);
    boxMin = min(cur.rgb, min(min(nL, nR), min(nU, nD)));
    boxMax = max(cur.rgb, max(max(nL, nR), max(nU, nD)));
    let qUv = clamp((vec2<f32>(f32(bx), f32(by)) + vec2<f32>(1.0)) * invRefl, vec2<f32>(0.0), vec2<f32>(1.0));
    motion = textureSampleLevel(motionTex, linSampler, qUv, 0.0).xy;
  }
  let blend = sr_hf(clamp(rp.alpha, 0.0, 0.95));
  let sceneSz = vec2<f32>(f32(rp.sceneW), f32(rp.sceneH));
  let maxScenePx = vec2<i32>(i32(rp.sceneW) - 1, i32(rp.sceneH) - 1);
  let sameSize = rp.width == rp.sceneW && rp.height == rp.sceneH;

  if (interior && doTemp) {
    let ibx = i32(bx);
    let iby = i32(by);
    let p00 = vec2<i32>(ibx, iby);
    let p10 = vec2<i32>(ibx + 1, iby);
    let p01 = vec2<i32>(ibx, iby + 1);
    let p11 = vec2<i32>(ibx + 1, iby + 1);
    let uv00 = (vec2<f32>(f32(bx), f32(by)) + vec2<f32>(0.5)) * invRefl;
    let uv10 = (vec2<f32>(f32(bx + 1u), f32(by)) + vec2<f32>(0.5)) * invRefl;
    let uv01 = (vec2<f32>(f32(bx), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;
    let uv11 = (vec2<f32>(f32(bx + 1u), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;
    let puv00 = uv00 - motion;
    let puv10 = uv10 - motion;
    let puv01 = uv01 - motion;
    let puv11 = uv11 - motion;

    if (allWater) {
      if (all(puv00 >= vec2<f32>(0.0)) && all(puv11 <= vec2<f32>(1.0))) {
        let prev00 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv00, 0.0));
        let prev10 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv10, 0.0));
        let prev01 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv01, 0.0));
        let prev11 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv11, 0.0));
        let o00 = sr_hvec4(mix(cur.rgb, clamp(prev00.rgb, boxMin, boxMax), blend), mix(cur.a, prev00.a, blend));
        let o10 = sr_hvec4(mix(cur.rgb, clamp(prev10.rgb, boxMin, boxMax), blend), mix(cur.a, prev10.a, blend));
        let o01 = sr_hvec4(mix(cur.rgb, clamp(prev01.rgb, boxMin, boxMax), blend), mix(cur.a, prev01.a, blend));
        let o11 = sr_hvec4(mix(cur.rgb, clamp(prev11.rgb, boxMin, boxMax), blend), mix(cur.a, prev11.a, blend));
        textureStore(dstTex, p00, vec4<f32>(o00));
        textureStore(dstTex, p10, vec4<f32>(o10));
        textureStore(dstTex, p01, vec4<f32>(o01));
        textureStore(dstTex, p11, vec4<f32>(o11));
        return;
      }
    } else {
      var w00 = true;
      var w10 = true;
      var w01 = true;
      var w11 = true;
      if (sameSize) {
        let gUv = vec2<f32>(f32(bx + 1u), f32(by + 1u)) * invRefl;
        let wsA = textureGather(3, waterSurface, nearestSampler, gUv);
        w00 = wsA.w > 0.001;
        w10 = wsA.z > 0.001;
        w01 = wsA.x > 0.001;
        w11 = wsA.y > 0.001;
      } else {
        w00 = textureLoad(waterSurface, clamp(vec2<i32>(uv00 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
        w10 = textureLoad(waterSurface, clamp(vec2<i32>(uv10 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
        w01 = textureLoad(waterSurface, clamp(vec2<i32>(uv01 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
        w11 = textureLoad(waterSurface, clamp(vec2<i32>(uv11 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
      }
      if (!(w00 || w10 || w01 || w11)) {
        textureStore(dstTex, p00, vec4<f32>(0.0));
        textureStore(dstTex, p10, vec4<f32>(0.0));
        textureStore(dstTex, p01, vec4<f32>(0.0));
        textureStore(dstTex, p11, vec4<f32>(0.0));
        return;
      }
      if (all(puv00 >= vec2<f32>(0.0)) && all(puv11 <= vec2<f32>(1.0))) {
        let prev00 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv00, 0.0));
        let prev10 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv10, 0.0));
        let prev01 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv01, 0.0));
        let prev11 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv11, 0.0));
        let o00 = sr_hvec4(mix(cur.rgb, clamp(prev00.rgb, boxMin, boxMax), blend), mix(cur.a, prev00.a, blend));
        let o10 = sr_hvec4(mix(cur.rgb, clamp(prev10.rgb, boxMin, boxMax), blend), mix(cur.a, prev10.a, blend));
        let o01 = sr_hvec4(mix(cur.rgb, clamp(prev01.rgb, boxMin, boxMax), blend), mix(cur.a, prev01.a, blend));
        let o11 = sr_hvec4(mix(cur.rgb, clamp(prev11.rgb, boxMin, boxMax), blend), mix(cur.a, prev11.a, blend));
        textureStore(dstTex, p00, select(vec4<f32>(0.0), vec4<f32>(o00), w00));
        textureStore(dstTex, p10, select(vec4<f32>(0.0), vec4<f32>(o10), w10));
        textureStore(dstTex, p01, select(vec4<f32>(0.0), vec4<f32>(o01), w01));
        textureStore(dstTex, p11, select(vec4<f32>(0.0), vec4<f32>(o11), w11));
        return;
      }
    }
  }

  for (var dy = 0u; dy < 2u; dy++) {
    let py = by + dy;
    if (py >= rp.height) {
      continue;
    }
    for (var dx = 0u; dx < 2u; dx++) {
      let px = bx + dx;
      if (px >= rp.width) {
        continue;
      }
      let pxi = vec2<i32>(i32(px), i32(py));
      let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * invRefl;
      if (!allWater) {
        let scenePx = clamp(vec2<i32>(uv * sceneSz), vec2<i32>(0), maxScenePx);
        if (textureLoad(waterSurface, scenePx, 0).a <= 0.001) {
          textureStore(dstTex, pxi, vec4<f32>(0.0));
          continue;
        }
      }
      if (!doTemp) {
        textureStore(dstTex, pxi, vec4<f32>(cur));
        continue;
      }
      let prevUv = uv - motion;
      if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
        textureStore(dstTex, pxi, vec4<f32>(cur));
        continue;
      }
      let prev = sr_hvec4(textureSampleLevel(prevTex, linSampler, prevUv, 0.0));
      let clampedRgb = clamp(prev.rgb, boxMin, boxMax);
      let outRgb = mix(cur.rgb, clampedRgb, blend);
      let outConf = mix(cur.a, prev.a, blend);
      textureStore(dstTex, pxi, vec4<f32>(sr_hvec4(outRgb, outConf)));
    }
  }
}
`;

/** Builds the SSR temporal resolve WGSL shader with optional `shader-f16` color/confidence math. */
export function buildSsrResolveWgsl(useShaderF16: boolean): string {
  if (!useShaderF16) return SSR_RESOLVE_BODY_WGSL;
  return `enable f16;\n${SSR_RESOLVE_BODY_WGSL.replace('alias sr_hf = f32;', 'alias sr_hf = f16;')
    .replace('alias sr_hvec3 = vec3<f32>;', 'alias sr_hvec3 = vec3<f16>;')
    .replace('alias sr_hvec4 = vec4<f32>;', 'alias sr_hvec4 = vec4<f16>;')}`;
}

export const SSR_RESOLVE_WGSL = buildSsrResolveWgsl(false);
export const SSR_RESOLVE_F16_WGSL = buildSsrResolveWgsl(true);

export const OPAQUE_COMPOSITE_WGSL = /* wgsl */ `
struct CompParams {
  reflSize: vec4<f32>,
};

@group(0) @binding(0) var wetTex: texture_2d<f32>;
@group(0) @binding(1) var wetSampler: sampler;
@group(0) @binding(2) var<uniform> cp: CompParams;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}

@vertex
fn vsWetTile(@builtin(vertex_index) vi: u32, @location(0) packed: u32) -> VOut {
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let u0 = f32(tx * 16u) * cp.reflSize.z;
  let v0 = f32(ty * 16u) * cp.reflSize.w;
  let u1 = min(f32((tx + 1u) * 16u) * cp.reflSize.z, 1.0);
  let v1 = min(f32((ty + 1u) * 16u) * cp.reflSize.w, 1.0);
  var c = vec2<f32>(u0, v0);
  if (vi == 1u || vi == 4u) {
    c = vec2<f32>(u1, v0);
  } else if (vi == 2u || vi == 3u) {
    c = vec2<f32>(u0, v1);
  } else if (vi == 5u) {
    c = vec2<f32>(u1, v1);
  }
  var o: VOut;
  o.pos = vec4<f32>(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0);
  o.uv = c;
  return o;
}

@fragment
fn fsAdd(in: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(wetTex, wetSampler, in.uv, 0.0).rgb;
  return vec4<f32>(c, 0.0);
}
`;

export interface HiZMipSize {
  readonly width: number;
  readonly height: number;
}

export interface SsrTierConfig {
  readonly scale: number;
  readonly maxSteps: number;
  readonly binarySteps: number;
  readonly ssrOpaque: boolean;
}

export interface ProjectedPoint {
  readonly uvX: number;
  readonly uvY: number;
  readonly depth: number;
  readonly clipW: number;
}

export interface FlatMirrorTraceResult {
  readonly mirrorPointCamRel: readonly [number, number, number];
  readonly mirrorUv: readonly [number, number];
  readonly mirrorPx: readonly [number, number];
  readonly reflectedTargetUv: readonly [number, number];
}

function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function clamp(x: number, lo: number, hi: number, fallback = lo): number {
  if (!Number.isFinite(x)) return fallback;
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  const span = edge1 - edge0;
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Returns tier-appropriate SSR resolution, march iteration budget and opaque tracing switch. */
export function ssrConfigForQuality(quality: Quality): SsrTierConfig {
  const level = QUALITY_LEVEL_OF[quality];
  return {
    scale: QUALITY_TIERS[level].reflectionScale,
    maxSteps: level === 'laptop' ? 20 : 32,
    binarySteps: level === 'laptop' ? 4 : 5,
    ssrOpaque: QUALITY_TIERS[level].ssrOpaque,
  };
}

/** Computes progressive half-resolution-rooted Hi-Z mip dimensions (ceiling rounded, >= 1). */
export function computeHiZMips(
  sceneWidth: number,
  sceneHeight: number,
  maxMips: number = HIZ_MAX_MIPS,
): HiZMipSize[] {
  const out: HiZMipSize[] = [];
  let w = Number.isFinite(sceneWidth) && sceneWidth >= 1 ? Math.floor(sceneWidth) : 1;
  let h = Number.isFinite(sceneHeight) && sceneHeight >= 1 ? Math.floor(sceneHeight) : 1;
  const count = Number.isFinite(maxMips)
    ? Math.max(1, Math.min(16, Math.floor(maxMips)))
    : HIZ_MAX_MIPS;
  for (let i = 0; i < count; i++) {
    w = Math.max(1, Math.ceil(w * 0.5));
    h = Math.max(1, Math.ceil(h * 0.5));
    out.push({ width: w, height: h });
  }
  return out;
}

/** Reflects incident direction `incident` (pointing toward surface) about unit `normal`. */
export function reflectDirection(
  incident: readonly [number, number, number],
  normal: readonly [number, number, number],
): [number, number, number] {
  if (
    !Number.isFinite(incident[0]) ||
    !Number.isFinite(incident[1]) ||
    !Number.isFinite(incident[2]) ||
    !Number.isFinite(normal[0]) ||
    !Number.isFinite(normal[1]) ||
    !Number.isFinite(normal[2])
  ) {
    return [0, 0, 1];
  }
  const dot = incident[0] * normal[0] + incident[1] * normal[1] + incident[2] * normal[2];
  const rx = incident[0] - 2 * dot * normal[0];
  const ry = incident[1] - 2 * dot * normal[1];
  const rz = incident[2] - 2 * dot * normal[2];
  const len = Math.max(Math.hypot(rx, ry, rz), 1e-9);
  return [rx / len, ry / len, rz / len];
}

/** Projects a camera-relative 3D point via column-major `viewProj` into screen UV + reversed Z. */
export function projectCamRel(
  pos: readonly [number, number, number],
  viewProj: ArrayLike<number>,
): ProjectedPoint {
  if (!Number.isFinite(pos[0]) || !Number.isFinite(pos[1]) || !Number.isFinite(pos[2])) {
    return { uvX: -10, uvY: -10, depth: 0, clipW: 0 };
  }
  const m = viewProj;
  const x = (m[0] ?? 0) * pos[0] + (m[4] ?? 0) * pos[1] + (m[8] ?? 0) * pos[2] + (m[12] ?? 0);
  const y = (m[1] ?? 0) * pos[0] + (m[5] ?? 0) * pos[1] + (m[9] ?? 0) * pos[2] + (m[13] ?? 0);
  const z = (m[2] ?? 0) * pos[0] + (m[6] ?? 0) * pos[1] + (m[10] ?? 0) * pos[2] + (m[14] ?? 0);
  const w = (m[3] ?? 0) * pos[0] + (m[7] ?? 0) * pos[1] + (m[11] ?? 0) * pos[2] + (m[15] ?? 0);
  if (
    !Number.isFinite(w) ||
    w <= 1e-6 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return { uvX: -10, uvY: -10, depth: 0, clipW: Number.isFinite(w) ? w : 0 };
  }
  return {
    uvX: (x / w) * 0.5 + 0.5,
    uvY: 0.5 - (y / w) * 0.5,
    depth: z / w,
    clipW: w,
  };
}

/** Exact full-precision ray-plane intersection distance in camera-relative local space (#349). */
export function intersectWaterPlaneCamRel(
  rayDir: readonly [number, number, number],
  waterHeightCamRelM: number,
  maxDistM: number = 150_000,
): number {
  if (
    !Number.isFinite(waterHeightCamRelM) ||
    !Number.isFinite(rayDir[2]) ||
    !Number.isFinite(maxDistM)
  ) {
    return -1;
  }
  if (Math.abs(waterHeightCamRelM) < 1e-6) return 0;
  const dz = rayDir[2];
  if ((waterHeightCamRelM < 0 && dz >= -1e-6) || (waterHeightCamRelM > 0 && dz <= 1e-6)) {
    return -1;
  }
  const t = waterHeightCamRelM / dz;
  return t >= 0 && t <= maxDistM ? t : -1;
}

/**
 * Cancellation-free Citardauq ray-cylinder water intersection distance mirroring
 * `intersectWaterDist` in `ssr.wgsl` (#349). Converges smoothly to the flat plane at large `R`.
 */
export function intersectWaterCylinderCamRel(
  rayDir: readonly [number, number, number],
  camHeightM: number,
  waterHeightM: number,
  radiusM: number,
  maxDistM: number = 150_000,
): number {
  if (
    !Number.isFinite(rayDir[0]) ||
    !Number.isFinite(rayDir[1]) ||
    !Number.isFinite(rayDir[2]) ||
    !Number.isFinite(camHeightM) ||
    !Number.isFinite(waterHeightM) ||
    !Number.isFinite(radiusM) ||
    !Number.isFinite(maxDistM)
  ) {
    return -1;
  }
  const relH = waterHeightM - camHeightM;
  const R = Math.max(radiusM, 1000);
  if (Math.abs(relH) < 1e-6) return 0;
  const len = Math.max(Math.hypot(rayDir[0], rayDir[1], rayDir[2]), 1e-12);
  const dx = rayDir[0] / len;
  const dz = rayDir[2] / len;
  const a = dx * dx + dz * dz;
  const relRatio = relH / R;
  const b = (1 + relRatio) * dz;
  const c = relH * (2 + relRatio);
  const disc = b * b - (a / R) * c;
  if (!(disc >= 0)) return -1;
  const root = Math.sqrt(disc);
  let dist = -1;
  if (relH < 0 && b < 0) {
    dist = -c / Math.max(-b + root, 1e-9);
  } else if (relH < 0 && a > 1e-12) {
    dist = (b + root) * (R / a);
  } else if (relH > 0 && b > 0) {
    dist = c / Math.max(b + root, 1e-9);
  }
  return dist >= 0 && dist <= maxDistM ? dist : -1;
}

/** Given a camera-relative point above a horizontal mirror at `waterHeightCamRelM`, finds the mirror pixel showing it. */
export function traceFlatMirrorScreenPoint(opts: {
  readonly targetCamRel: readonly [number, number, number];
  readonly waterHeightCamRelM: number;
  readonly viewProj: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}): FlatMirrorTraceResult | null {
  const [tx, ty, tz] = opts.targetCamRel;
  const wz = opts.waterHeightCamRelM;
  if (
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(tz) ||
    !Number.isFinite(wz) ||
    !Number.isFinite(opts.width) ||
    !Number.isFinite(opts.height)
  ) {
    return null;
  }
  // Virtual mirrored image across z = wz sits at (tx, ty, 2*wz - tz).
  const virtualZ = 2 * wz - tz;
  if (Math.abs(virtualZ) < 1e-6) return null;
  const frac = wz / virtualZ;
  if (frac <= 0 || frac >= 1) return null;
  const mx = tx * frac;
  const my = ty * frac;
  const mirrorProj = projectCamRel([mx, my, wz], opts.viewProj);
  const targetProj = projectCamRel(opts.targetCamRel, opts.viewProj);
  if (
    mirrorProj.clipW <= 0 ||
    mirrorProj.uvX < 0 ||
    mirrorProj.uvX > 1 ||
    mirrorProj.uvY < 0 ||
    mirrorProj.uvY > 1
  ) {
    return null;
  }
  return {
    mirrorPointCamRel: [mx, my, wz],
    mirrorUv: [mirrorProj.uvX, mirrorProj.uvY],
    mirrorPx: [Math.floor(mirrorProj.uvX * opts.width), Math.floor(mirrorProj.uvY * opts.height)],
    reflectedTargetUv: [targetProj.uvX, targetProj.uvY],
  };
}

/** Smoothly fades SSR confidence to 0 across a normalized border margin of the screen. */
export function screenEdgeFade(
  uvX: number,
  uvY: number,
  margin: number = DEFAULT_EDGE_MARGIN,
): number {
  if (!Number.isFinite(uvX) || !Number.isFinite(uvY)) return 0;
  const safeMargin = Number.isFinite(margin) ? Math.max(margin, 1e-4) : DEFAULT_EDGE_MARGIN;
  const edge = Math.max(Math.abs(uvX - 0.5), Math.abs(uvY - 0.5)) * 2;
  return 1 - smoothstep(1 - safeMargin, 1, edge);
}

/** Smoothly fades SSR confidence to 0 as roughness rises toward `maxRoughness`. */
export function roughnessFade(
  roughness: number,
  maxRoughness: number = DEFAULT_MAX_ROUGHNESS,
): number {
  if (!Number.isFinite(roughness)) return 0;
  const safeMax = Number.isFinite(maxRoughness)
    ? Math.max(maxRoughness, 1e-4)
    : DEFAULT_MAX_ROUGHNESS;
  return 1 - smoothstep(safeMax * 0.55, safeMax, roughness);
}

export interface SsrPrepareOptions {
  readonly frameUniforms: GPUBuffer;
  readonly sceneCopyView: GPUTextureView;
  readonly depthView: GPUTextureView;
  readonly waterSurfaceView: GPUTextureView;
  readonly waterDepthView: GPUTextureView | null;
  readonly normalRoughnessView: GPUTextureView | null;
  readonly motionView: GPUTextureView | null;
  readonly probeView: GPUTextureView;
  readonly probeSampler: GPUSampler;
  readonly sceneWidth: number;
  readonly sceneHeight: number;
  readonly quality: Quality;
  readonly waterHeightCamRelM: number;
  readonly ringRadiusM: number;
  readonly waterRoughness: number;
  readonly maxTraceDistM: number;
  readonly probeOnly: boolean;
  readonly temporalAlpha: number;
  readonly resetHistory: boolean;
  readonly frameIndex: number;
  readonly enableWetOpaque: boolean;
  readonly hasWaterSurface?: boolean;
}

/** Owns the Hi-Z pyramid, raw & temporally ping-ponged reflection targets, and compute pipelines. */
export class SsrEngine {
  readonly #device: GPUDevice;
  readonly #linSampler: GPUSampler;
  readonly #nearestSampler: GPUSampler;
  readonly #dummyWaterDepth: GPUTexture;
  readonly #dummyWaterDepthView: GPUTextureView;
  readonly #dummyRgba: GPUTexture;
  readonly #dummyRgbaView: GPUTextureView;
  readonly #dummyMotion: GPUTexture;
  readonly #dummyMotionView: GPUTextureView;
  readonly #hizInitLayout: GPUBindGroupLayout;
  readonly #hizInitPipe: GPUComputePipeline;
  readonly #classifyLayout: GPUBindGroupLayout;
  readonly #classifyPipe: GPUComputePipeline;
  readonly #ssrLayout: GPUBindGroupLayout;
  readonly #wetFormat: HdrRgbStorageFormat;
  readonly #wetLayout: GPUBindGroupLayout;
  readonly #tileReadLayout: GPUBindGroupLayout;
  readonly #ssrMod: GPUShaderModule;
  readonly #ssrPipeLayout: GPUPipelineLayout;
  readonly #wetMod: GPUShaderModule;
  readonly #wetPipeLayout: GPUPipelineLayout;
  readonly #ssrSpecPipes = new Map<number, GPUComputePipeline>();
  readonly #ssrSpecPending = new Set<number>();
  readonly #waterPipe: GPUComputePipeline;
  readonly #waterQuarterPipe: GPUComputePipeline;
  readonly #waterCheckerPipe: GPUComputePipeline;
  readonly #clearWaterPipe: GPUComputePipeline;
  readonly #opaquePipe: GPUComputePipeline;
  readonly #clearWetPipe: GPUComputePipeline;
  readonly #resolveLayout: GPUBindGroupLayout;
  readonly #resolvePipe: GPUComputePipeline;
  readonly #resolveQuarterPipe: GPUComputePipeline;
  readonly #clearResolvePipe: GPUComputePipeline;
  readonly #compositeLayout: GPUBindGroupLayout;
  readonly #compositePipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #compositeFullPipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #compositeMod: GPUShaderModule;
  readonly #compositePipeLayout: GPUPipelineLayout;
  readonly #ssrParamsBuf: GPUBuffer;
  readonly #ssrParamsData = new Float32Array(SSR_PARAMS_FLOATS);
  readonly #ssrParamsU32 = new Uint32Array(this.#ssrParamsData.buffer);
  readonly #lastUploadedSsrU32 = new Uint32Array(SSR_PARAMS_FLOATS);
  readonly #resolveParamsBuf: GPUBuffer;
  readonly #resolveParamsU32 = new Uint32Array(8);
  readonly #resolveParamsF32 = new Float32Array(this.#resolveParamsU32.buffer);
  readonly #lastUploadedResolveU32 = new Uint32Array(8);
  #hasUploadedSsrParams = false;
  #hasUploadedResolveParams = false;
  #lastUploadedBytes = 0;
  #usingF16 = false;
  #usingSubgroupClassify = false;
  readonly #wetFlagBuf: GPUBuffer;
  readonly #wetFlagStaging: GPUBuffer;
  readonly #indirectBuf: GPUBuffer;
  readonly #indirectInitBuf: GPUBuffer;
  readonly #indirectResetU32 = new Uint32Array(INDIRECT_SLOTS * 4);
  readonly #compAttachment: GPURenderPassColorAttachment;
  readonly #compPassDesc: GPURenderPassDescriptor;

  #sceneW = 0;
  #sceneH = 0;
  #reflW = 0;
  #reflH = 0;
  #wetW = 0;
  #wetH = 0;
  #tilesX = 0;
  #tilesY = 0;
  #hizW = 0;
  #hizH = 0;
  #hizTex: GPUTexture | null = null;
  #hizView: GPUTextureView | null = null;
  #hizUniform: GPUBuffer | null = null;
  #hizInitBg: GPUBindGroup | null = null;
  #hizBoundDepth: GPUTextureView | null = null;

  #rawTex: GPUTexture | null = null;
  #rawView: GPUTextureView | null = null;
  #histTex: [GPUTexture, GPUTexture] | null = null;
  #histViews: [GPUTextureView, GPUTextureView] | null = null;
  #histIndex = 0;
  #historyValid = false;

  #wetTex: GPUTexture | null = null;
  #wetView: GPUTextureView | null = null;
  #wetCompositeBg: GPUBindGroup | null = null;

  #tileStateBuf: GPUBuffer | null = null;
  #waterTilesBuf: GPUBuffer | null = null;
  #clearWaterTilesBuf: GPUBuffer | null = null;
  #wetTilesBuf: GPUBuffer | null = null;
  #clearWetTilesBuf: GPUBuffer | null = null;
  #tileReadBg: GPUBindGroup | null = null;
  #classifyBg: GPUBindGroup | null = null;
  #boundClassifyRefs: [unknown, unknown] = [null, null];

  #waterBg: GPUBindGroup | null = null;
  #opaqueBg: GPUBindGroup | null = null;
  #resolveBgs: [GPUBindGroup, GPUBindGroup] | null = null;
  #boundMotion: GPUTextureView | null = null;
  #boundResolveWs: GPUTextureView | null = null;
  #boundNrView: GPUTextureView | null = null;
  #boundDims: [number, number, number, number] = [0, 0, 0, 0];
  #boundRefs: unknown[] = [];

  #retiredTextures: GPUTexture[] = [];
  #retiredBuffers: GPUBuffer[] = [];
  #wetDryStreak = 0;
  #wetReadPending = false;
  #prevWetEnabled = false;
  #wetGen = 0;

  #runHiZ = false;
  #ssrHizEnabled = false;
  #ssrTemporal = true;
  #ssrProbeOnly = false;
  #ssrUseWaterDepth = false;
  #runResolve = false;
  #runQuarterTrace = false;
  #runCheckerTrace = false;
  #runWetOpaque = false;
  #wetClassifyRan = false;
  #waterActive = true;
  #waterDirty = true;
  #sameRes = false;
  #destroyed = false;

  constructor(device: GPUDevice) {
    this.#device = device;
    const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
    const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
    const stageCompute = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
    const bufMapRead =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.MAP_READ ?? 0x01) : 0x01;
    const bufCopySrc =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_SRC ?? 0x04) : 0x04;
    const bufCopyDst =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_DST ?? 0x08) : 0x08;
    const bufUniform =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.UNIFORM ?? 0x40) : 0x40;
    const bufStorage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.STORAGE ?? 0x80) : 0x80;
    const bufIndirect =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.INDIRECT ?? 0x100) : 0x100;
    const texCopyDst = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
    const texBinding =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
    let dummyWaterDepth: GPUTexture | null = null;
    let dummyRgba: GPUTexture | null = null;
    let dummyMotion: GPUTexture | null = null;
    let ssrParamsBuf: GPUBuffer | null = null;
    let resolveParamsBuf: GPUBuffer | null = null;
    let wetFlagBuf: GPUBuffer | null = null;
    let wetFlagStaging: GPUBuffer | null = null;
    let indirectBuf: GPUBuffer | null = null;
    let indirectInitBuf: GPUBuffer | null = null;
    try {
      this.#linSampler = device.createSampler({
        label: 'reflections.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      this.#nearestSampler = device.createSampler({
        label: 'reflections.nearest',
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      dummyWaterDepth = device.createTexture({
        label: 'reflections.dummyWaterDepth',
        size: { width: 1, height: 1 },
        format: RENDER_TARGETS.waterDepth.format,
        usage: texBinding | texCopyDst,
      });
      this.#dummyWaterDepth = dummyWaterDepth;
      device.queue.writeTexture(
        { texture: dummyWaterDepth },
        new Float32Array([0]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
      this.#dummyWaterDepthView = dummyWaterDepth.createView();
      dummyRgba = device.createTexture({
        label: 'reflections.dummyRgba',
        size: { width: 1, height: 1 },
        format: 'rgba8unorm',
        usage: texBinding,
      });
      this.#dummyRgba = dummyRgba;
      this.#dummyRgbaView = dummyRgba.createView();
      dummyMotion = device.createTexture({
        label: 'reflections.dummyMotion',
        size: { width: 1, height: 1 },
        format: 'rgba16float',
        usage: texBinding,
      });
      this.#dummyMotion = dummyMotion;
      this.#dummyMotionView = dummyMotion.createView();

      ssrParamsBuf = device.createBuffer({
        label: 'reflections.ssr.params',
        size: SSR_PARAMS_BYTES,
        usage: bufUniform | bufCopyDst,
      });
      this.#ssrParamsBuf = ssrParamsBuf;
      resolveParamsBuf = device.createBuffer({
        label: 'reflections.resolve.params',
        size: RESOLVE_PARAMS_BYTES,
        usage: bufUniform | bufCopyDst,
      });
      this.#resolveParamsBuf = resolveParamsBuf;
      wetFlagBuf = device.createBuffer({
        label: 'reflections.wetFlag',
        size: 4,
        usage: bufStorage | bufCopySrc | bufCopyDst,
      });
      this.#wetFlagBuf = wetFlagBuf;
      wetFlagStaging = device.createBuffer({
        label: 'reflections.wetFlag.staging',
        size: 4,
        usage: bufMapRead | bufCopyDst,
      });
      this.#wetFlagStaging = wetFlagStaging;
      indirectBuf = device.createBuffer({
        label: 'reflections.indirect',
        size: INDIRECT_BYTES,
        usage: bufStorage | bufIndirect | bufCopyDst,
      });
      this.#indirectBuf = indirectBuf;
      indirectInitBuf = device.createBuffer({
        label: 'reflections.indirect.init',
        size: INDIRECT_BYTES,
        usage: bufCopySrc | bufCopyDst,
      });
      this.#indirectInitBuf = indirectInitBuf;

      const hizMod = device.createShaderModule({ label: 'reflections.hiz', code: HIZ_WGSL });
      this.#hizInitLayout = device.createBindGroupLayout({
        label: 'reflections.hiz.init',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, texture: { sampleType: 'depth' } },
          {
            binding: 2,
            visibility: stageCompute,
            storageTexture: { access: 'write-only', format: 'r32float' },
          },
          {
            binding: 3,
            visibility: stageCompute,
            sampler: { type: 'non-filtering' },
          },
        ],
      });
      this.#hizInitPipe = device.createComputePipeline({
        label: 'reflections.hiz.init',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#hizInitLayout] }),
        compute: { module: hizMod, entryPoint: 'csHiZQuarter' },
      });

      this.#classifyLayout = device.createBindGroupLayout({
        label: 'reflections.classify',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 3, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 4, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 5, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 6, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 7, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 8, visibility: stageCompute, buffer: { type: 'storage' } },
          {
            binding: 9,
            visibility: stageCompute,
            sampler: { type: 'non-filtering' },
          },
        ],
      });
      const classifyPipeLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#classifyLayout],
      });
      const buildClassifyPipe = (useSubgroups: boolean): GPUComputePipeline => {
        const mod = device.createShaderModule({
          label: useSubgroups ? 'reflections.classify.subgroups' : 'reflections.classify',
          code: useSubgroups ? SSR_CLASSIFY_SUBGROUP_WGSL : SSR_CLASSIFY_WGSL,
        });
        return device.createComputePipeline({
          label: useSubgroups ? 'reflections.classify.subgroups' : 'reflections.classify',
          layout: classifyPipeLayout,
          compute: { module: mod, entryPoint: 'csClassifyTiles' },
        });
      };
      const wantsSubgroupClassify = deviceSupportsSubgroup32(device);
      if (wantsSubgroupClassify) {
        try {
          this.#classifyPipe = buildClassifyPipe(true);
          this.#usingSubgroupClassify = true;
        } catch {
          this.#classifyPipe = buildClassifyPipe(false);
          this.#usingSubgroupClassify = false;
        }
      } else {
        this.#classifyPipe = buildClassifyPipe(false);
        this.#usingSubgroupClassify = false;
      }

      const ssrLayoutEntries = (format: GPUTextureFormat): GPUBindGroupLayoutEntry[] => [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 3, visibility: stageCompute, texture: { sampleType: 'depth' } },
        {
          binding: 4,
          visibility: stageCompute,
          texture: { sampleType: 'unfilterable-float' },
        },
        { binding: 5, visibility: stageCompute, texture: { sampleType: 'float' } },
        {
          binding: 6,
          visibility: stageCompute,
          texture: { sampleType: 'unfilterable-float' },
        },
        { binding: 7, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 8, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 9, visibility: stageCompute, sampler: { type: 'filtering' } },
        { binding: 10, visibility: stageCompute, sampler: { type: 'filtering' } },
        {
          binding: 11,
          visibility: stageCompute,
          storageTexture: { access: 'write-only', format },
        },
        { binding: 12, visibility: stageCompute, buffer: { type: 'storage' } },
      ];
      this.#ssrLayout = device.createBindGroupLayout({
        label: 'reflections.ssr',
        entries: ssrLayoutEntries(REFLECTION_FORMAT),
      });
      this.#tileReadLayout = device.createBindGroupLayout({
        label: 'reflections.tileRead',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 1, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
        ],
      });
      const ssrPipeLayout = device.createPipelineLayout({
        label: 'reflections.ssr',
        bindGroupLayouts: [this.#ssrLayout, this.#tileReadLayout],
      });
      this.#ssrPipeLayout = ssrPipeLayout;

      const buildSsrPipelines = (useF16: boolean) => {
        const mod = device.createShaderModule({
          label: 'reflections.ssr',
          code: buildSsrWgsl(useF16),
        });
        const waterPipe = device.createComputePipeline({
          label: 'reflections.water',
          layout: ssrPipeLayout,
          compute: {
            module: mod,
            entryPoint: 'csWaterSsr',
            constants: { SSR_SAME_RES: 1 },
          },
        });
        const waterQuarterPipe = device.createComputePipeline({
          label: 'reflections.waterQuarter',
          layout: ssrPipeLayout,
          compute: {
            module: mod,
            entryPoint: 'csWaterSsrQuarter',
            constants: { SSR_SAME_RES: 0 },
          },
        });
        const waterCheckerPipe = device.createComputePipeline({
          label: 'reflections.waterChecker',
          layout: ssrPipeLayout,
          compute: {
            module: mod,
            entryPoint: 'csWaterSsrChecker',
            constants: { SSR_SAME_RES: 1 },
          },
        });
        const clearWaterPipe = device.createComputePipeline({
          label: 'reflections.clearWater',
          layout: ssrPipeLayout,
          compute: { module: mod, entryPoint: 'csClearWaterTiles' },
        });
        return {
          mod,
          waterPipe,
          waterQuarterPipe,
          waterCheckerPipe,
          clearWaterPipe,
        };
      };

      const hasShaderF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let usingF16 = hasShaderF16;
      let built: ReturnType<typeof buildSsrPipelines>;
      if (hasShaderF16) {
        try {
          built = buildSsrPipelines(true);
        } catch {
          usingF16 = false;
          built = buildSsrPipelines(false);
        }
      } else {
        built = buildSsrPipelines(false);
      }
      this.#usingF16 = usingF16;
      this.#ssrMod = built.mod;
      this.#waterPipe = built.waterPipe;
      this.#waterQuarterPipe = built.waterQuarterPipe;
      this.#waterCheckerPipe = built.waterCheckerPipe;
      this.#ssrSpecPipes.set((0 << 6) | 1, this.#waterPipe);
      this.#ssrSpecPipes.set((1 << 6) | 0, this.#waterQuarterPipe);
      this.#ssrSpecPipes.set((2 << 6) | 1, this.#waterCheckerPipe);
      this.#clearWaterPipe = built.clearWaterPipe;

      const buildWetPipelines = (
        fmt: HdrRgbStorageFormat,
        wetLayout: GPUBindGroupLayout,
        wetPipeLayout: GPUPipelineLayout,
        wetMod: GPUShaderModule,
      ) => ({
        wetFormat: fmt,
        wetLayout,
        wetPipeLayout,
        wetMod,
        opaquePipe: device.createComputePipeline({
          label: 'reflections.wetOpaque',
          layout: wetPipeLayout,
          compute: { module: wetMod, entryPoint: 'csWetOpaqueSsr' },
        }),
        clearWetPipe: device.createComputePipeline({
          label: 'reflections.clearWet',
          layout: wetPipeLayout,
          compute: { module: wetMod, entryPoint: 'csClearWetTiles' },
        }),
      });

      const preferredWetFormat = selectHdrRgbStorageFormat(device);
      let builtWet: ReturnType<typeof buildWetPipelines>;
      if (preferredWetFormat === 'rg11b10ufloat') {
        try {
          const wetLayout = device.createBindGroupLayout({
            label: 'reflections.wetOpaque',
            entries: ssrLayoutEntries('rg11b10ufloat'),
          });
          const wetPipeLayout = device.createPipelineLayout({
            label: 'reflections.wetOpaque',
            bindGroupLayouts: [wetLayout, this.#tileReadLayout],
          });
          const wetMod = device.createShaderModule({
            label: 'reflections.wetOpaque',
            code: buildSsrWgsl(usingF16, 'rg11b10ufloat'),
          });
          builtWet = buildWetPipelines('rg11b10ufloat', wetLayout, wetPipeLayout, wetMod);
        } catch {
          builtWet = buildWetPipelines('rgba16float', this.#ssrLayout, ssrPipeLayout, this.#ssrMod);
        }
      } else {
        builtWet = buildWetPipelines('rgba16float', this.#ssrLayout, ssrPipeLayout, this.#ssrMod);
      }
      this.#wetFormat = builtWet.wetFormat;
      this.#wetLayout = builtWet.wetLayout;
      this.#wetPipeLayout = builtWet.wetPipeLayout;
      this.#wetMod = builtWet.wetMod;
      this.#opaquePipe = builtWet.opaquePipe;
      this.#ssrSpecPipes.set(3 << 6, this.#opaquePipe);
      this.#clearWetPipe = builtWet.clearWetPipe;

      this.#resolveLayout = device.createBindGroupLayout({
        label: 'reflections.resolve',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 3, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 4, visibility: stageCompute, sampler: { type: 'filtering' } },
          {
            binding: 5,
            visibility: stageCompute,
            storageTexture: { access: 'write-only', format: REFLECTION_FORMAT },
          },
          { binding: 6, visibility: stageCompute, texture: { sampleType: 'float' } },
          {
            binding: 7,
            visibility: stageCompute,
            sampler: { type: 'non-filtering' },
          },
        ],
      });
      const resolvePipeLayout = device.createPipelineLayout({
        label: 'reflections.resolve',
        bindGroupLayouts: [this.#resolveLayout, this.#tileReadLayout],
      });
      const buildResolvePipelines = (useF16: boolean) => {
        const resolveMod = device.createShaderModule({
          label: 'reflections.resolve',
          code: buildSsrResolveWgsl(useF16),
        });
        const resolvePipe = device.createComputePipeline({
          label: 'reflections.resolve',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csResolve' },
        });
        const resolveQuarterPipe = device.createComputePipeline({
          label: 'reflections.resolveQuarter',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csResolveQuarter' },
        });
        const clearResolvePipe = device.createComputePipeline({
          label: 'reflections.clearResolve',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csClearResolveTiles' },
        });
        return { resolvePipe, resolveQuarterPipe, clearResolvePipe };
      };
      let builtResolve: ReturnType<typeof buildResolvePipelines>;
      if (usingF16) {
        try {
          builtResolve = buildResolvePipelines(true);
        } catch {
          builtResolve = buildResolvePipelines(false);
        }
      } else {
        builtResolve = buildResolvePipelines(false);
      }
      this.#resolvePipe = builtResolve.resolvePipe;
      this.#resolveQuarterPipe = builtResolve.resolveQuarterPipe;
      this.#clearResolvePipe = builtResolve.clearResolvePipe;

      this.#compositeMod = device.createShaderModule({
        label: 'reflections.composite',
        code: OPAQUE_COMPOSITE_WGSL,
      });
      this.#compositeLayout = device.createBindGroupLayout({
        label: 'reflections.composite',
        entries: [
          { binding: 0, visibility: stageFragment, texture: { sampleType: 'float' } },
          { binding: 1, visibility: stageFragment, sampler: { type: 'filtering' } },
          { binding: 2, visibility: stageVertex, buffer: { type: 'uniform' } },
        ],
      });
      this.#compositePipeLayout = device.createPipelineLayout({
        label: 'reflections.composite',
        bindGroupLayouts: [this.#compositeLayout],
      });
      this.#compAttachment = {
        view: undefined as unknown as GPUTextureView,
        loadOp: 'load',
        storeOp: 'store',
      };
      this.#compPassDesc = {
        label: 'reflections.wetComposite',
        colorAttachments: [this.#compAttachment],
      };
    } catch (err) {
      indirectInitBuf?.destroy();
      indirectBuf?.destroy();
      wetFlagStaging?.destroy();
      wetFlagBuf?.destroy();
      resolveParamsBuf?.destroy();
      ssrParamsBuf?.destroy();
      dummyMotion?.destroy();
      dummyRgba?.destroy();
      dummyWaterDepth?.destroy();
      throw err;
    }
  }

  get reflectionTexture(): GPUTexture | null {
    if (!this.#runResolve) return this.#rawTex;
    return this.#histTex?.[this.#histIndex] ?? null;
  }

  get reflectionView(): GPUTextureView | null {
    if (!this.#runResolve) return this.#rawView;
    return this.#histViews?.[this.#histIndex] ?? null;
  }

  get reflectionWidth(): number {
    return this.#reflW;
  }

  get reflectionHeight(): number {
    return this.#reflH;
  }

  get wetOpaqueView(): GPUTextureView | null {
    return this.#wetView;
  }

  /** Storage/sampled format of `reflections.wetOpaque` (`rg11b10ufloat` on tier-1 GPUs). */
  get wetOpaqueFormat(): HdrRgbStorageFormat {
    return this.#wetFormat;
  }

  get retiredTextureCount(): number {
    return this.#retiredTextures.length;
  }

  get wetDrySkipped(): boolean {
    return this.#wetDryStreak >= 2;
  }

  resetHistory(): void {
    this.#historyValid = false;
    this.#waterDirty = true;
    this.#wetDryStreak = 0;
    this.#wetGen++;
  }

  /**
   * True on steady-state dry hero frames (`hasWaterSurface === false`, water already cleared,
   * wet surface inactive on non-polling frames) where classify + compute + wetComposite can all
   * be skipped cleanly with zero visual change.
   */
  canSkipDryFrame(
    hasWaterSurface: boolean,
    sceneWidth: number,
    sceneHeight: number,
    quality: Quality,
    enableWetOpaque: boolean,
    normalRoughnessView: GPUTextureView | null,
    resetHistory: boolean,
    frameIndex: number,
  ): boolean {
    if (this.#destroyed || hasWaterSurface || this.#waterDirty || resetHistory) return false;
    const tier = ssrConfigForQuality(quality);
    const runWet = tier.ssrOpaque && enableWetOpaque && normalRoughnessView !== null;
    if (!runWet) return true;
    const sceneW = Number.isFinite(sceneWidth) && sceneWidth >= 1 ? Math.floor(sceneWidth) : 1;
    const sceneH = Number.isFinite(sceneHeight) && sceneHeight >= 1 ? Math.floor(sceneHeight) : 1;
    if (
      this.#sceneW !== sceneW ||
      this.#sceneH !== sceneH ||
      !this.#rawTex ||
      !this.#prevWetEnabled ||
      normalRoughnessView !== this.#boundNrView ||
      this.#wetDryStreak < 2
    ) {
      return false;
    }
    const safeFrameIdx = Number.isFinite(frameIndex) ? Math.floor(frameIndex) : 0;
    return (safeFrameIdx & 7) !== 0;
  }

  #drainRetired(): void {
    for (let i = 0; i < this.#retiredTextures.length; i++) {
      (this.#retiredTextures[i] as GPUTexture).destroy();
    }
    this.#retiredTextures.length = 0;
    for (let i = 0; i < this.#retiredBuffers.length; i++) {
      (this.#retiredBuffers[i] as GPUBuffer).destroy();
    }
    this.#retiredBuffers.length = 0;
  }

  #ensureTargets(sceneW: number, sceneH: number, reflW: number, reflH: number): void {
    if (
      sceneW === this.#sceneW &&
      sceneH === this.#sceneH &&
      reflW === this.#reflW &&
      reflH === this.#reflH &&
      this.#rawTex
    ) {
      return;
    }

    const hizW = Math.max(1, Math.ceil(sceneW / 4));
    const hizH = Math.max(1, Math.ceil(sceneH / 4));
    const wetW = renderTargetExtent(sceneW, 0.5);
    const wetH = renderTargetExtent(sceneH, 0.5);
    const tilesX = Math.max(1, Math.ceil(reflW / TILE_PX));
    const tilesY = Math.max(1, Math.ceil(reflH / TILE_PX));
    const numTiles = Math.max(1, tilesX * tilesY);
    const tileBufBytes = numTiles * 4;
    const storageUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.STORAGE ?? 0x80) : 0x80;
    const vertexUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.VERTEX ?? 0x20) : 0x20;
    const uniformUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.UNIFORM ?? 0x40) : 0x40;
    const copyDstUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_DST ?? 0x08) : 0x08;
    const texBindingStorage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
        : 0x04 | 0x08;
    const reflUsage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.COPY_SRC
        : 0x04 | 0x08 | 0x01;

    let nextHizTex: GPUTexture | null = null;
    let nextHizUniform: GPUBuffer | null = null;
    let nextRawTex: GPUTexture | null = null;
    let nextH0: GPUTexture | null = null;
    let nextH1: GPUTexture | null = null;
    let nextWetTex: GPUTexture | null = null;
    let nextTileStateBuf: GPUBuffer | null = null;
    let nextWaterTilesBuf: GPUBuffer | null = null;
    let nextClearWaterTilesBuf: GPUBuffer | null = null;
    let nextWetTilesBuf: GPUBuffer | null = null;
    let nextClearWetTilesBuf: GPUBuffer | null = null;

    let nextHizView: GPUTextureView;
    let nextRawView: GPUTextureView;
    let nextH0View: GPUTextureView;
    let nextH1View: GPUTextureView;
    let nextWetView: GPUTextureView;
    let nextWetCompositeBg: GPUBindGroup;
    let nextTileReadBg: GPUBindGroup;

    try {
      nextHizTex = this.#device.createTexture({
        label: 'reflections.hiz',
        size: { width: hizW, height: hizH },
        mipLevelCount: 1,
        format: 'r32float',
        usage: texBindingStorage,
      });
      nextHizView = nextHizTex.createView();
      nextHizUniform = this.#device.createBuffer({
        label: 'reflections.hiz.u0',
        size: 16,
        usage: uniformUsage | copyDstUsage,
      });
      const dimScratch = new Uint32Array([sceneW, sceneH, hizW, hizH]);
      this.#device.queue.writeBuffer(nextHizUniform, 0, dimScratch);

      nextRawTex = this.#device.createTexture({
        label: 'reflections.raw',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      nextRawView = nextRawTex.createView();
      nextH0 = this.#device.createTexture({
        label: 'reflections.history0',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      nextH1 = this.#device.createTexture({
        label: 'reflections.history1',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      nextH0View = nextH0.createView();
      nextH1View = nextH1.createView();

      nextWetTex = this.#device.createTexture({
        label: 'reflections.wetOpaque',
        size: { width: wetW, height: wetH },
        format: this.#wetFormat,
        usage: texBindingStorage,
      });
      nextWetView = nextWetTex.createView();
      nextWetCompositeBg = this.#device.createBindGroup({
        label: 'reflections.wetComposite',
        layout: this.#compositeLayout,
        entries: [
          { binding: 0, resource: nextWetView },
          { binding: 1, resource: this.#linSampler },
          { binding: 2, resource: { buffer: this.#ssrParamsBuf } },
        ],
      });

      nextTileStateBuf = this.#device.createBuffer({
        label: 'reflections.tileState',
        size: tileBufBytes,
        usage: storageUsage | copyDstUsage,
      });
      nextWaterTilesBuf = this.#device.createBuffer({
        label: 'reflections.waterTiles',
        size: tileBufBytes,
        usage: storageUsage,
      });
      nextClearWaterTilesBuf = this.#device.createBuffer({
        label: 'reflections.clearWaterTiles',
        size: tileBufBytes,
        usage: storageUsage,
      });
      nextWetTilesBuf = this.#device.createBuffer({
        label: 'reflections.wetTiles',
        size: tileBufBytes,
        usage: storageUsage | vertexUsage,
      });
      nextClearWetTilesBuf = this.#device.createBuffer({
        label: 'reflections.clearWetTiles',
        size: tileBufBytes,
        usage: storageUsage,
      });
      nextTileReadBg = this.#device.createBindGroup({
        label: 'reflections.tileRead',
        layout: this.#tileReadLayout,
        entries: [
          { binding: 0, resource: { buffer: nextWaterTilesBuf } },
          { binding: 1, resource: { buffer: nextClearWaterTilesBuf } },
          { binding: 2, resource: { buffer: nextWetTilesBuf } },
          { binding: 3, resource: { buffer: nextClearWetTilesBuf } },
        ],
      });
    } catch (err) {
      nextHizTex?.destroy();
      nextHizUniform?.destroy();
      nextRawTex?.destroy();
      nextH0?.destroy();
      nextH1?.destroy();
      nextWetTex?.destroy();
      nextTileStateBuf?.destroy();
      nextWaterTilesBuf?.destroy();
      nextClearWaterTilesBuf?.destroy();
      nextWetTilesBuf?.destroy();
      nextClearWetTilesBuf?.destroy();
      throw err;
    }

    this.#releaseTargets(true);
    this.#sceneW = sceneW;
    this.#sceneH = sceneH;
    this.#reflW = reflW;
    this.#reflH = reflH;
    this.#wetW = wetW;
    this.#wetH = wetH;
    this.#tilesX = tilesX;
    this.#tilesY = tilesY;
    this.#hizW = hizW;
    this.#hizH = hizH;
    this.#historyValid = false;
    this.#waterDirty = true;
    this.#wetDryStreak = 0;
    this.#wetGen++;

    this.#hizTex = nextHizTex;
    this.#hizView = nextHizView;
    this.#hizUniform = nextHizUniform;
    this.#rawTex = nextRawTex;
    this.#rawView = nextRawView;
    this.#histTex = [nextH0, nextH1];
    this.#histViews = [nextH0View, nextH1View];
    this.#wetTex = nextWetTex;
    this.#wetView = nextWetView;
    this.#wetCompositeBg = nextWetCompositeBg;
    this.#tileStateBuf = nextTileStateBuf;
    this.#waterTilesBuf = nextWaterTilesBuf;
    this.#clearWaterTilesBuf = nextClearWaterTilesBuf;
    this.#wetTilesBuf = nextWetTilesBuf;
    this.#clearWetTilesBuf = nextClearWetTilesBuf;
    this.#tileReadBg = nextTileReadBg;

    const r = this.#indirectResetU32;
    r.fill(0);
    r[1] = Math.ceil(hizH / WG_SIZE);
    r[2] = 1;
    for (let s = 1; s < 6; s++) {
      r[s * 4 + 1] = 1;
      r[s * 4 + 2] = 1;
    }
    r[24] = 6; // drawIndirect vertexCount per active wet tile quad
    this.#device.queue.writeBuffer(this.#indirectInitBuf, 0, r);
  }

  /** True when the active SSR compute shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` after `destroy()` or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when `csClassifyTiles` uses the zero-barrier SIMD32+ subgroup reduction pipeline (#4798). */
  get usingSubgroupClassify(): boolean {
    return this.#usingSubgroupClassify;
  }

  /** Total uniform bytes uploaded by the most recent `prepare()` call (`0` when bit-identical). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** Destroys resize-retired targets from prior submitted encoders without running SSR. */
  drainRetired(): void {
    if (this.#destroyed) return;
    this.#drainRetired();
  }

  prepare(opts: SsrPrepareOptions): void {
    if (this.#destroyed) return;
    // Destroy targets retired on prior resize/frame now that prior command buffers were submitted (#771).
    this.#drainRetired();
    const tier = ssrConfigForQuality(opts.quality);
    const sceneW =
      Number.isFinite(opts.sceneWidth) && opts.sceneWidth >= 1 ? Math.floor(opts.sceneWidth) : 1;
    const sceneH =
      Number.isFinite(opts.sceneHeight) && opts.sceneHeight >= 1 ? Math.floor(opts.sceneHeight) : 1;
    const reflW = renderTargetExtent(sceneW, tier.scale);
    const reflH = renderTargetExtent(sceneH, tier.scale);
    this.#ensureTargets(sceneW, sceneH, reflW, reflH);

    if (opts.resetHistory) {
      this.#historyValid = false;
      this.#wetDryStreak = 0;
      this.#wetGen++;
    }
    this.#histIndex = 1 - this.#histIndex;

    const safeTemporalAlpha = finiteOr(opts.temporalAlpha, 0);
    const temporalWanted = opts.motionView !== null && safeTemporalAlpha > 0.001;
    this.#runResolve = temporalWanted;
    const alpha = this.#historyValid && temporalWanted ? clamp(safeTemporalAlpha, 0, 0.95) : 0;
    const quarterTrace = temporalWanted && !opts.probeOnly && reflW >= QUARTER_TRACE_MIN_WIDTH;
    this.#runQuarterTrace = quarterTrace;
    this.#runCheckerTrace = quarterTrace && reflW >= CHECKER_TRACE_MIN_WIDTH;

    // Quarter Hi-Z mip is 1/16th of full-res depthTex; with 8-wide exact-order parallel hizMip1
    // prefetch in traceSsr, keeping Hi-Z enabled on temporal frames as well cuts total GPU time
    // (including csHiZQuarter) by ~41-52% on Apple Metal 3 (#736).
    this.#runHiZ = !opts.probeOnly && Math.min(sceneW, sceneH) >= 32;
    this.#runWetOpaque =
      tier.ssrOpaque && opts.enableWetOpaque && opts.normalRoughnessView !== null;
    if (this.#runWetOpaque && !this.#prevWetEnabled) {
      this.#wetDryStreak = 0;
      this.#wetGen++;
    }
    this.#prevWetEnabled = this.#runWetOpaque;
    if (opts.normalRoughnessView !== this.#boundNrView) {
      this.#boundNrView = opts.normalRoughnessView;
      this.#wetDryStreak = 0;
      this.#wetGen++;
    }

    const safeFrameIdx = Number.isFinite(opts.frameIndex) ? Math.floor(opts.frameIndex) : 0;
    const wetClassify = this.#runWetOpaque && (this.#wetDryStreak < 2 || (safeFrameIdx & 7) === 0);
    this.#wetClassifyRan = wetClassify;
    const waterActive = opts.hasWaterSurface !== false;
    this.#waterActive = waterActive;
    if (waterActive) {
      this.#waterDirty = true;
    }
    const wetOnlyClassify = !waterActive && !this.#waterDirty && wetClassify;
    this.#sameRes = reflW === sceneW && reflH === sceneH;

    const p = this.#ssrParamsData;
    p[0] = reflW;
    p[1] = reflH;
    p[2] = 1 / reflW;
    p[3] = 1 / reflH;
    p[4] = sceneW;
    p[5] = sceneH;
    p[6] = 1 / sceneW;
    p[7] = 1 / sceneH;
    p[8] = finiteOr(opts.waterHeightCamRelM, 0);
    p[9] = Math.max(1000, finiteOr(opts.ringRadiusM, 1e8));
    p[10] = Math.max(1, finiteOr(opts.maxTraceDistM, DEFAULT_MAX_TRACE_DIST_M));
    p[11] = DEFAULT_EDGE_MARGIN;
    p[12] = tier.maxSteps;
    p[13] = tier.binarySteps;
    p[14] = DEFAULT_MAX_ROUGHNESS;
    p[15] = clamp(opts.waterRoughness, 0, 1, 0.02);
    p[16] = opts.waterDepthView ? 1 : 0;
    p[17] = opts.probeOnly ? 1 : 0;
    p[18] = alpha;
    p[19] = safeFrameIdx & 63;
    p[20] = this.#hizW;
    p[21] = this.#hizH;
    p[22] = PROBE_MIPS - 1;
    p[23] = this.#runHiZ && (waterActive || this.#waterDirty) ? 1 : 0;
    p[24] = this.#tilesX;
    p[25] = this.#tilesY;
    p[26] = quarterTrace ? 1 : 0;
    p[27] = wetOnlyClassify ? 2 : wetClassify ? 1 : 0;
    p[28] = this.#wetW;
    p[29] = this.#wetH;
    p[30] = 1 / this.#wetW;
    p[31] = 1 / this.#wetH;
    this.#ssrUseWaterDepth = p[16] > 0.5;
    this.#ssrProbeOnly = p[17] > 0.5;
    this.#ssrTemporal = p[18] > 0.01;
    this.#ssrHizEnabled = p[23] > 0.5;
    let uploadedBytes = 0;
    const ssrU32 = this.#ssrParamsU32;
    const prevSsrU32 = this.#lastUploadedSsrU32;
    let ssrChanged = !this.#hasUploadedSsrParams;
    if (!ssrChanged) {
      for (let i = 0; i < ssrU32.length; i++) {
        if (ssrU32[i] !== prevSsrU32[i]) {
          ssrChanged = true;
          break;
        }
      }
    }
    if (ssrChanged) {
      prevSsrU32.set(ssrU32);
      this.#hasUploadedSsrParams = true;
      uploadedBytes += SSR_PARAMS_BYTES;
      this.#device.queue.writeBuffer(
        this.#ssrParamsBuf,
        0,
        p.buffer,
        p.byteOffset,
        SSR_PARAMS_BYTES,
      );
    }

    this.#resolveParamsU32[0] = reflW;
    this.#resolveParamsU32[1] = reflH;
    this.#resolveParamsF32[2] = alpha;
    this.#resolveParamsF32[3] = quarterTrace ? 1 : 0;
    this.#resolveParamsU32[4] = sceneW;
    this.#resolveParamsU32[5] = sceneH;
    this.#resolveParamsF32[6] = 1 / sceneW;
    this.#resolveParamsF32[7] = 1 / sceneH;
    const resU32 = this.#resolveParamsU32;
    const prevResU32 = this.#lastUploadedResolveU32;
    let resChanged = !this.#hasUploadedResolveParams;
    if (!resChanged) {
      for (let i = 0; i < resU32.length; i++) {
        if (resU32[i] !== prevResU32[i]) {
          resChanged = true;
          break;
        }
      }
    }
    if (resChanged) {
      prevResU32.set(resU32);
      this.#hasUploadedResolveParams = true;
      uploadedBytes += RESOLVE_PARAMS_BYTES;
      this.#device.queue.writeBuffer(this.#resolveParamsBuf, 0, this.#resolveParamsU32);
    }
    this.#lastUploadedBytes = uploadedBytes;

    if (this.#hizBoundDepth !== opts.depthView && this.#hizUniform && this.#hizView) {
      this.#hizInitBg = this.#device.createBindGroup({
        label: 'reflections.hiz.init.bg',
        layout: this.#hizInitLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#hizUniform } },
          { binding: 1, resource: opts.depthView },
          { binding: 2, resource: this.#hizView },
          { binding: 3, resource: this.#nearestSampler },
        ],
      });
      this.#hizBoundDepth = opts.depthView;
    }

    const wdView = opts.waterDepthView ?? this.#dummyWaterDepthView;
    const nrView = opts.normalRoughnessView ?? this.#dummyRgbaView;
    const hizReadView = this.#hizView as GPUTextureView;

    if (
      !this.#classifyBg ||
      this.#boundClassifyRefs[0] !== opts.waterSurfaceView ||
      this.#boundClassifyRefs[1] !== nrView
    ) {
      this.#classifyBg = this.#device.createBindGroup({
        label: 'reflections.classify.bg',
        layout: this.#classifyLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#ssrParamsBuf } },
          { binding: 1, resource: opts.waterSurfaceView },
          { binding: 2, resource: nrView },
          { binding: 3, resource: { buffer: this.#indirectBuf } },
          { binding: 4, resource: { buffer: this.#tileStateBuf as GPUBuffer } },
          { binding: 5, resource: { buffer: this.#waterTilesBuf as GPUBuffer } },
          { binding: 6, resource: { buffer: this.#clearWaterTilesBuf as GPUBuffer } },
          { binding: 7, resource: { buffer: this.#wetTilesBuf as GPUBuffer } },
          { binding: 8, resource: { buffer: this.#clearWetTilesBuf as GPUBuffer } },
          { binding: 9, resource: this.#nearestSampler },
        ],
      });
      this.#boundClassifyRefs[0] = opts.waterSurfaceView;
      this.#boundClassifyRefs[1] = nrView;
    }

    const refs = this.#boundRefs;
    const bd = this.#boundDims;
    const sameBindings =
      this.#waterBg !== null &&
      bd[0] === sceneW &&
      bd[1] === sceneH &&
      bd[2] === reflW &&
      bd[3] === reflH &&
      refs[0] === opts.frameUniforms &&
      refs[1] === opts.sceneCopyView &&
      refs[2] === opts.depthView &&
      refs[3] === opts.waterSurfaceView &&
      refs[4] === wdView &&
      refs[5] === nrView &&
      refs[6] === opts.probeView &&
      refs[7] === opts.probeSampler;

    if (!sameBindings) {
      const makeBg = (label: string, dst: GPUTextureView, layout: GPUBindGroupLayout) =>
        this.#device.createBindGroup({
          label,
          layout,
          entries: [
            { binding: 0, resource: { buffer: opts.frameUniforms } },
            { binding: 1, resource: { buffer: this.#ssrParamsBuf } },
            { binding: 2, resource: opts.sceneCopyView },
            { binding: 3, resource: opts.depthView },
            { binding: 4, resource: hizReadView },
            { binding: 5, resource: opts.waterSurfaceView },
            { binding: 6, resource: wdView },
            { binding: 7, resource: nrView },
            { binding: 8, resource: opts.probeView },
            { binding: 9, resource: this.#linSampler },
            { binding: 10, resource: opts.probeSampler },
            { binding: 11, resource: dst },
            { binding: 12, resource: { buffer: this.#wetFlagBuf } },
          ],
        });
      this.#waterBg = makeBg(
        'reflections.water.bg',
        this.#rawView as GPUTextureView,
        this.#ssrLayout,
      );
      this.#opaqueBg = makeBg(
        'reflections.wetOpaque.bg',
        this.#wetView as GPUTextureView,
        this.#wetLayout,
      );
      bd[0] = sceneW;
      bd[1] = sceneH;
      bd[2] = reflW;
      bd[3] = reflH;
      refs[0] = opts.frameUniforms;
      refs[1] = opts.sceneCopyView;
      refs[2] = opts.depthView;
      refs[3] = opts.waterSurfaceView;
      refs[4] = wdView;
      refs[5] = nrView;
      refs[6] = opts.probeView;
      refs[7] = opts.probeSampler;
    }

    const motionView = opts.motionView ?? this.#dummyMotionView;
    if (
      !this.#resolveBgs ||
      this.#boundMotion !== motionView ||
      this.#boundResolveWs !== opts.waterSurfaceView
    ) {
      const [hv0, hv1] = this.#histViews as [GPUTextureView, GPUTextureView];
      const makeResolveBg = (prev: GPUTextureView, dst: GPUTextureView, idx: number) =>
        this.#device.createBindGroup({
          label: `reflections.resolve.bg${idx}`,
          layout: this.#resolveLayout,
          entries: [
            { binding: 0, resource: { buffer: this.#resolveParamsBuf } },
            { binding: 1, resource: this.#rawView as GPUTextureView },
            { binding: 2, resource: prev },
            { binding: 3, resource: motionView },
            { binding: 4, resource: this.#linSampler },
            { binding: 5, resource: dst },
            { binding: 6, resource: opts.waterSurfaceView },
            { binding: 7, resource: this.#nearestSampler },
          ],
        });
      this.#resolveBgs = [makeResolveBg(hv1, hv0, 0), makeResolveBg(hv0, hv1, 1)];
      this.#boundMotion = motionView;
      this.#boundResolveWs = opts.waterSurfaceView;
    }
    this.#historyValid = temporalWanted;
  }

  /** Resets indirect counters and `wetFlag` before Pass 1 classify runs. */
  clearWetFlag(encoder: GPUCommandEncoder): void {
    if (this.#destroyed) return;
    if (typeof encoder.copyBufferToBuffer === 'function') {
      encoder.copyBufferToBuffer(this.#indirectInitBuf, 0, this.#indirectBuf, 0, INDIRECT_BYTES);
    }
    if (!this.#wetClassifyRan) return;
    if (typeof encoder.clearBuffer === 'function') {
      encoder.clearBuffer(this.#wetFlagBuf, 0, 4);
    } else {
      this.#device.queue.writeBuffer(this.#wetFlagBuf, 0, WET_FLAG_ZERO);
    }
  }

  /** Starts a non-blocking GPU->CPU readback of `wetFlag` after `encodeIntoPass`. */
  readbackWetFlag(encoder: GPUCommandEncoder): void {
    if (this.#destroyed || !this.#wetClassifyRan || this.#wetReadPending) return;
    const staging = this.#wetFlagStaging;
    if (staging.mapState !== undefined && staging.mapState !== 'unmapped') return;
    if (
      typeof encoder.copyBufferToBuffer !== 'function' ||
      typeof staging.mapAsync !== 'function' ||
      typeof this.#device.queue?.onSubmittedWorkDone !== 'function'
    ) {
      return;
    }
    encoder.copyBufferToBuffer(this.#wetFlagBuf, 0, staging, 0, 4);
    this.#wetReadPending = true;
    const gen = this.#wetGen;
    const queue = this.#device.queue;
    queueMicrotask(() => {
      void queue
        .onSubmittedWorkDone()
        .then(() => {
          if (this.#destroyed || this.#wetFlagStaging !== staging) return;
          return staging.mapAsync(GPUMapMode.READ);
        })
        .then(() => {
          if (this.#destroyed || this.#wetFlagStaging !== staging) return;
          try {
            const wet = new Uint32Array(staging.getMappedRange())[0] ?? 1;
            if (gen === this.#wetGen) {
              this.#wetDryStreak = wet !== 0 ? 0 : Math.min(this.#wetDryStreak + 1, 8);
            }
          } finally {
            try {
              staging.unmap();
            } catch {
              // Buffer may already be unmapped or destroyed on device loss.
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (this.#wetFlagStaging === staging) this.#wetReadPending = false;
        });
    });
  }

  /** Classifies active 16x16 water & wet-opaque tiles into indirect dispatch lists (Pass 1). */
  encodeClassifyIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#classifyBg) return;
    pass.setPipeline(this.#classifyPipe);
    pass.setBindGroup(0, this.#classifyBg);
    const wgX = this.#usingSubgroupClassify ? Math.ceil(this.#tilesX / 2) : this.#tilesX;
    pass.dispatchWorkgroups(wgX, this.#tilesY, 1);
  }

  #baselineWaterPipe(mode: 0 | 1 | 2, sameRes: boolean): GPUComputePipeline {
    const key = (mode << 6) | (sameRes ? 1 : 0);
    let pipe = this.#ssrSpecPipes.get(key);
    if (!pipe) {
      const entryPoint =
        mode === 2 ? 'csWaterSsrChecker' : mode === 1 ? 'csWaterSsrQuarter' : 'csWaterSsr';
      const label =
        mode === 2
          ? 'reflections.waterChecker'
          : mode === 1
            ? 'reflections.waterQuarter'
            : 'reflections.water';
      pipe = this.#device.createComputePipeline({
        label,
        layout: this.#ssrPipeLayout,
        compute: {
          module: this.#ssrMod,
          entryPoint,
          constants: {
            SSR_SAME_RES: sameRes ? 1 : 0,
          },
        },
      });
      this.#ssrSpecPipes.set(key, pipe);
    }
    return pipe;
  }

  #requestSpecPipe(
    specKey: number,
    fallback: GPUComputePipeline,
    label: string,
    entryPoint: string,
    constants: Record<string, number>,
    pipeLayout: GPUPipelineLayout = this.#ssrPipeLayout,
    shaderMod: GPUShaderModule = this.#ssrMod,
  ): GPUComputePipeline {
    const cached = this.#ssrSpecPipes.get(specKey);
    if (cached) return cached;
    if (
      typeof this.#device.createComputePipelineAsync === 'function' &&
      !this.#ssrSpecPending.has(specKey)
    ) {
      this.#ssrSpecPending.add(specKey);
      void this.#device
        .createComputePipelineAsync({
          label,
          layout: pipeLayout,
          compute: {
            module: shaderMod,
            entryPoint,
            constants,
          },
        })
        .then(
          (pipe) => {
            this.#ssrSpecPending.delete(specKey);
            if (!this.#destroyed) {
              this.#ssrSpecPipes.set(specKey, pipe);
            }
          },
          () => {
            this.#ssrSpecPending.delete(specKey);
          },
        );
    }
    return fallback;
  }

  #getWaterPipe(mode: 0 | 1 | 2, sameRes: boolean): GPUComputePipeline {
    const sameBit = sameRes ? 1 : 0;
    const hizBit = this.#ssrHizEnabled ? 1 : 0;
    const wdBit = this.#ssrUseWaterDepth ? 1 : 0;
    if (mode !== 0) {
      // Quarter/checker temporal shaders specialize only Hi-Z (pruning the unused Hi-Z loop) and
      // waterDepth (pruning Citardauq fallback), keeping SSR_TEMPORAL dynamic to avoid Metal 3
      // binary-search loop unrolling register pressure (#736).
      const specKey = (mode << 6) | (wdBit << 4) | (hizBit << 2) | (1 << 1) | sameBit;
      const cached = this.#ssrSpecPipes.get(specKey);
      if (cached) return cached;
      const baseline = this.#baselineWaterPipe(mode, sameRes);
      if (this.#ssrSpecPending.has(specKey)) return baseline;
      const entryPoint = mode === 2 ? 'csWaterSsrChecker' : 'csWaterSsrQuarter';
      const label = mode === 2 ? 'reflections.waterChecker' : 'reflections.waterQuarter';
      return this.#requestSpecPipe(specKey, baseline, label, entryPoint, {
        SSR_SAME_RES: sameBit,
        SSR_SPEC_HIZ: 1,
        SSR_HIZ_ENABLED: hizBit,
        SSR_SPEC_WATER_DEPTH: 1,
        SSR_USE_WATER_DEPTH: wdBit,
      });
    }
    const tempBit = this.#ssrTemporal ? 1 : 0;
    const probeBit = this.#ssrProbeOnly ? 1 : 0;
    const specKey =
      (probeBit << 5) | (wdBit << 4) | (tempBit << 3) | (hizBit << 2) | (1 << 1) | sameBit;
    const cached = this.#ssrSpecPipes.get(specKey);
    if (cached) return cached;
    const baseline = this.#baselineWaterPipe(mode, sameRes);
    if (this.#ssrSpecPending.has(specKey)) return baseline;
    return this.#requestSpecPipe(specKey, baseline, 'reflections.water', 'csWaterSsr', {
      SSR_SAME_RES: sameBit,
      SSR_USE_SPEC: 1,
      SSR_HIZ_ENABLED: hizBit,
      SSR_TEMPORAL: tempBit,
      SSR_USE_WATER_DEPTH: wdBit,
      SSR_PROBE_ONLY: probeBit,
    });
  }

  #getWetOpaquePipe(): GPUComputePipeline {
    const hizBit = this.#ssrHizEnabled ? 1 : 0;
    const probeBit = this.#ssrProbeOnly ? 1 : 0;
    const specKey = (3 << 6) | (probeBit << 5) | (hizBit << 2) | (1 << 1);
    const cached = this.#ssrSpecPipes.get(specKey);
    if (cached) return cached;
    if (this.#ssrSpecPending.has(specKey)) return this.#opaquePipe;
    return this.#requestSpecPipe(
      specKey,
      this.#opaquePipe,
      'reflections.wetOpaque',
      'csWetOpaqueSsr',
      {
        SSR_USE_SPEC: 1,
        SSR_HIZ_ENABLED: hizBit,
        SSR_TEMPORAL: 0,
        SSR_USE_WATER_DEPTH: 0,
        SSR_PROBE_ONLY: probeBit,
      },
      this.#wetPipeLayout,
      this.#wetMod,
    );
  }

  /** Encodes indirect Hi-Z, active-tile water SSR, resolve and hero wet-opaque SSR (Pass 2). */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#waterBg || !this.#tileReadBg) return;
    const ind = this.#indirectBuf;
    const runWater = this.#waterActive || this.#waterDirty;
    if (runWater) {
      if (this.#runHiZ && this.#hizInitBg) {
        pass.setPipeline(this.#hizInitPipe);
        pass.setBindGroup(0, this.#hizInitBg);
        pass.dispatchWorkgroupsIndirect(ind, 0);
      }

      pass.setPipeline(this.#clearWaterPipe);
      pass.setBindGroup(0, this.#waterBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 48);

      const mode: 0 | 1 | 2 = this.#runCheckerTrace ? 2 : this.#runQuarterTrace ? 1 : 0;
      const waterPipe = this.#getWaterPipe(mode, this.#sameRes);
      pass.setPipeline(waterPipe);
      pass.setBindGroup(0, this.#waterBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 16);

      if (this.#runResolve) {
        const resolveBg = (this.#resolveBgs as [GPUBindGroup, GPUBindGroup])[this.#histIndex];
        pass.setPipeline(this.#clearResolvePipe);
        pass.setBindGroup(0, resolveBg);
        pass.setBindGroup(1, this.#tileReadBg);
        pass.dispatchWorkgroupsIndirect(ind, 48);

        pass.setPipeline(this.#runQuarterTrace ? this.#resolveQuarterPipe : this.#resolvePipe);
        pass.setBindGroup(0, resolveBg);
        pass.setBindGroup(1, this.#tileReadBg);
        pass.dispatchWorkgroupsIndirect(ind, 16);
      }
      if (!this.#waterActive) {
        this.#waterDirty = false;
      }
    }

    if (this.#wetClassifyRan) {
      pass.setPipeline(this.#clearWetPipe);
      pass.setBindGroup(0, this.#opaqueBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 80);

      pass.setPipeline(this.#getWetOpaquePipe());
      pass.setBindGroup(0, this.#opaqueBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 64);
    }
  }

  #wetCompositePipeline(format: GPUTextureFormat, indirect: boolean): GPURenderPipeline {
    const cache = indirect ? this.#compositePipes : this.#compositeFullPipes;
    let pipe = cache.get(format);
    if (pipe) return pipe;
    const targets: [GPUColorTargetState] = [
      {
        format,
        blend: {
          color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
          alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
        },
      },
    ];
    pipe = indirect
      ? this.#device.createRenderPipeline({
          label: `reflections.wetComposite.${format}`,
          layout: this.#compositePipeLayout,
          vertex: {
            module: this.#compositeMod,
            entryPoint: 'vsWetTile',
            buffers: [
              {
                arrayStride: 4,
                stepMode: 'instance',
                attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
              },
            ],
          },
          fragment: { module: this.#compositeMod, entryPoint: 'fsAdd', targets },
          primitive: { topology: 'triangle-list' },
        })
      : this.#device.createRenderPipeline({
          label: `reflections.wetComposite.full.${format}`,
          layout: this.#compositePipeLayout,
          vertex: { module: this.#compositeMod, entryPoint: 'vsFull' },
          fragment: { module: this.#compositeMod, entryPoint: 'fsAdd', targets },
          primitive: { topology: 'triangle-list' },
        });
    cache.set(format, pipe);
    return pipe;
  }

  /** Additively blends hero-tier wet opaque reflections onto `colorView` (no STORAGE_BINDING needed). */
  encodeWetComposite(
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    format: GPUTextureFormat = REFLECTION_FORMAT,
  ): void {
    if (this.#destroyed || !this.#runWetOpaque || !this.#wetCompositeBg) return;
    if (this.#wetDryStreak >= 2) return;
    // Resolve the expected pipeline before opening the render pass so pipeline compilation
    // errors never leave an active GPURenderPassEncoder open or #compAttachment.view pinned.
    const wantIndirect = this.#wetTilesBuf !== null;
    const preferredPipe = this.#wetCompositePipeline(format, wantIndirect);
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#compAttachment.view = colorView;
      pass = encoder.beginRenderPass(this.#compPassDesc);
      const canIndirect =
        wantIndirect &&
        typeof pass.drawIndirect === 'function' &&
        typeof pass.setVertexBuffer === 'function';
      if (canIndirect) {
        pass.setPipeline(preferredPipe);
        pass.setBindGroup(0, this.#wetCompositeBg);
        pass.setVertexBuffer(0, this.#wetTilesBuf as GPUBuffer);
        pass.drawIndirect(this.#indirectBuf, WET_DRAW_INDIRECT_OFFSET);
      } else {
        const fullPipe = wantIndirect ? this.#wetCompositePipeline(format, false) : preferredPipe;
        pass.setPipeline(fullPipe);
        pass.setBindGroup(0, this.#wetCompositeBg);
        pass.draw(3);
      }
    } finally {
      if (pass) pass.end();
      this.#compAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  #releaseTargets(retireOnly: boolean): void {
    const disposeTex = (t: GPUTexture | null) => {
      if (!t) return;
      if (retireOnly) this.#retiredTextures.push(t);
      else t.destroy();
    };
    const disposeBuf = (b: GPUBuffer | null) => {
      if (!b) return;
      if (retireOnly) this.#retiredBuffers.push(b);
      else b.destroy();
    };
    disposeTex(this.#hizTex);
    disposeBuf(this.#hizUniform);
    disposeTex(this.#rawTex);
    if (this.#histTex) {
      disposeTex(this.#histTex[0]);
      disposeTex(this.#histTex[1]);
    }
    disposeTex(this.#wetTex);
    disposeBuf(this.#tileStateBuf);
    disposeBuf(this.#waterTilesBuf);
    disposeBuf(this.#clearWaterTilesBuf);
    disposeBuf(this.#wetTilesBuf);
    disposeBuf(this.#clearWetTilesBuf);
    this.#hizTex = null;
    this.#hizView = null;
    this.#hizUniform = null;
    this.#hizInitBg = null;
    this.#hizBoundDepth = null;
    this.#rawTex = null;
    this.#rawView = null;
    this.#histTex = null;
    this.#histViews = null;
    this.#wetTex = null;
    this.#wetView = null;
    this.#wetW = 0;
    this.#wetH = 0;
    this.#tilesX = 0;
    this.#tilesY = 0;
    this.#hizW = 0;
    this.#hizH = 0;
    this.#wetCompositeBg = null;
    this.#tileStateBuf = null;
    this.#waterTilesBuf = null;
    this.#clearWaterTilesBuf = null;
    this.#wetTilesBuf = null;
    this.#clearWetTilesBuf = null;
    this.#tileReadBg = null;
    this.#classifyBg = null;
    this.#boundClassifyRefs[0] = null;
    this.#boundClassifyRefs[1] = null;
    this.#waterBg = null;
    this.#opaqueBg = null;
    this.#resolveBgs = null;
    this.#boundMotion = null;
    this.#boundResolveWs = null;
    this.#boundDims[0] = 0;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#hasUploadedSsrParams = false;
    this.#hasUploadedResolveParams = false;
    this.#lastUploadedBytes = 0;
    this.#drainRetired();
    this.#releaseTargets(false);
    this.#dummyWaterDepth.destroy();
    this.#dummyRgba.destroy();
    this.#dummyMotion.destroy();
    this.#ssrParamsBuf.destroy();
    this.#resolveParamsBuf.destroy();
    this.#wetFlagBuf.destroy();
    this.#wetFlagStaging.destroy();
    this.#indirectBuf.destroy();
    this.#indirectInitBuf.destroy();
    this.#ssrSpecPipes.clear();
    this.#ssrSpecPending.clear();
    this.#compositePipes.clear();
    this.#compositeFullPipes.clear();
    this.#compAttachment.view = undefined as unknown as GPUTextureView;
  }
}
