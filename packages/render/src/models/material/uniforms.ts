// GPU uniform layout, bind group layout, and zero-allocation `writeModelMaterialUniforms()`
// helper for `render-model-weathering` (zero colour texture bindings).
import type { ProvinceStyleData } from '@arcward/content';
import type { Condition, Seed } from '@arcward/core';
import type { ProvinceSurfaceSet } from '../../terrain/materials/provinces.ts';
import { MODEL_MAX_MATERIALS } from './_contract-mirror.ts';
import {
  CULTURE_SLOT_PBR,
  culturePalette,
  cultureSeedUnit,
  provinceAccumulationPreset,
  WEATHER_PATINA_COLOR,
  WEATHER_RUST_COLOR,
  WEATHER_STAIN_COLOR,
  weatherAmount,
} from './weathering.ts';

/**
 * Byte size of `ModelMaterialUniforms` in `material.wgsl.ts` (std140 aligned):
 *   - `palette[8]`   : 8 * 16 = 128 bytes
 *   - `pbrMeta[8]`   : 8 * 16 = 128 bytes
 *   - `weatherA`     : 16 bytes (`total, stains, rust, patina`)
 *   - `weatherB`     : 16 bytes (`roughnessBoost, edgeWearScale, cultureSeedHash, accumStrength`)
 *   - `accumColor`   : 16 bytes (`r, g, b, roughness`)
 *   - `accumParams`  : 16 bytes (`thresholdMin, thresholdMax, kindCode, accumBaseScale`)
 *   - `rustColor`    : 16 bytes (`r, g, b, roughness`)
 *   - `patinaColor`  : 16 bytes (`r, g, b, roughness`)
 *   - `stainColor`   : 16 bytes (`r, g, b, roughness`)
 * Total: 23 * 16 = 368 bytes (92 float32 lanes).
 */
export const MODEL_MATERIAL_UNIFORMS_BYTES = 23 * 16;
export const MODEL_MATERIAL_UNIFORMS_WORDS = 23 * 4;

export interface ModelMaterialUniformInput {
  readonly cultureSeed: Seed | number;
  readonly condition: Condition;
  readonly province?: string | ProvinceStyleData | ProvinceSurfaceSet;
  /** Optional override multiplier for province deposit strength (`1` default). */
  readonly accumStrengthScale?: number;
}

const SHADER_STAGE_VERTEX_AND_FRAGMENT =
  (globalThis.GPUShaderStage?.VERTEX ?? 0x1) | (globalThis.GPUShaderStage?.FRAGMENT ?? 0x2);

/**
 * Bind group layout entries for `ModelMaterialUniforms`.
 * Intentionally carries only the single uniform buffer — zero colour textures or samplers.
 */
export const MODEL_MATERIAL_BIND_GROUP_ENTRIES: readonly GPUBindGroupLayoutEntry[] = [
  {
    binding: 0,
    visibility: SHADER_STAGE_VERTEX_AND_FRAGMENT,
    buffer: {
      type: 'uniform',
      minBindingSize: MODEL_MATERIAL_UNIFORMS_BYTES,
    },
  },
];

/** Creates the WebGPU `GPUBindGroupLayout` for `ModelMaterialUniforms`. */
export function createModelMaterialBindGroupLayout(
  device: GPUDevice,
  label = 'model-material-layout',
): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label,
    entries: [...MODEL_MATERIAL_BIND_GROUP_ENTRIES],
  });
}

/** Creates the WebGPU `GPUBindGroup` binding a `ModelMaterialUniforms` GPU buffer. */
export function createModelMaterialBindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  buffer: GPUBuffer,
  label = 'model-material-bg',
): GPUBindGroup {
  return device.createBindGroup({
    label,
    layout,
    entries: [{ binding: 0, resource: { buffer, offset: 0, size: MODEL_MATERIAL_UNIFORMS_BYTES } }],
  });
}

function safeUnit(v: number, fallback: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;
}

/**
 * Packs `ModelMaterialUniforms` into `out` (or a new `Float32Array(MODEL_MATERIAL_UNIFORMS_WORDS)`).
 * Allocates zero heap objects when a caller supplies `out`.
 */
