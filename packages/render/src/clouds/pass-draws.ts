// Specialized compute/composite pipeline lookup, fused compute march+reproject dispatch, and composite draw helpers.
import {
  type FrameContext,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type QualityLevel,
  type QualityPreset,
  type RingSpec,
} from '@arcward/core';
import type { HifiAtmosphereResources } from '../atmosphere-hifi/tiers.ts';
import { type HifiFrameContext, READ_ONLY_DEPTH_STENCIL } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import type { CloudNoise } from './noise.ts';
import {
  destroyCloudTargets,
  ensureCloudBindGroups,
  ensureCloudTargets,
  flushCloudRetiredResources,
  resolveCloudAtmoBindGroup,
} from './pass-resources.ts';
import type { CloudRuntimeState } from './pass-shared.ts';
import {
  buildCloudFallbackPrevVp,
  packAndUploadCloudUniforms,
  resolveCloudCpuSunActive,
  runCloudPrepareShadowStep,
} from './pass-uniforms.ts';
import type { CloudShadowMap } from './shadowmap.ts';

function resolveCloudMarchPipe(
  state: CloudRuntimeState,
  device: GPUDevice,
  marchPipes: Record<QualityLevel, GPUComputePipeline>,
  level: QualityLevel,
  preset: QualityPreset,
  tier: typeof QUALITY_TIERS.laptop,
  useSun: boolean,
  useDetail: boolean,
  useDissolve: boolean,
): GPUComputePipeline {
  const isHero = level === 'hero' ? 1 : 0;
  const presetSlot = preset === 'low' ? 0 : preset === 'medium' ? 1 : preset === 'high' ? 2 : 3;
  const subKey = (useSun ? 4 : 0) | (useDetail ? 2 : 0) | (useDissolve ? 1 : 0);
  const key = (presetSlot << 3) | subKey;
  const cached = state.marchSpecPipes[key];
  if (cached) return cached;
  const bit = 1 << subKey;
  if (
    ((state.marchSpecPendingMask[presetSlot] ?? 0) & bit) === 0 &&
    ((state.marchSpecFailedMask[presetSlot] ?? 0) & bit) === 0 &&
    state.marchPipeLayout &&
    state.marchMod &&
    typeof device.createComputePipelineAsync === 'function'
  ) {
    const gen = state.initGen;
    const layout = state.marchPipeLayout;
    const module = state.marchMod;
    state.marchSpecPendingMask[presetSlot] = (state.marchSpecPendingMask[presetSlot] ?? 0) | bit;
    try {
      let pending!: Promise<void>;
      pending = device
        .createComputePipelineAsync({
          label: `clouds march ${preset}`,
          layout,
          compute: {
            module,
            entryPoint: 'main',
            constants: {
              CLOUD_STEPS: tier.cloudSteps,
              CLOUD_LIGHT_STEPS: tier.cloudLightSteps,
              CLOUD_DETAIL_LIGHT_STEPS: isHero ? 2 : 1,
              CLOUD_MAX_EMPTY_STRIDE: isHero ? 4 : 2,
              CLOUD_USE_SUN: useSun ? 1 : 0,
              CLOUD_USE_DETAIL: useDetail ? 1 : 0,
              CLOUD_USE_FAR_DISSOLVE: useDissolve ? 1 : 0,
            },
          },
        })
        .then(
          (pipe) => {
            state.marchSpecPendingMask[presetSlot] =
              (state.marchSpecPendingMask[presetSlot] ?? 0) & ~bit;
            if (state.initGen !== gen || state.device !== device) return;
            state.marchSpecPipes[key] = pipe;
          },
          () => {
            state.marchSpecPendingMask[presetSlot] =
              (state.marchSpecPendingMask[presetSlot] ?? 0) & ~bit;
            if (state.initGen === gen && state.device === device) {
              state.marchSpecFailedMask[presetSlot] =
                (state.marchSpecFailedMask[presetSlot] ?? 0) | bit;
            }
          },
        )
        .finally(() => {
          state.pendingSpecPromises.delete(pending);
        });
      state.pendingSpecPromises.add(pending);
    } catch {
      state.marchSpecPendingMask[presetSlot] = (state.marchSpecPendingMask[presetSlot] ?? 0) & ~bit;
      state.marchSpecFailedMask[presetSlot] = (state.marchSpecFailedMask[presetSlot] ?? 0) | bit;
    }
  }
  return marchPipes[level];
}

