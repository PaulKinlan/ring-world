// Per-frame frustum culling, bucket sorting, WASM/TS packing, role tagging, and buffer upload.
import { type FrameContext, MODEL_INSTANCE_STRIDE, MODEL_LOD_COUNT } from '@arcward/core';
import {
  createModelsCullPackTsScratch,
  cullAndCountModelsTs,
  packModelsEntriesTs,
} from './cull-pack-ts.ts';

type ModelsCullPackTsScratch = ReturnType<typeof createModelsCullPackTsScratch>;

import { type ModelMeshState, resolveModelRadius } from './pass-mesh.ts';
import {
  BUCKETS_PER_MODEL,
  C_FADE_OTHER_VISIBLE,
  C_SOLID_VISIBLE,
  CLASSES,
  CRAFT_ATTITUDE_SLOT_IDX,
  GPU_BUF_COPY_DST,
  GPU_BUF_STORAGE,
  INSTANCE_BYTES,
  INSTANCE_STRIDE,
  MACRO_CLEAR_MIN_SQ,
  MAX_MODEL_INSTANCES,
  MAX_MODELS,
  MIN_ENTRY_CAPACITY,
  MODEL_MACRO_ONLY_CLEAR_M,
  type ModelBucketView,
  ROLE_SEED_MAX,
} from './pass-shared.ts';
import { getModelsCullPackWasmKernel, type ModelsCullPackWasmKernel } from './wasm.ts';

export interface ModelCullState extends ModelBucketView {
  readonly tsScratch: ModelsCullPackTsScratch;
  readonly bucketCount: Uint32Array;
  readonly bucketStart: Uint32Array;
  readonly bucketFill: Uint32Array;
  readonly bucketMacroOnly: Uint8Array;
  readonly retireBufPrev: GPUBuffer[];
  readonly retireBufNow: GPUBuffer[];
  hasMacroOnlyBuckets: boolean;
  maxModel: number;
  entries: number;
  visibleEntries: number;
  instanceBuffer: GPUBuffer | null;
  entryCapacity: number;
  bindGroup: GPUBindGroup | null;
  bindGroupUniforms: GPUBuffer | null;
}

export interface ModelRoleState {
  readonly roles: Uint32Array;
  rolesAny: boolean;
  rolesDirty: boolean;
  rolesBuffer: GPUBuffer | null;
}

/** Allocates long-lived CPU sorting buckets and GPU instance-ring state for a ModelPass. */
export function createModelCullState(): ModelCullState {
  return {
    tsScratch: createModelsCullPackTsScratch(),
    bucketCount: new Uint32Array(MAX_MODELS * BUCKETS_PER_MODEL),
    bucketStart: new Uint32Array(MAX_MODELS * BUCKETS_PER_MODEL + 1),
    bucketFill: new Uint32Array(MAX_MODELS * BUCKETS_PER_MODEL),
    bucketMacroOnly: new Uint8Array(MAX_MODELS * MODEL_LOD_COUNT),
    retireBufPrev: [],
    retireBufNow: [],
    hasMacroOnlyBuckets: false,
    maxModel: -1,
    entries: 0,
    visibleEntries: 0,
    instanceBuffer: null,
    entryCapacity: 0,
    bindGroup: null,
    bindGroupUniforms: null,
  };
}

/** Retires instance buffers deferred from two frames ago and advances the current generation. */
export function flushRetiredModelBuffers(cull: ModelCullState): void {
  for (let i = 0; i < cull.retireBufPrev.length; i++) {
    cull.retireBufPrev[i]?.destroy();
  }
  cull.retireBufPrev.length = 0;
  for (let i = 0; i < cull.retireBufNow.length; i++) {
    const buf = cull.retireBufNow[i];
    if (buf) cull.retireBufPrev.push(buf);
  }
  cull.retireBufNow.length = 0;
}

/** Immediately destroys all active and deferred retired GPU instance buffers on pass teardown. */
export function drainRetiredModelBuffers(cull: ModelCullState): void {
  cull.instanceBuffer?.destroy();
  cull.instanceBuffer = null;
  for (let i = 0; i < cull.retireBufPrev.length; i++) cull.retireBufPrev[i]?.destroy();
  cull.retireBufPrev.length = 0;
  for (let i = 0; i < cull.retireBufNow.length; i++) cull.retireBufNow[i]?.destroy();
  cull.retireBufNow.length = 0;
  cull.entryCapacity = 0;
  cull.bindGroup = null;
  cull.bindGroupUniforms = null;
}

