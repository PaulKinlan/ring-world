// Uniform upload and compute dispatch helpers for AtmosphereHifiPass.encode() (zero allocations, zero wall-clock timing).
import type { RingSpec } from '@arcward/core';
import type { FroxelVolumeManager } from './froxel-temporal.ts';
import type { HifiAtmosParams } from './model.ts';
import type { HifiAtmosTierSettings } from './tiers.ts';
import {
  HIFI_ATMOS_UNIFORM_BYTES,
  HIFI_ATMOS_UNIFORM_FLOATS,
  type packHifiAtmosUniforms,
} from './uniforms.ts';

export function isValidHifiFrameInputs(
  ring: RingSpec | undefined,
  rawTimeS: number,
  view: { ts0: number; s: number; u: number; h: number },
): boolean {
  return Boolean(
    ring &&
      Number.isFinite(ring.radiusM) &&
      ring.radiusM > 0 &&
      Number.isFinite(ring.widthM) &&
      ring.widthM > 0 &&
      Number.isFinite(ring.circumferenceM) &&
      ring.circumferenceM > 0 &&
      Number.isFinite(rawTimeS) &&
      Number.isFinite(view.ts0) &&
      Number.isFinite(view.s) &&
      Number.isFinite(view.u) &&
      Number.isFinite(view.h),
  );
}

export function uploadDirtyHifiUniforms(
  device: GPUDevice,
  paramsBuffer: GPUBuffer,
  uniformData: Float32Array,
  lastUploadedUniforms: Float32Array,
  hasUploadedUniforms: boolean,
): { uploadedBytes: number; hasUploadedUniforms: boolean } {
  let uniformsDirty = !hasUploadedUniforms;
  if (!uniformsDirty) {
    for (let i = 0; i < HIFI_ATMOS_UNIFORM_FLOATS; i++) {
      if (uniformData[i] !== lastUploadedUniforms[i]) {
        uniformsDirty = true;
        break;
      }
    }
  }
  if (!uniformsDirty) {
    return { uploadedBytes: 0, hasUploadedUniforms };
  }
  lastUploadedUniforms.set(uniformData);
  device.queue.writeBuffer(
    paramsBuffer,
    0,
    uniformData.buffer,
    uniformData.byteOffset,
    HIFI_ATMOS_UNIFORM_BYTES,
  );
  return { uploadedBytes: HIFI_ATMOS_UNIFORM_BYTES, hasUploadedUniforms: true };
}

interface HifiComputeDispatchInput {
  encoder: GPUCommandEncoder;
  computePassDesc: GPUComputePassDescriptor;
  cfg: HifiAtmosTierSettings;
  packed: ReturnType<typeof packHifiAtmosUniforms>;
  params: HifiAtmosParams;
  effCamH: number;
  viewU: number;
  timeS: number;
  lutDirty: boolean;
  skyViewDirty: boolean;
  skyLightDirty: boolean;
  lastStaticKey: Float64Array;
  lastSkyViewKey: Float64Array;
  lastSkyLightKey: Float64Array;
  transPipe: GPUComputePipeline;
  transBG: GPUBindGroup;
  msPipe: GPUComputePipeline;
  msBG: GPUBindGroup;
  svPipe: GPUComputePipeline;
  svBG: GPUBindGroup;
  slPipe: GPUComputePipeline;
  slBG: GPUBindGroup;
  froxPipe: GPUComputePipeline;
  froxDispatch: NonNullable<ReturnType<FroxelVolumeManager['prepareBindGroupAndUniforms']>>;
  canCopySkyLight: boolean;
}

interface HifiComputeDispatchResult {
  lutDirty: boolean;
  skyViewDirty: boolean;
  skyLightDirty: boolean;
  lutRebuildsDelta: number;
  skyViewRebuildsDelta: number;
  copySkyLight: boolean;
}