export function resolveCloudCompOverlayPipe(
  state: CloudRuntimeState,
  device: GPUDevice,
  readOnlyDepth: boolean,
  fallback: GPURenderPipeline,
): GPURenderPipeline {
  const existing = readOnlyDepth ? state.compPipeReadOnlyOverlay : state.compPipeOverlay;
  if (existing) return existing;
  const bit = readOnlyDepth ? 2 : 1;
  if (
    (state.compOverlayPendingMask & bit) === 0 &&
    (state.compOverlayFailedMask & bit) === 0 &&
    state.compPipeLayout &&
    state.compMod &&
    typeof device.createRenderPipelineAsync === 'function'
  ) {
    const gen = state.initGen;
    const layout = state.compPipeLayout;
    const module = state.compMod;
    state.compOverlayPendingMask |= bit;
    try {
      let pending!: Promise<void>;
      pending = device
        .createRenderPipelineAsync({
          label: readOnlyDepth
            ? 'clouds composite (ro-depth, overlay)'
            : 'clouds composite (overlay)',
          layout,
          vertex: {
            module,
            entryPoint: 'vs',
            buffers: [
              {
                arrayStride: 4,
                stepMode: 'instance',
                attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
              },
            ],
          },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { CLOUD_SHADOW_OVERLAY: 1 },
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-strip' },
          ...(readOnlyDepth ? { depthStencil: READ_ONLY_DEPTH_STENCIL } : {}),
        })
        .then(
          (pipe) => {
            state.compOverlayPendingMask &= ~bit;
            if (state.initGen !== gen || state.device !== device) return;
            if (readOnlyDepth) state.compPipeReadOnlyOverlay = pipe;
            else state.compPipeOverlay = pipe;
          },
          () => {
            state.compOverlayPendingMask &= ~bit;
            if (state.initGen === gen && state.device === device) {
              state.compOverlayFailedMask |= bit;
            }
          },
        )
        .finally(() => {
          state.pendingSpecPromises.delete(pending);
        });
      state.pendingSpecPromises.add(pending);
    } catch {
      state.compOverlayPendingMask &= ~bit;
      state.compOverlayFailedMask |= bit;
    }
  }
  return fallback;
}