/**
 * Culls and packs all instances into GPU storage buffers once per frame, returning the
 * timestamp passed in (`0` if aborted early before work began).
 */
export function prepareModelsFrame(
  ctx: FrameContext,
  device: GPUDevice,
  groupLayout: GPUBindGroupLayout,
  cull: ModelCullState,
  mesh: ModelMeshState,
  roleState: ModelRoleState,
  instances: Float32Array,
  count: number,
  thresholds: readonly number[],
  band: number,
  resolveRadius: (mi: number) => number,
): number {
  const frameUniforms = ctx.frameUniforms;
  if (!frameUniforms) return 0;

  if (mesh.store) {
    const ev = mesh.store.stats.evictions;
    if (ev !== mesh.lastEvictions) {
      mesh.lastEvictions = ev;
      mesh.requested.fill(0);
    }
  }
  const t0 = performance.now();

  // Camera basis and frustum, from the view (camera.ts viewProjection conventions).
  const v = ctx.view;
  const yaw = Number.isFinite(v.yaw) ? v.yaw : 0;
  const pitch = Number.isFinite(v.pitch) ? v.pitch : 0;
  const fov = Number.isFinite(v.fovRad) && v.fovRad > 0 ? v.fovRad : 1.2;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;
  const heightPx = ctx.height > 0 ? ctx.height : 1;
  const aspect = ctx.width > 0 ? ctx.width / heightPx : 1;
  const tanY = Math.tan(0.5 * fov);
  const tanX = tanY * aspect;
  const invX = 1 / Math.sqrt(1 + tanX * tanX);
  const invY = 1 / Math.sqrt(1 + tanY * tanY);

  const wasm = getModelsCullPackWasmKernel();
  if (
    wasm &&
    MODEL_LOD_COUNT === 3 &&
    MODEL_INSTANCE_STRIDE === 8 &&
    MAX_MODELS === 256 &&
    count <= MAX_MODEL_INSTANCES
  ) {
    prepareWasmFrame(
      wasm,
      device,
      groupLayout,
      frameUniforms,
      cull,
      mesh,
      roleState,
      instances,
      count,
      thresholds,
      band,
      fov,
      heightPx,
      fx,
      fy,
      fz,
      rx,
      ry,
      ux,
      uy,
      uz,
      tanX,
      tanY,
      invX,
      invY,
    );
    return t0;
  }

  prepareTsFrame(
    device,
    groupLayout,
    frameUniforms,
    cull,
    mesh,
    roleState,
    instances,
    count,
    thresholds,
    band,
    resolveRadius,
    fov,
    heightPx,
    fx,
    fy,
    fz,
    rx,
    ry,
    ux,
    uy,
    uz,
    tanX,
    tanY,
    invX,
    invY,
  );
  return t0;
}

