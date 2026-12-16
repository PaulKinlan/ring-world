// Screen, lit-macro, and shadow-cascade GPU draw submission + shadow cascade culling mask.
import { MODEL_INSTANCE_FIELD, MODEL_INSTANCE_STRIDE, MODEL_LOD_COUNT } from '@arcward/core';
import { CASTER_REACH_M, type CascadeFrame } from '../shadows/cascades.ts';
import { MAX_CASCADES } from '../shadows/layout.ts';
import {
  hasDrawableShadowMesh,
  type ModelMeshState,
  meshFor,
  storeBuffersFor,
} from './pass-mesh.ts';
import {
  BUCKETS_PER_MODEL,
  C_FADE_DOM_VISIBLE,
  C_FADE_HIDDEN,
  C_FADE_OTHER_VISIBLE,
  C_SOLID_HIDDEN,
  C_SOLID_VISIBLE,
  CLASSES,
  MAX_MODELS,
  type ModelBucketView,
  type ModelDrawState,
  resolveLodRange,
} from './pass-shared.ts';

const F = MODEL_INSTANCE_FIELD;

/**
 * Computes the union bitmask (bit `c` = cascade `c`) of shadow cascades that active model
 * instances can cast into along `cascades.sun`. Allocates nothing per call and stops early
 * once all valid cascades are active.
 */
export function computeModelShadowCascadeMask(
  instances: Float32Array,
  instanceCount: number,
  radii: Float32Array,
  cascades: CascadeFrame,
  reachM: number = CASTER_REACH_M,
  drawableModels?: Uint8Array | null,
  modelLimit: number = MAX_MODELS,
): number {
  const cCount = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  if (cCount === 0 || instanceCount <= 0) return 0;
  const rawSunX = cascades.sun[0] ?? 0;
  const rawSunY = cascades.sun[1] ?? 0;
  const rawSunZ = cascades.sun[2] ?? 0;
  if (!(rawSunZ > 0)) return 0;
  const sunLen = Math.hypot(rawSunX, rawSunY, rawSunZ);
  if (!(sunLen > 1e-9) || !Number.isFinite(sunLen)) return 0;
  const invSunLen = 1 / sunLen;
  const sunX = rawSunX * invSunLen;
  const sunY = rawSunY * invSunLen;
  const sunZ = rawSunZ * invSunLen;

  const safeReach =
    reachM === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(reachM) && reachM > 0
        ? reachM
        : 0;
  const spheres = cascades.sphere;
  let validCascadeMask = 0;
  for (let c = 0; c < cCount; c++) {
    const so = c * 4;
    const sx = spheres[so] ?? NaN;
    const sy = spheres[so + 1] ?? NaN;
    const sz = spheres[so + 2] ?? NaN;
    const sr = spheres[so + 3] ?? 0;
    if (sr > 0 && Number.isFinite(sx + sy + sz + sr)) {
      validCascadeMask |= 1 << c;
    }
  }
  if (validCascadeMask === 0) return 0;

  const maxInst = Math.min(
    Math.floor(instanceCount),
    Math.floor(instances.length / MODEL_INSTANCE_STRIDE),
  );
  const maxModels = Math.min(
    MAX_MODELS,
    radii.length,
    Math.max(0, Math.floor(modelLimit)),
    drawableModels ? drawableModels.length : MAX_MODELS,
  );
  if (maxInst <= 0 || maxModels <= 0) return 0;

  let mask = 0;
  for (let i = 0; i < maxInst; i++) {
    const o = i * MODEL_INSTANCE_STRIDE;
    const m = instances[o + F.modelIndex] as number;
    const fade = instances[o + F.fade] as number;
    if (!(m >= 0 && m < maxModels) || !(fade > 0)) continue;
    const mi = m | 0;
    if (drawableModels && drawableModels[mi] === 0) continue;
    const baseR = radii[mi] as number;
    if (!(baseR > 0)) continue;
    const scale = instances[o + F.scale] as number;
    const r = baseR * Math.max(scale, 0);
    if (!(r > 0)) continue;
    const cx = instances[o + F.x] as number;
    const cy = instances[o + F.y] as number;
    const cz = instances[o + F.z] as number;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) continue;

    for (let c = 0; c < cCount; c++) {
      const bit = 1 << c;
      if ((mask & bit) !== 0 || (validCascadeMask & bit) === 0) continue;
      const so = c * 4;
      const sx = spheres[so] as number;
      const sy = spheres[so + 1] as number;
      const sz = spheres[so + 2] as number;
      const sr = spheres[so + 3] as number;
      const rx = cx - sx;
      const ry = cy - sy;
      const rz = cz - sz;
      const rSum = sr + r;
      const proj = rx * sunX + ry * sunY + rz * sunZ;
      if (proj < -rSum || proj > rSum + safeReach) continue;
      const perpSq = rx * rx + ry * ry + rz * rz - proj * proj;
      if (perpSq <= rSum * rSum) {
        mask |= bit;
        if (mask === validCascadeMask) return mask;
      }
    }
  }
  return mask;
}