export function writeModelMaterialUniforms(
  input: ModelMaterialUniformInput,
  out: Float32Array = new Float32Array(MODEL_MATERIAL_UNIFORMS_WORDS),
): Float32Array {
  if (out.length < MODEL_MATERIAL_UNIFORMS_WORDS) {
    throw new RangeError(
      `writeModelMaterialUniforms: expected >= ${MODEL_MATERIAL_UNIFORMS_WORDS} floats, got ${out.length}`,
    );
  }

  const palette = culturePalette(input.cultureSeed);
  const weather = weatherAmount(input.condition);
  const preset = provinceAccumulationPreset(input.province);
  const seedHash = cultureSeedUnit(input.cultureSeed);
  const extraScale =
    input.accumStrengthScale !== undefined && Number.isFinite(input.accumStrengthScale)
      ? Math.max(0, Math.min(2, input.accumStrengthScale))
      : 1;

  // `palette[0..7]`: (r, g, b, metallic)
  let o = 0;
  for (let i = 0; i < MODEL_MAX_MATERIALS; i++) {
    const rgb = palette[i] ?? palette[0];
    const pbr = CULTURE_SLOT_PBR[i] ?? CULTURE_SLOT_PBR[0];
    out[o++] = safeUnit(rgb[0], 0.5);
    out[o++] = safeUnit(rgb[1], 0.5);
    out[o++] = safeUnit(rgb[2], 0.5);
    out[o++] = safeUnit(pbr.metallic, 0);
  }

  // `pbrMeta[0..7]`: (roughness, wearFactor, rustWeight, patinaWeight)
  for (let i = 0; i < MODEL_MAX_MATERIALS; i++) {
    const pbr = CULTURE_SLOT_PBR[i] ?? CULTURE_SLOT_PBR[0];
    out[o++] = safeUnit(pbr.roughness, 0.5);
    out[o++] = safeUnit(pbr.wearFactor, 0.5);
    out[o++] = safeUnit(pbr.rustWeight, 0.5);
    out[o++] = safeUnit(pbr.patinaWeight, 0.5);
  }

  // `weatherA`: (total, stains, rust, patina)
  out[o++] = safeUnit(weather.total, 0);
  out[o++] = safeUnit(weather.stains, 0);
  out[o++] = safeUnit(weather.rust, 0);
  out[o++] = safeUnit(weather.patina, 0);

  // `weatherB`: (roughnessBoost, edgeWearScale, cultureSeedHash, accumStrength)
  out[o++] = safeUnit(weather.roughnessBoost, 0);
  out[o++] = safeUnit(weather.edgeWearScale, 0.25);
  out[o++] = safeUnit(seedHash, 0);
  out[o++] = Math.max(0, Math.min(2, preset.strength * extraScale));

  // `accumColor`: (r, g, b, roughness)
  out[o++] = safeUnit(preset.color[0], 0.5);
  out[o++] = safeUnit(preset.color[1], 0.5);
  out[o++] = safeUnit(preset.color[2], 0.5);
  out[o++] = safeUnit(preset.roughness, 0.8);

  // `accumParams`: (thresholdMin, thresholdMax, kindCode, accumConditionScale)
  out[o++] = safeUnit(preset.thresholdMin, 0.36);
  out[o++] = safeUnit(preset.thresholdMax, 0.88);
  out[o++] = preset.kindCode;
  out[o++] = 0.2 + 0.8 * safeUnit(weather.total, 0);

  // `rustColor`: (r, g, b, roughness)
  out[o++] = WEATHER_RUST_COLOR[0];
  out[o++] = WEATHER_RUST_COLOR[1];
  out[o++] = WEATHER_RUST_COLOR[2];
  out[o++] = 0.88;

  // `patinaColor`: (r, g, b, roughness)
  out[o++] = WEATHER_PATINA_COLOR[0];
  out[o++] = WEATHER_PATINA_COLOR[1];
  out[o++] = WEATHER_PATINA_COLOR[2];
  out[o++] = 0.82;

  // `stainColor`: (r, g, b, roughness)
  out[o++] = WEATHER_STAIN_COLOR[0];
  out[o++] = WEATHER_STAIN_COLOR[1];
  out[o++] = WEATHER_STAIN_COLOR[2];
  out[o++] = 0.86;

  return out;
}
