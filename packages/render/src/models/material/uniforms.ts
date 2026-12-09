// The model material's uniform block and bind group layout. One block per (culture, ring
// condition, province) combination; it changes when the player crosses into another province,
// never per frame, so the pass writes it on change only.
import type { ProvinceStyleData } from '@arcward/content';
import type { Condition, Rgb } from '@arcward/core';
import type { ProvinceSurfaceSet } from '../../terrain/materials/index.ts';
import { MODEL_MAX_MATERIALS } from './contract-mirror.ts';
import { culturePalette, MODEL_SLOT_FINISH } from './palette.ts';
import { COVER_KIND, coverRampFor, type ModelProvinceLook, modelProvinceLook } from './province.ts';
import { weatherAmount } from './weathering.ts';

/** Size of `ModelMaterial` in material.wgsl.ts: 14 x vec4<f32>. */
export const MODEL_MATERIAL_UNIFORM_BYTES = 14 * 16;
export const MODEL_MATERIAL_UNIFORM_FLOATS = MODEL_MATERIAL_UNIFORM_BYTES / 4;

/** Edge wear shown on a pristine model, as a share of full wear (handled, not weathered). */
export const EDGE_WEAR_PRISTINE = 0.12;

export interface ModelMaterialParams {
  /** The builder culture's seed (a ring's or a site's). Ignored when `palette` is given. */
  cultureSeed?: number | bigint;
  /** Eight linear RGB colours, one per material id. Default: `culturePalette(cultureSeed)`. */
  palette?: readonly Rgb[];
  condition: Condition;
  province?: string | ProvinceStyleData | ProvinceSurfaceSet | ModelProvinceLook;
}

function isLook(p: ModelMaterialParams['province']): p is ModelProvinceLook {
  return typeof p === 'object' && p !== null && 'dustRgb' in p;
}

function finite(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

/**
 * Packs the block into `out` (at least `MODEL_MATERIAL_UNIFORM_FLOATS` floats from
 * `offsetFloats`). Allocation-free when `palette` and a `ModelProvinceLook` are passed in.
 */
export function writeModelMaterialUniforms(
  out: Float32Array,
  params: ModelMaterialParams,
  offsetFloats = 0,
): void {
  if (out.length < offsetFloats + MODEL_MATERIAL_UNIFORM_FLOATS) {
    throw new RangeError('writeModelMaterialUniforms: buffer too small');
  }
  const palette = params.palette ?? culturePalette(params.cultureSeed ?? 0);
  const look = isLook(params.province) ? params.province : modelProvinceLook(params.province);
  const o = offsetFloats;
  for (let i = 0; i < MODEL_MAX_MATERIALS; i++) {
    const c = palette[i];
    const f = MODEL_SLOT_FINISH[i];
    out[o + i * 4] = finite(c?.[0], 0.5);
    out[o + i * 4 + 1] = finite(c?.[1], 0.5);
    out[o + i * 4 + 2] = finite(c?.[2], 0.5);
    out[o + i * 4 + 3] = finite(f?.roughness, 0.6);
    out[o + 32 + i] = finite(f?.metallic, 0);
  }
  out[o + 40] = weatherAmount(params.condition);
  out[o + 41] = EDGE_WEAR_PRISTINE;
  out[o + 42] = 0;
  out[o + 43] = 0;
  out[o + 44] = look.dustRgb[0];
  out[o + 45] = look.dustRgb[1];
  out[o + 46] = look.dustRgb[2];
  out[o + 47] = look.dustAmount;
  out[o + 48] = look.coverRgb[0];
  out[o + 49] = look.coverRgb[1];
  out[o + 50] = look.coverRgb[2];
  out[o + 51] = look.coverRoughness;
  const ramp = coverRampFor(look.cover);
  out[o + 52] = ramp[0];
  out[o + 53] = ramp[1];
  out[o + 54] = ramp[2];
  out[o + 55] = COVER_KIND[look.cover];
}

/** Fragment-visible uniform buffer at `binding`. The pass chooses the group index. */
export function modelMaterialBindGroupLayoutDescriptor(
  binding = 0,
  label = 'model-material',
): GPUBindGroupLayoutDescriptor {
  return {
    label,
    entries: [
      {
        binding,
        // GPUShaderStage.FRAGMENT; a literal so this module also loads in Node tests.
        visibility: 2,
        buffer: { type: 'uniform', minBindingSize: MODEL_MATERIAL_UNIFORM_BYTES },
      },
    ],
  };
}

export function createModelMaterialBindGroupLayout(
  device: GPUDevice,
  binding = 0,
): GPUBindGroupLayout {
  return device.createBindGroupLayout(modelMaterialBindGroupLayoutDescriptor(binding));
}