/** Runs shadow prep (if not pre-run), allocates quarter-res targets, uploads uniforms, and dispatches march + reproject. */
export function runCloudComputeStep(
  state: CloudRuntimeState,
  ctx: FrameContext,
  device: GPUDevice,
  noise: CloudNoise,
  shadow: CloudShadowMap,
  marchPipes: Record<QualityLevel, GPUComputePipeline>,
  reprojPipe: GPUComputePipeline,
  uBuf: GPUBuffer,
  ring: RingSpec,
  hifiRes: HifiAtmosphereResources | null,
): boolean {
  const hifiCtx = ctx as HifiFrameContext;
  const frameSeq = hifiCtx.frameSeq;
  const preRun = frameSeq !== undefined && state.preparedShadowSeq === frameSeq;
  const priorCpuMs = preRun ? state.preparedShadowCpuMs : 0;
  state.lastPriorShadowCpuMs = priorCpuMs;
  state.preparedShadowSeq = -1;
  state.preparedShadowCpuMs = 0;
  flushCloudRetiredResources(state);

  const active = preRun
    ? state.preparedActive
    : runCloudPrepareShadowStep(state, ctx, device, noise, shadow, ring);
  if (!active) {
    state.lastUploadedBytes = 0;
    state.stats.active = false;
    state.stats.usingHifiAtmosphere = false;
    if (state.rawColor) {
      destroyCloudTargets(state, false);
      state.stats.quarterWidth = 0;
      state.stats.quarterHeight = 0;
    }
    state.resetNext = true;
    state.hasPrevCam = false;
    state.preparedCompActive = false;
    state.preparedCompScissorH = 0;
    state.preparedCompUseSparse = 0;
    return false;
  }
  state.stats.active = true;

  const level = QUALITY_LEVEL_OF[ctx.quality];
  const preset: QualityPreset = hifiCtx.preset ?? (level === 'hero' ? 'high' : 'low');
  const tier = hifiCtx.tierSettings ?? QUALITY_TIERS[level];

  const rawW = ctx.targets?.internalWidth ?? ctx.width;
  const rawH = ctx.targets?.internalHeight ?? ctx.height;
  const safeWidth = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 1;
  const safeHeight = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 1;
  ensureCloudTargets(state, device, safeWidth, safeHeight, tier.cloudScale);
  ensureCloudBindGroups(
    state,
    device,
    ctx.frameUniforms,
    ctx.depthView,
    shadow.view as GPUTextureView,
  );

  const usingHifi = hifiRes !== null;
  const atmoBg = resolveCloudAtmoBindGroup(state, device, hifiRes);
  const hifiToggled = usingHifi !== state.prevUsingHifi;
  state.prevUsingHifi = usingHifi;
  state.stats.usingHifiAtmosphere = usingHifi;

  const vpRes = buildCloudFallbackPrevVp(state, ctx, ring);
  const reset = state.resetNext || vpRes.jumped || hifiToggled || !state.reprojectEnabled;
  if (reset) state.stats.historyResets++;
  state.resetNext = false;

  const { scissorH, useSparse, horizonDissolve } = packAndUploadCloudUniforms(
    state,
    ctx,
    hifiCtx,
    device,
    noise,
    uBuf,
    ring,
    tier,
    usingHifi,
    reset,
    vpRes.useFallback,
  );

  const wgX = Math.ceil(state.qW / 8);
  const wgY = Math.ceil(state.qH / 8);
  const marchWgX = Math.ceil(state.qW / 16);
  const activeQRows =
    scissorH <= 0
      ? 0
      : scissorH >= state.fullH
        ? state.qH
        : Math.min(state.qH, Math.ceil((scissorH * state.qH) / state.fullH) + 2);
  const marchRows = activeQRows === 0 ? 0 : Math.min(state.qH, activeQRows + 1);
  const marchWgY = marchRows === 0 ? 0 : Math.ceil(marchRows / 2);

  const readIdx = state.histRead as 0 | 1;
  const writeIdx: 0 | 1 = readIdx === 0 ? 1 : 0;
  const reprojRows = Math.min(state.qH, Math.max(activeQRows, state.histWrittenMaxQY[writeIdx]));
  const reprojWgY = reprojRows === 0 ? 0 : Math.min(wgY, Math.ceil(reprojRows / 8));
  if (useSparse === 1 && reprojWgY > 0) {
    ctx.encoder.clearBuffer(state.tileFlagsBuf as GPUBuffer, 0, state.tileFlagsBytes);
    ctx.encoder.clearBuffer(state.indirectArgsBuf as GPUBuffer, 4, 4);
  }
  if (marchWgY > 0 || reprojWgY > 0) {
    const marchPipe =
      marchWgY > 0
        ? resolveCloudMarchPipe(
            state,
            device,
            marchPipes,
            level,
            preset,
            tier,
            resolveCloudCpuSunActive(state),
            state.detailEnabled,
            horizonDissolve > 0,
          )
        : null;
    const computePass = ctx.encoder.beginComputePass(state.computePassDesc);
    try {
      if (marchPipe) {
        computePass.setPipeline(marchPipe);
        computePass.setBindGroup(0, state.marchBg as GPUBindGroup);
        computePass.setBindGroup(1, atmoBg);
        computePass.dispatchWorkgroups(marchWgX, marchWgY, 1);
      }
      if (reprojWgY > 0) {
        computePass.setPipeline(reprojPipe);
        computePass.setBindGroup(0, (state.reprojBgs as [GPUBindGroup, GPUBindGroup])[readIdx]);
        computePass.dispatchWorkgroups(wgX, reprojWgY, 1);
      }
    } finally {
      computePass.end();
    }
  }
  state.histWrittenMaxQY[writeIdx] = activeQRows;
  state.histRead = writeIdx;
  state.stats.quarterWidth = state.qW;
  state.stats.quarterHeight = state.qH;
  state.stats.shadowMapSize = shadow.size;
  state.stats.weatherUpdates = noise.weatherUpdates;
  state.preparedCompActive = true;
  state.preparedCompScissorH = scissorH;
  state.preparedCompUseSparse = useSparse;
  state.preparedCompWriteIdx = writeIdx;
  return true;
}

/** Issues the full-res bilateral upsample composite draw on an active color render pass. */
export function recordCloudCompositeDraw(
  state: CloudRuntimeState,
  compPass: GPURenderPassEncoder,
  pipe: GPURenderPipeline,
  writeIdx: 0 | 1,
  scissorH: number,
  useSparse: number,
): void {
  if (scissorH < state.fullH && typeof compPass.setScissorRect === 'function') {
    compPass.setScissorRect(0, 0, state.fullW, scissorH);
  }
  compPass.setPipeline(pipe);
  compPass.setBindGroup(0, (state.compBgs as [GPUBindGroup, GPUBindGroup])[writeIdx]);
  if (useSparse === 1) {
    compPass.setVertexBuffer(0, state.tileCoordsBuf as GPUBuffer);
    compPass.drawIndirect(state.indirectArgsBuf as GPUBuffer, 0);
  } else {
    compPass.setVertexBuffer(0, state.fullQuadInstanceBuf as GPUBuffer);
    compPass.draw(4, 1);
  }
}
