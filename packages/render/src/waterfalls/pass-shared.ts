// Shared constants, WGSL assembly, O'Neill window helpers, octagon billboard mesh, and types for WaterfallsPass.
import type { WaterLook } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { SKY_ATMOS_WGSL } from '../sky/atmosphere.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import type { RapidsTuning, WaterfallFeature } from './features.ts';
import waterfallsBodyWgsl from './waterfalls.wgsl?raw';

/** Feature flag gating this pass behind `?flags=render-waterfalls`. */
export const flag = 'render-waterfalls';

/**
 * Local pass order: after AtmospherePass (300) and before CloudsPass (310) so both near falls
 * against terrain and 200+ km rim cascades against the rim wall share exact aerial perspective.
 */
export const WATERFALLS_PASS_ORDER = PASS_ORDER.sky > 0 ? 305 : 305;

/** Finite hue-preserving HDR cap (matches `WATERFALLS_HDR_CAP` in `waterfalls.wgsl`). */
export const WATERFALLS_HDR_CAP = 16;

export const MAX_RIBBON_INSTANCES = 128;
export const RIBBON_INSTANCE_FLOATS = 16; // 4 * vec4<f32> = 64 bytes
export const RIBBON_INSTANCE_BYTES = RIBBON_INSTANCE_FLOATS * 4;
export const WATERFALL_PARAMS_FLOATS = 52; // 13 * vec4<f32> = 208 bytes
export const WATERFALL_PARAMS_BYTES = WATERFALL_PARAMS_FLOATS * 4;

export const GPU_STAGE_VERTEX = 0x1;
export const GPU_STAGE_FRAGMENT = 0x2;
export const GPU_BUF_COPY_DST = 0x8;
export const GPU_BUF_INDEX = 0x10;
export const GPU_BUF_VERTEX = 0x20;
export const GPU_BUF_UNIFORM = 0x40;
export const GPU_BUF_STORAGE = 0x80;
const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

export const WATERFALLS_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  SKY_LIGHT_WGSL,
  SKY_ATMOS_WGSL,
  waterfallsBodyWgsl,
);

const WF_F16_ALIAS_F32 = 'alias wf16 = f32;\nalias wf16v2 = vec2<f32>;\nalias wf16v3 = vec3<f32>;';
const WF_F16_ALIAS_F16 = 'alias wf16 = f16;\nalias wf16v2 = vec2<f16>;\nalias wf16v3 = vec3<f16>;';

const RIBBON_FRESNEL_F32_SNIPPET =
  '  let ndotl = max(dot(pertN, L), 0.0);\n' +
  '  let ndotv = max(dot(pertN, V), 0.05);\n' +
  '  let oneMinusV = 1.0 - ndotv;\n' +
  '  let fresnel = 0.04 + 0.96 * oneMinusV * oneMinusV * oneMinusV * (1.0 - foamMask * 0.72);';

const RIBBON_FRESNEL_F16_SNIPPET =
  '  let ndotl16 = max(dot(vec3<f16>(pertN), vec3<f16>(L)), 0.0h);\n' +
  '  let ndotl = f32(ndotl16);\n' +
  '  let ndotv = max(dot(vec3<f16>(pertN), vec3<f16>(V)), 0.05h);\n' +
  '  let oneMinusV = 1.0h - ndotv;\n' +
  '  let fresnel = f32(0.04h + 0.96h * oneMinusV * oneMinusV * oneMinusV * (1.0h - f16(foamMask) * 0.72h));';

/**
 * Builds the waterfalls WGSL module source, enabling `shader-f16` on supported hardware while
 * preserving an identical `f32` fallback when `shader-f16` is unavailable (e.g. SwiftShader).
 */
export function buildWaterfallsShaderWgsl(useF16: boolean): string {
  if (!useF16) return WATERFALLS_SHADER_WGSL;
  return `enable f16;\n${WATERFALLS_SHADER_WGSL.replace(WF_F16_ALIAS_F32, WF_F16_ALIAS_F16).replace(
    RIBBON_FRESNEL_F32_SNIPPET,
    RIBBON_FRESNEL_F16_SNIPPET,
  )}`;
}

/** Prebuilt `shader-f16` waterfalls WGSL source. */
export const WATERFALLS_SHADER_F16_WGSL = buildWaterfallsShaderWgsl(true);

/**
 * Returns the O'Neill Option B (`ends === 'caps'`, `3L+3W`) window-band pair count (`> 0` on
 * banded cylinders including even `bands: 6`, odd `bands: 3`, and defaulted `oneill-banded-v1`
 * with omitted `bands`; `0` on open Ringworlds and Option A continuous-land cylinders).
 */
export function waterfallsOneillBandPairCount(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if ('generator' in ring && ring.generator === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B structural Glass Window Strip where
 * terrain waterfalls and cascades cannot anchor. Uses multi-tile `absS(pos)` + `floorMod`.
 */
export function isWaterfallOnOneillWindow(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = waterfallsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = floorMod((pos.ts0 * TILE_BASE_M + pos.s) / circ, 1);
  const stripRing = windowBandPairCount(ring) > 0 ? ring : DEFAULT_BANDED_STRIP;
  return isOneillWindowStrip(stripRing, sNorm);
}

export interface WaterfallsPipelineTriplet {
  readonly ribbon: GPURenderPipeline;
  readonly volume: GPURenderPipeline;
  readonly billboard: GPURenderPipeline;
}

export interface WaterfallsPassStats {
  readonly registeredFeatures: number;
  readonly drawnRibbons: number;
  readonly drawnBillboards: number;
  readonly drawnVolumes: number;
  readonly excludedOptionB: number;
  readonly lastEncodeCpuMs: number;
}

export interface WaterfallsPassOptions {
  readonly look?: WaterLook;
  readonly initialFeatures?: readonly WaterfallFeature[];
  readonly rapidsTuning?: RapidsTuning;
  readonly reducedMotion?: boolean;
}

export function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Builds an 8-vertex circumscribed regular octagon around the unit circle (`r <= 1`) so soft
 * circular mist billboards shed the 4 wasted `r > 1` quad corners (~17.2% fewer rasterized
 * pixels before `vsBillboard` further shrinks by `rMax`).
 */
export function buildBillboardOctagonMesh(): {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly indexCount: number;
} {
  const sides = 8;
  const radius = 1 / Math.cos(Math.PI / sides);
  const vertices = new Float32Array(sides * 4);
  for (let i = 0; i < sides; i++) {
    const theta = (i + 0.5) * ((Math.PI * 2) / sides);
    const x = radius * Math.cos(theta);
    const y = radius * Math.sin(theta);
    const o = i * 4;
    vertices[o] = x;
    vertices[o + 1] = y;
    vertices[o + 2] = 0.5 + 0.5 * x;
    vertices[o + 3] = 0.5 + 0.5 * y;
  }
  const indices = new Uint16Array((sides - 2) * 3);
  for (let t = 0; t < sides - 2; t++) {
    const o = t * 3;
    indices[o] = 0;
    indices[o + 1] = t + 1;
    indices[o + 2] = t + 2;
  }
  return { vertices, indices, indexCount: indices.length };
}