/** Lit screen draws: routes all-distant `(m, lod)` buckets through `MODEL_MACRO_ONLY` when ready. */
export function drawModelsScreenLit(
  pass: GPURenderPassEncoder,
  solid: GPURenderPipeline,
  fade: GPURenderPipeline,
  solidMacro: GPURenderPipeline | null,
  fadeMacro: GPURenderPipeline | null,
  buckets: ModelBucketView,
  mesh: ModelMeshState,
  drawState: ModelDrawState,
): number {
  if (!buckets.hasMacroOnlyBuckets || !solidMacro || !fadeMacro) {
    return drawModelsScreen(pass, solid, fade, buckets, mesh, drawState);
  }
  drawState.vb = null;
  drawState.ib = null;
  let draws = 0;
  if (fade === solid && fadeMacro === solidMacro) {
    draws += drawFilteredLit(
      pass,
      solid,
      0,
      C_SOLID_VISIBLE,
      C_FADE_OTHER_VISIBLE,
      buckets,
      mesh,
      drawState,
    );
    draws += drawFilteredLit(
      pass,
      solidMacro,
      1,
      C_SOLID_VISIBLE,
      C_FADE_OTHER_VISIBLE,
      buckets,
      mesh,
      drawState,
    );
  } else {
    draws += drawFilteredLit(
      pass,
      solid,
      0,
      C_SOLID_VISIBLE,
      C_SOLID_VISIBLE,
      buckets,
      mesh,
      drawState,
    );
    draws += drawFilteredLit(
      pass,
      solidMacro,
      1,
      C_SOLID_VISIBLE,
      C_SOLID_VISIBLE,
      buckets,
      mesh,
      drawState,
    );
    draws += drawFilteredLit(
      pass,
      fade,
      0,
      C_FADE_DOM_VISIBLE,
      C_FADE_OTHER_VISIBLE,
      buckets,
      mesh,
      drawState,
    );
    draws += drawFilteredLit(
      pass,
      fadeMacro,
      1,
      C_FADE_DOM_VISIBLE,
      C_FADE_OTHER_VISIBLE,
      buckets,
      mesh,
      drawState,
    );
  }
  drawState.vb = null;
  drawState.ib = null;
  return draws;
}

/** Screen draws (prepass or lit). Returns the number of draw calls. */
export function drawModelsScreen(
  pass: GPURenderPassEncoder,
  solid: GPURenderPipeline,
  fade: GPURenderPipeline,
  buckets: ModelBucketView,
  mesh: ModelMeshState,
  drawState: ModelDrawState,
): number {
  drawState.vb = null;
  drawState.ib = null;
  let draws = 0;
  pass.setPipeline(solid);
  if (fade === solid) {
    // Depth 'equal' after the prepass shares one pipeline for solid and fading copies, whose
    // classes (C_SOLID_VISIBLE..C_FADE_OTHER_VISIBLE) sit contiguously in each (m, lod) bucket.
    for (let m = 0; m <= buckets.maxModel; m++) {
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        draws += drawRange(
          pass,
          m,
          lod,
          C_SOLID_VISIBLE,
          C_FADE_OTHER_VISIBLE,
          buckets,
          mesh,
          drawState,
        );
      }
    }
    drawState.vb = null;
    drawState.ib = null;
    return draws;
  }
  for (let m = 0; m <= buckets.maxModel; m++) {
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      draws += drawRange(pass, m, lod, C_SOLID_VISIBLE, C_SOLID_VISIBLE, buckets, mesh, drawState);
    }
  }
  pass.setPipeline(fade);
  for (let m = 0; m <= buckets.maxModel; m++) {
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      draws += drawRange(
        pass,
        m,
        lod,
        C_FADE_DOM_VISIBLE,
        C_FADE_OTHER_VISIBLE,
        buckets,
        mesh,
        drawState,
      );
    }
  }
  drawState.vb = null;
  drawState.ib = null;
  return draws;
}

/** Determines active shadow-casting model indices and computes their cascade bitmask. */
export function computePassShadowMask(
  cascades: CascadeFrame,
  buckets: ModelBucketView,
  mesh: ModelMeshState,
  instances: Float32Array,
  count: number,
  shadowDrawable: Uint8Array,
): number {
  const lastModel = Math.min(buckets.maxModel, MAX_MODELS - 1);
  let anyDrawable = false;
  for (let m = 0; m <= lastModel; m++) {
    const ok = mesh.radiusKnown[m] === 1 && hasDrawableShadowMesh(mesh, m);
    shadowDrawable[m] = ok ? 1 : 0;
    if (ok) anyDrawable = true;
  }
  if (!anyDrawable) return 0;
  return computeModelShadowCascadeMask(
    instances,
    count,
    mesh.radius,
    cascades,
    CASTER_REACH_M,
    shadowDrawable,
    lastModel + 1,
  );
}