function prepareWasmFrame(
  wasm: ModelsCullPackWasmKernel,
  device: GPUDevice,
  groupLayout: GPUBindGroupLayout,
  frameUniforms: GPUBuffer,
  cull: ModelCullState,
  mesh: ModelMeshState,
  roleState: ModelRoleState,
  instances: Float32Array,
  n: number,
  thresholds: readonly number[],
  band: number,
  fov: number,
  heightPx: number,
  fx: number,
  fy: number,
  fz: number,
  rx: number,
  ry: number,
  ux: number,
  uy: number,
  uz: number,
  tanX: number,
  tanY: number,
  invX: number,
  invY: number,
): void {
  const focal = 1 / Math.tan(0.5 * fov);
  const levels = Math.min(MODEL_LOD_COUNT, thresholds.length + 1);
  const th0 = thresholds[0] ?? 0;
  const th1 = thresholds[1] ?? 0;
  const edgeRatio = band > 0 ? 2 ** band : 1;

  wasm.instances.set(instances.subarray(0, n * MODEL_INSTANCE_STRIDE));
  wasm.radii.set(mesh.wasmRadii);

  let total = wasm.pass1CullCount(
    n,
    heightPx,
    focal,
    fx,
    fy,
    fz,
    rx,
    ry,
    ux,
    uy,
    uz,
    tanX,
    tanY,
    invX,
    invY,
    band,
    levels,
    th0,
    th1,
    edgeRatio,
  );

  if ((wasm.res[2] as number) !== 0) {
    let resolvedPositive = false;
    for (let m = 0; m < MAX_MODELS; m++) {
      if (wasm.missingFlags[m] === 1) {
        const r = resolveModelRadius(mesh, m);
        wasm.radii[m] = Number.isFinite(r) && r > 0 ? r : 0;
        if (Number.isFinite(r) && r > 0) resolvedPositive = true;
      }
    }
    if (resolvedPositive) {
      total = wasm.pass1CullCount(
        n,
        heightPx,
        focal,
        fx,
        fy,
        fz,
        rx,
        ry,
        ux,
        uy,
        uz,
        tanX,
        tanY,
        invX,
        invY,
        band,
        levels,
        th0,
        th1,
        edgeRatio,
      );
    }
  }

  const maxModel = wasm.res[1] as number;
  cull.maxModel = maxModel;
  if (maxModel >= 0) {
    const buckets = (maxModel + 1) * BUCKETS_PER_MODEL;
    cull.bucketStart.set(wasm.bucketStart.subarray(0, buckets + 1));
  } else {
    cull.bucketStart[0] = 0;
  }
  if (total === 0) return;

  ensureEntryCapacity(device, groupLayout, frameUniforms, cull, roleState.rolesBuffer, total);
  const visibleEntries = wasm.pass2Pack(n);
  tagRoles(device, roleState, cull.bucketStart, wasm.staging, maxModel);
  markMacroBuckets(cull, mesh.radius, wasm.staging, maxModel);
  cull.entries = total;
  cull.visibleEntries = visibleEntries;
  device.queue.writeBuffer(
    cull.instanceBuffer as GPUBuffer,
    0,
    wasm.staging.buffer,
    wasm.staging.byteOffset,
    total * INSTANCE_BYTES,
  );
}

function prepareTsFrame(
  device: GPUDevice,
  groupLayout: GPUBindGroupLayout,
  frameUniforms: GPUBuffer,
  cull: ModelCullState,
  mesh: ModelMeshState,
  roleState: ModelRoleState,
  instances: Float32Array,
  n: number,
  thresholds: readonly number[],
  band: number,
  resolveRadius: (mi: number) => number,
  fov: number,
  heightPx: number,
  fx: number,
  fy: number,
  fz: number,
  rx: number,
  ry: number,
  ux: number,
  uy: number,
  uz: number,
  tanX: number,
  tanY: number,
  invX: number,
  invY: number,
): void {
  const maxModel = cullAndCountModelsTs(
    instances,
    n,
    cull.tsScratch,
    cull.bucketCount,
    cull.bucketStart,
    cull.bucketFill,
    mesh.radius,
    mesh.radiusKnown,
    resolveRadius,
    thresholds,
    band,
    fov,
    heightPx,
    fx,
    fy,
    fz,
    rx,
    ry,
    ux,
    uy,
    uz,
    tanX,
    tanY,
    invX,
    invY,
  );
  cull.maxModel = maxModel;
  const total = maxModel < 0 ? 0 : (cull.bucketStart[(maxModel + 1) * BUCKETS_PER_MODEL] as number);
  if (total === 0) return;

  ensureEntryCapacity(device, groupLayout, frameUniforms, cull, roleState.rolesBuffer, total);
  const out = cull.tsScratch.staging;
  const visibleEntries = packModelsEntriesTs(instances, n, cull.tsScratch, cull.bucketFill);
  tagRoles(device, roleState, cull.bucketStart, out, maxModel);
  markMacroBuckets(cull, mesh.radius, out, maxModel);
  cull.entries = total;
  cull.visibleEntries = visibleEntries;
  device.queue.writeBuffer(
    cull.instanceBuffer as GPUBuffer,
    0,
    out.buffer,
    out.byteOffset,
    total * INSTANCE_BYTES,
  );
}

/**
 * Uploads the role words when they changed, and puts `m + 1` into the integer part of the
 * tint seed (slot 6) of every packed copy of a model `m` whose word is not the identity.
 */