export function dispatchAtmosphereHifiCompute(
  input: HifiComputeDispatchInput,
): HifiComputeDispatchResult {
  const {
    cfg,
    packed,
    params: p,
    effCamH,
    viewU,
    timeS,
    lastStaticKey: sk,
    lastSkyViewKey: svk,
    lastSkyLightKey: slk,
    froxDispatch,
  } = input;

  let lutDirty = input.lutDirty;
  let skyViewDirty = input.skyViewDirty;
  let skyLightDirty = input.skyLightDirty;
  let lutRebuildsDelta = 0;
  let skyViewRebuildsDelta = 0;
  let copySkyLight = false;

  const staticChanged =
    lutDirty ||
    sk[0] !== p.airThicknessM ||
    sk[1] !== p.density ||
    sk[2] !== p.haze ||
    sk[3] !== p.hazeScale ||
    sk[4] !== p.tintRGB[0] ||
    sk[5] !== p.tintRGB[1] ||
    sk[6] !== p.tintRGB[2] ||
    sk[7] !== p.starRadiance[0] ||
    sk[8] !== p.starRadiance[1] ||
    sk[9] !== p.starRadiance[2] ||
    sk[10] !== cfg.transmittanceSteps;

  const cp = input.encoder.beginComputePass(input.computePassDesc);
  try {
    if (staticChanged) {
      cp.setPipeline(input.transPipe);
      cp.setBindGroup(0, input.transBG);
      cp.dispatchWorkgroups(Math.ceil(cfg.transmittanceW / 8), Math.ceil(cfg.transmittanceH / 8));

      cp.setPipeline(input.msPipe);
      cp.setBindGroup(0, input.msBG);
      cp.dispatchWorkgroups(cfg.msSize, cfg.msSize);

      sk[0] = p.airThicknessM;
      sk[1] = p.density;
      sk[2] = p.haze;
      sk[3] = p.hazeScale;
      sk[4] = p.tintRGB[0];
      sk[5] = p.tintRGB[1];
      sk[6] = p.tintRGB[2];
      sk[7] = p.starRadiance[0];
      sk[8] = p.starRadiance[1];
      sk[9] = p.starRadiance[2];
      sk[10] = cfg.transmittanceSteps;
      lutDirty = false;
      skyViewDirty = true;
      skyLightDirty = true;
      lutRebuildsDelta = 1;
    }

    const svFinite =
      Number.isFinite(packed.sunDir[0]) &&
      Number.isFinite(packed.sunDir[1]) &&
      Number.isFinite(packed.sunDir[2]) &&
      Number.isFinite(packed.sunVisible) &&
      Number.isFinite(effCamH);
    const skyViewChanged =
      svFinite &&
      (skyViewDirty ||
        !Number.isFinite(svk[0]) ||
        !Number.isFinite(svk[4]) ||
        Math.abs((svk[0] ?? 0) - packed.sunDir[0]) > 5e-4 ||
        Math.abs((svk[1] ?? 0) - packed.sunDir[1]) > 5e-4 ||
        Math.abs((svk[2] ?? 0) - packed.sunDir[2]) > 5e-4 ||
        Math.abs((svk[3] ?? 0) - packed.sunVisible) > 5e-4 ||
        Math.abs((svk[4] ?? 0) - effCamH) > 25);

    if (skyViewChanged) {
      cp.setPipeline(input.svPipe);
      cp.setBindGroup(0, input.svBG);
      cp.dispatchWorkgroups(Math.ceil(cfg.skyViewW / 8), Math.ceil(cfg.skyViewH / 8));

      svk[0] = packed.sunDir[0];
      svk[1] = packed.sunDir[1];
      svk[2] = packed.sunDir[2];
      svk[3] = packed.sunVisible;
      svk[4] = effCamH;
      skyViewDirty = false;
      skyLightDirty = true;
      skyViewRebuildsDelta = 1;
    }

    const slFinite =
      svFinite &&
      Number.isFinite(p.archBrightness) &&
      Number.isFinite(packed.camSNorm) &&
      Number.isFinite(viewU) &&
      Number.isFinite(timeS);
    const skyLightChanged =
      slFinite &&
      (skyLightDirty ||
        !Number.isFinite(slk[0]) ||
        !Number.isFinite(slk[7]) ||
        Math.abs((slk[0] ?? 0) - packed.sunDir[0]) > 5e-4 ||
        Math.abs((slk[1] ?? 0) - packed.sunDir[1]) > 5e-4 ||
        Math.abs((slk[2] ?? 0) - packed.sunDir[2]) > 5e-4 ||
        Math.abs((slk[3] ?? 0) - packed.sunVisible) > 5e-4 ||
        Math.abs((slk[4] ?? 0) - p.archBrightness) > 5e-4 ||
        Math.abs((slk[5] ?? 0) - packed.camSNorm) > 2e-3 ||
        Math.abs((slk[6] ?? 0) - viewU) > 200 ||
        Math.abs((slk[7] ?? 0) - timeS) > 1.0);

    if (skyLightChanged) {
      cp.setPipeline(input.slPipe);
      cp.setBindGroup(0, input.slBG);
      cp.dispatchWorkgroups(1);

      slk[0] = packed.sunDir[0];
      slk[1] = packed.sunDir[1];
      slk[2] = packed.sunDir[2];
      slk[3] = packed.sunVisible;
      slk[4] = p.archBrightness;
      slk[5] = packed.camSNorm;
      slk[6] = viewU;
      slk[7] = timeS;
      skyLightDirty = false;
      copySkyLight = input.canCopySkyLight;
    }

    cp.setPipeline(froxDispatch.pipelineOverride ?? input.froxPipe);
    cp.setBindGroup(0, froxDispatch.bindGroup);
    cp.dispatchWorkgroups(froxDispatch.workgroupsX, froxDispatch.workgroupsY);
  } finally {
    cp.end();
  }

  return {
    lutDirty,
    skyViewDirty,
    skyLightDirty,
    lutRebuildsDelta,
    skyViewRebuildsDelta,
    copySkyLight,
  };
}