/** Encodes solid + dominant-fade model shadow caster draw calls for `cascade`. Returns draw count. */
export function drawModelsShadow(
  pass: GPURenderPassEncoder,
  pShadow: GPURenderPipeline,
  pShadowFade: GPURenderPipeline,
  bindGroup: GPUBindGroup,
  buckets: ModelBucketView,
  mesh: ModelMeshState,
  drawState: ModelDrawState,
): number {
  drawState.vb = null;
  drawState.ib = null;
  let draws = 0;
  pass.setBindGroup(1, bindGroup);
  pass.setPipeline(pShadow);
  for (let m = 0; m <= buckets.maxModel; m++) {
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      draws += drawRange(pass, m, lod, C_SOLID_HIDDEN, C_SOLID_VISIBLE, buckets, mesh, drawState);
    }
  }
  pass.setPipeline(pShadowFade);
  for (let m = 0; m <= buckets.maxModel; m++) {
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      draws += drawRange(pass, m, lod, C_FADE_HIDDEN, C_FADE_HIDDEN, buckets, mesh, drawState);
      draws += drawRange(
        pass,
        m,
        lod,
        C_FADE_DOM_VISIBLE,
        C_FADE_DOM_VISIBLE,
        buckets,
        mesh,
        drawState,
      );
    }
  }
  drawState.vb = null;
  drawState.ib = null;
  return draws;
}

function drawFilteredLit(
  pass: GPURenderPassEncoder,
  pipe: GPURenderPipeline,
  wantMacro: 0 | 1,
  fromClass: number,
  toClass: number,
  buckets: ModelBucketView,
  mesh: ModelMeshState,
  drawState: ModelDrawState,
): number {
  let draws = 0;
  let bound = false;
  const flags = buckets.bucketMacroOnly;
  for (let m = 0; m <= buckets.maxModel; m++) {
    const fBase = m * MODEL_LOD_COUNT;
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      if (flags[fBase + lod] !== wantMacro) continue;
      const b = m * BUCKETS_PER_MODEL + lod * CLASSES;
      if (
        (buckets.bucketStart[b + toClass + 1] as number) <=
        (buckets.bucketStart[b + fromClass] as number)
      ) {
        continue;
      }
      if (!bound) {
        pass.setPipeline(pipe);
        bound = true;
      }
      draws += drawRange(pass, m, lod, fromClass, toClass, buckets, mesh, drawState);
    }
  }
  return draws;
}

/** Draws classes `fromClass..toClass` of bucket `(m, lod)`. Returns 1 if it drew. */
function drawRange(
  pass: GPURenderPassEncoder,
  m: number,
  lod: number,
  fromClass: number,
  toClass: number,
  buckets: ModelBucketView,
  meshState: ModelMeshState,
  drawState: ModelDrawState,
): number {
  const b = m * BUCKETS_PER_MODEL + lod * CLASSES;
  const first = buckets.bucketStart[b + fromClass] as number;
  const end = buckets.bucketStart[b + toClass + 1] as number;
  if (end <= first) return 0;
  if (meshState.getModel) {
    const mesh = meshFor(meshState, m, lod);
    if (!mesh) return 0;
    const range = resolveLodRange(mesh.model, lod);
    if (!range) return 0;
    if (drawState.vb !== mesh.vertexBuffer) {
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      drawState.vb = mesh.vertexBuffer;
    }
    if (drawState.ib !== mesh.indexBuffer) {
      pass.setIndexBuffer(mesh.indexBuffer, mesh.indexFormat);
      drawState.ib = mesh.indexBuffer;
    }
    pass.drawIndexed(range.indexCount, end - first, range.firstIndex, 0, first);
    return 1;
  }
  const buf = storeBuffersFor(meshState, m, lod);
  if (!buf || buf.indexCount <= 0) return 0;
  if (drawState.vb !== buf.vertexBuffer) {
    pass.setVertexBuffer(0, buf.vertexBuffer);
    drawState.vb = buf.vertexBuffer;
  }
  if (drawState.ib !== buf.indexBuffer) {
    pass.setIndexBuffer(buf.indexBuffer, buf.indexFormat);
    drawState.ib = buf.indexBuffer;
  }
  pass.drawIndexed(buf.indexCount, end - first, buf.firstIndex, 0, first);
  return 1;
}