function tagRoles(
  device: GPUDevice,
  roleState: ModelRoleState,
  bucketStart: Uint32Array,
  out: Float32Array,
  maxModel: number,
): void {
  if (roleState.rolesDirty && roleState.rolesBuffer) {
    device.queue.writeBuffer(roleState.rolesBuffer, 0, roleState.roles);
    roleState.rolesDirty = false;
  }
  const attSlot = roleState.roles[CRAFT_ATTITUDE_SLOT_IDX] ?? 0;
  if (!roleState.rolesAny && attSlot === 0) return;
  const last = Math.min(maxModel, MAX_MODELS - 1);
  for (let m = 0; m <= last; m++) {
    if (roleState.roles[m + 1] === 0 && m + 1 !== attSlot) continue;
    const from = bucketStart[m * BUCKETS_PER_MODEL] as number;
    const to = bucketStart[(m + 1) * BUCKETS_PER_MODEL] as number;
    for (let e = from; e < to; e++) {
      const at = e * INSTANCE_STRIDE + 6;
      const seed = out[at] as number;
      const f = seed - Math.floor(seed);
      // Below 1 even after rounding to f32 at m + 1 = 256 (spacing 2^-15).
      out[at] = m + 1 + Math.min(f, ROLE_SEED_MAX);
    }
  }
}

function ensureEntryCapacity(
  device: GPUDevice,
  groupLayout: GPUBindGroupLayout,
  frameUniforms: GPUBuffer,
  cull: ModelCullState,
  rolesBuffer: GPUBuffer | null,
  entries: number,
): void {
  if (entries > cull.entryCapacity || !cull.instanceBuffer) {
    let cap = Math.max(MIN_ENTRY_CAPACITY, cull.entryCapacity);
    while (cap < entries) cap *= 2;
    const next = device.createBuffer({
      label: 'models.instances',
      size: cap * INSTANCE_BYTES,
      usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
    });
    if (cull.instanceBuffer) cull.retireBufNow.push(cull.instanceBuffer);
    cull.instanceBuffer = next;
    cull.entryCapacity = cap;
    cull.bindGroup = null;
  }
  if (!cull.bindGroup || cull.bindGroupUniforms !== frameUniforms) {
    cull.bindGroup = device.createBindGroup({
      label: 'models',
      layout: groupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: cull.instanceBuffer as GPUBuffer } },
        { binding: 2, resource: { buffer: rolesBuffer as GPUBuffer } },
      ],
    });
    cull.bindGroupUniforms = frameUniforms;
  }
}

/**
 * Marks each `(m, lod)` bucket whose visible instances all sit beyond `MODEL_MACRO_ONLY_CLEAR_M`
 * (+ scaled bounding radius), allowing `MODEL_MACRO_ONLY` lit pipelines to skip compiling 3D noise
 * live registers for distant buckets with 100% bit-identical output.
 */
function markMacroBuckets(
  cull: ModelCullState,
  radius: Float32Array,
  out: Float32Array,
  maxModel: number,
): void {
  let anyMacro = false;
  const start = cull.bucketStart;
  const flags = cull.bucketMacroOnly;
  const last = Math.min(maxModel, MAX_MODELS - 1);
  for (let m = 0; m <= last; m++) {
    const baseR = radius[m] as number;
    const mBase = m * BUCKETS_PER_MODEL;
    const fBase = m * MODEL_LOD_COUNT;
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      const b = mBase + lod * CLASSES;
      const first = start[b + C_SOLID_VISIBLE] as number;
      const end = start[b + C_FADE_OTHER_VISIBLE + 1] as number;
      if (end <= first) {
        flags[fBase + lod] = 0;
        continue;
      }
      let allFar = true;
      for (let e = first, at = first * INSTANCE_STRIDE; e < end; e++, at += INSTANCE_STRIDE) {
        const x = out[at] as number;
        const y = out[at + 1] as number;
        const z = out[at + 2] as number;
        const dSq = x * x + y * y + z * z;
        if (dSq < MACRO_CLEAR_MIN_SQ) {
          allFar = false;
          break;
        }
        if (baseR > 0) {
          const scale = out[at + 4] as number;
          if (scale > 0) {
            const clear = MODEL_MACRO_ONLY_CLEAR_M + baseR * scale;
            if (dSq < clear * clear) {
              allFar = false;
              break;
            }
          }
        }
      }
      flags[fBase + lod] = allFar ? 1 : 0;
      if (allFar) anyMacro = true;
    }
  }
  cull.hasMacroOnlyBuckets = anyMacro;
}
