// Chunk queue, bounded nearest-first CPU/WASM remesh upload draining, culling, sorting, and instance upload.
import type { FrameContext, RingPos } from '@arcward/core';
import { type Hist, obs } from '@arcward/obs';
import { NEAR_M } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { DigAtlasPool } from './atlas-pool.ts';
import {
  diggingOneillBandPairCount,
  isDiggingPosInOneillWindow,
  safeDiggingDeltaS,
} from './cutouts.ts';
import type { DiggingGpuState } from './pass-pipelines.ts';
import {
  type AllAirMeta,
  classifyChunkMaterials,
  cloneOrigin,
  DEFAULT_CHUNK_SPAN_M,
  type DrawEntry,
  distanceSqToCamera,
  encodeLitSpecKey,
  encodePrepassSpecKey,
  INSTANCE_BYTES,
  INSTANCE_FLOATS,
  isFiniteOrigin,
  type PendingEntry,
  type ResidentMeta,
} from './pass-shared.ts';
import { DigMesherScratch, meshDensityChunk } from './surface-nets.ts';
import type { DensityChunkView, DigChunkMesh } from './types.ts';

interface DiggingQueueState {
  readonly maxChunks: number;
  readonly maxUploadsPerFrame: number;
  readonly uploadSliceMs: number;
  readonly instanceData: Float32Array<ArrayBuffer>;
  readonly instanceWords: Uint32Array;
  readonly uploadedInstanceWords: Uint32Array;
  uploadedInstanceWordCount: number;
  lastUploadedBytes: number;
  readonly remeshHist: Hist;
  readonly scratch: DigMesherScratch;
  readonly pending: Map<string, PendingEntry>;
  readonly pendingKeys: string[];
  readonly pendingDist: number[];
  readonly resident: Map<string, ResidentMeta>;
  readonly allAirChunks: Map<string, AllAirMeta>;
  readonly draws: DrawEntry[];
  readonly originScratch: RingPos;
  drawCount: number;
  excludedOptionB: number;
  preparedEncoder: GPUCommandEncoder | null;
  preparedFrameSeq: number | undefined;
  lastFrameUploads: number;
  totalUploads: number;
  droppedCapacity: number;
}

/** Allocates long-lived CPU queue, scratch mesher, and instance staging buffers. */
export function createDiggingQueueState(
  maxChunks: number,
  maxUploadsPerFrame: number,
  uploadSliceMs: number,
): DiggingQueueState {
  const instanceData = new Float32Array(new ArrayBuffer(maxChunks * INSTANCE_BYTES));
  const instanceWords = new Uint32Array(
    instanceData.buffer,
    instanceData.byteOffset,
    instanceData.length,
  );
  return {
    maxChunks,
    maxUploadsPerFrame,
    uploadSliceMs,
    instanceData,
    instanceWords,
    uploadedInstanceWords: new Uint32Array(instanceData.length),
    uploadedInstanceWordCount: -1,
    lastUploadedBytes: 0,
    remeshHist: obs.hist('digging.remesh.ms'),
    scratch: new DigMesherScratch(),
    pending: new Map<string, PendingEntry>(),
    pendingKeys: [],
    pendingDist: [],
    resident: new Map<string, ResidentMeta>(),
    allAirChunks: new Map<string, AllAirMeta>(),
    draws: [],
    originScratch: { ts0: 0, s: 0, u: 0, h: 0 },
    drawCount: 0,
    excludedOptionB: 0,
    preparedEncoder: null,
    preparedFrameSeq: undefined,
    lastFrameUploads: 0,
    totalUploads: 0,
    droppedCapacity: 0,
  };
}

/** Clears queued and resident chunk tracking without releasing GPU buffers. */
export function clearDiggingQueueChunks(q: DiggingQueueState): void {
  q.pending.clear();
  q.pendingKeys.length = 0;
  q.pendingDist.length = 0;
  q.resident.clear();
  q.allAirChunks.clear();
  q.draws.length = 0;
  q.drawCount = 0;
  q.excludedOptionB = 0;
  q.lastUploadedBytes = 0;
  q.uploadedInstanceWordCount = -1;
  q.preparedEncoder = null;
  q.preparedFrameSeq = undefined;
}

/** Queues a pre-meshed edited chunk for bounded GPU upload. */
export function enqueueDiggingMesh(
  q: DiggingQueueState,
  key: string,
  origin: RingPos,
  mesh: DigChunkMesh,
): void {
  if (!isFiniteOrigin(origin)) return;
  q.pending.set(key, {
    kind: 'mesh',
    key,
    origin: { ts0: origin.ts0, s: origin.s, u: origin.u, h: origin.h },
    spanM: DEFAULT_CHUNK_SPAN_M,
    mesh,
  });
}

/** Queues a padded density chunk for bounded Surface-Nets remesh and GPU upload. */
export function enqueueDiggingDensity(
  q: DiggingQueueState,
  key: string,
  origin: RingPos,
  chunk: DensityChunkView,
): void {
  if (!isFiniteOrigin(origin)) return;
  const pad = chunk.pad ?? 1;
  const voxelSizeM = chunk.voxelSizeM ?? 1;
  const rawSpan = (chunk.size - 2 * pad) * voxelSizeM;
  const spanM = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : DEFAULT_CHUNK_SPAN_M;
  q.pending.set(key, {
    kind: 'density',
    key,
    origin: { ts0: origin.ts0, s: origin.s, u: origin.u, h: origin.h },
    spanM,
    chunk,
  });
}

/** Removes a queued or resident chunk and immediately frees its atlas spans. */
export function removeDiggingChunk(
  q: DiggingQueueState,
  pool: DigAtlasPool | null,
  key: string,
): boolean {
  const hadPending = q.pending.delete(key);
  const hadResident = q.resident.delete(key);
  const hadAir = q.allAirChunks.delete(key);
  pool?.remove(key);
  return hadPending || hadResident || hadAir;
}

function drainUploads(q: DiggingQueueState, gpu: DiggingGpuState, ctx: FrameContext): void {
  q.lastFrameUploads = 0;
  const pool = gpu.pool;
  if (!pool || q.pending.size === 0) return;

  q.pendingKeys.length = 0;
  q.pendingDist.length = 0;
  for (const entry of q.pending.values()) {
    q.pendingKeys.push(entry.key);
    q.pendingDist.push(distanceSqToCamera(entry.origin, ctx));
  }

  const count = Math.min(q.maxUploadsPerFrame, q.pendingKeys.length);
  const startMs = performance.now();

  for (let u = 0; u < count; u++) {
    if (u > 0 && q.uploadSliceMs > 0 && performance.now() - startMs >= q.uploadSliceMs) {
      break;
    }
    let bestIdx = u;
    let bestDist = q.pendingDist[u] ?? Number.POSITIVE_INFINITY;
    for (let j = u + 1; j < q.pendingKeys.length; j++) {
      const d = q.pendingDist[j] ?? Number.POSITIVE_INFINITY;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = j;
      }
    }
    const key = q.pendingKeys[bestIdx];
    q.pendingKeys[bestIdx] = q.pendingKeys[u] ?? '';
    q.pendingDist[bestIdx] = q.pendingDist[u] ?? 0;
    if (!key) continue;

    const entry = q.pending.get(key);
    q.pending.delete(key);
    if (!entry) continue;

    if (!q.resident.has(key) && q.resident.size >= q.maxChunks) {
      q.droppedCapacity += 1;
      continue;
    }

    let mesh: DigChunkMesh;
    let res: ReturnType<DigAtlasPool['upsert']>;
    try {
      if (entry.kind === 'density') {
        const t0 = performance.now();
        mesh = meshDensityChunk(entry.chunk, q.scratch);
        q.remeshHist.add(performance.now() - t0);
      } else {
        mesh = entry.mesh;
      }
      res = pool.upsert(key, mesh);
    } catch {
      q.droppedCapacity += 1;
      continue;
    }
    if (!res.ok) {
      q.droppedCapacity += 1;
      continue;
    }
    if (res.slot === null) {
      q.resident.delete(key);
      if (entry.kind === 'density') {
        const sign = entry.chunk.positiveIsSolid === false ? -1 : 1;
        const isAllAir = entry.chunk.sdf.length > 0 && (entry.chunk.sdf[0] ?? 0) * sign < 0;
        if (isAllAir) {
          q.allAirChunks.set(key, {
            key,
            ts0: entry.origin.ts0,
            s: entry.origin.s,
            u: entry.origin.u,
            h: entry.origin.h,
            spanM: entry.spanM,
          });
        } else {
          q.allAirChunks.delete(key);
        }
      } else {
        q.allAirChunks.delete(key);
      }
    } else {
      q.allAirChunks.delete(key);
      const base = cloneOrigin(entry.origin);
      const { hasFoundation, hasRock } = classifyChunkMaterials(mesh.materials);
      q.resident.set(key, { ...base, key, spanM: entry.spanM, hasFoundation, hasRock });
    }
    q.lastFrameUploads += 1;
    q.totalUploads += 1;
  }

  if (q.lastFrameUploads > 0) {
    obs.count('digging.uploads', q.lastFrameUploads);
  }
}

/** Drains bounded uploads, culls/sorts visible chunks front-to-back, and uploads instance buffer if dirty. */
export function prepareDiggingFrame(
  q: DiggingQueueState,
  gpu: DiggingGpuState,
  ctx: HifiFrameContext,
  debugSeamOverlay: boolean,
): void {
  const seq = ctx.frameSeq;
  if (q.preparedEncoder === ctx.encoder && q.preparedFrameSeq === seq) return;
  q.preparedEncoder = ctx.encoder;
  q.preparedFrameSeq = seq;
  q.lastUploadedBytes = 0;

  drainUploads(q, gpu, ctx);
  q.drawCount = 0;
  q.excludedOptionB = 0;
  const pool = gpu.pool;
  const device = gpu.device;
  const instanceBuffer = gpu.instanceBuffer;
  if (!pool || !device || !instanceBuffer || q.resident.size === 0) return;

  const C = ctx.ring.circumferenceM;
  const camU = ctx.view.u;
  if (!(C > 0) || !Number.isFinite(C) || !Number.isFinite(camU) || !Number.isFinite(ctx.view.h)) {
    return;
  }
  let cullActive = false;
  let fx = 0;
  let fy = 0;
  let fz = 0;
  let rx = 0;
  let ry = 0;
  let ux = 0;
  let uy = 0;
  let uz = 0;
  let f = 1;
  let fa = 1;
  let invNormX = 1;
  let invNormY = 1;
  const yaw = ctx.view.yaw;
  const pitch = ctx.view.pitch;
  const rawFov = ctx.view.fovRad;
  const fbW = ctx.width;
  const fbH = ctx.height;
  if (
    Number.isFinite(yaw) &&
    Number.isFinite(pitch) &&
    Number.isFinite(rawFov) &&
    Number.isFinite(fbW) &&
    Number.isFinite(fbH) &&
    fbW > 0 &&
    fbH > 0
  ) {
    cullActive = true;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    fx = cp * cy;
    fy = cp * sy;
    fz = sp;
    rx = -sy;
    ry = cy;
    ux = -sp * cy;
    uy = -sp * sy;
    uz = cp;
    const safeFov =
      rawFov > 0 && rawFov < Math.PI ? Math.min(Math.PI - 0.01, Math.max(0.01, rawFov)) : 1.2;
    f = 1 / Math.tan(safeFov * 0.5);
    fa = f / (fbW / fbH);
    invNormX = Math.hypot(fa, 1) * 1.02;
    invNormY = Math.hypot(f, 1) * 1.02;
  }

  const safeR =
    Number.isFinite(ctx.ring.radiusM) && ctx.ring.radiusM > 1000 ? ctx.ring.radiusM : 1000;
  const hasOptionBWindows = diggingOneillBandPairCount(ctx.ring) > 0;
  let instanceIndex = 0;
  let anyFoundation = false;
  let anyRock = false;
  let minDrawDist = Number.POSITIVE_INFINITY;
  let maxDrawS = 0;

  for (const meta of q.resident.values()) {
    if (instanceIndex >= q.maxChunks) break;
    const slot = pool.get(meta.key);
    if (!slot || slot.indexCount === 0) continue;
    q.originScratch.ts0 = meta.ts0;
    q.originScratch.s = meta.s;
    q.originScratch.u = meta.u;
    q.originScratch.h = meta.h;
    if (hasOptionBWindows) {
      const bOpt = slot.bounds;
      const centerOffsetS =
        Number.isFinite(bOpt.minS) && Number.isFinite(bOpt.maxS)
          ? 0.5 * (bOpt.minS + bOpt.maxS)
          : 0;
      q.originScratch.s = meta.s + centerOffsetS;
      const inWindow = isDiggingPosInOneillWindow(ctx.ring, q.originScratch);
      q.originScratch.s = meta.s;
      if (inWindow) {
        q.excludedOptionB += 1;
        continue;
      }
    }
    const ds = safeDiggingDeltaS(ctx.view, q.originScratch, C);
    const du = meta.u - camU;
    const dh = meta.h - ctx.view.h;
    const distSq = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(distSq)) continue;

    let minDistM = 0;
    let maxS = Math.abs(ds) + 32;
    const b = slot.bounds;
    if (
      Number.isFinite(b.minS) &&
      Number.isFinite(b.maxS) &&
      Number.isFinite(b.minU) &&
      Number.isFinite(b.maxU) &&
      Number.isFinite(b.minH) &&
      Number.isFinite(b.maxH)
    ) {
      const hs = 0.5 * (b.maxS - b.minS);
      const hu = 0.5 * (b.maxU - b.minU);
      const hh = 0.5 * (b.maxH - b.minH);
      if (hs >= 0 && hu >= 0 && hh >= 0) {
        const cs = ds + 0.5 * (b.minS + b.maxS);
        const cu = du + 0.5 * (b.minU + b.maxU);
        const ch = dh + 0.5 * (b.minH + b.maxH);
        const midH = meta.h + 0.5 * (b.minH + b.maxH);
        const curvPad =
          Math.min(32, (cs * cs) / (2 * safeR)) +
          Math.min(32, (Math.abs(midH) * Math.abs(cs)) / safeR);
        const r = Math.hypot(hs, hu, hh) + curvPad + 2.0;
        if (cullActive) {
          const z = cs * fx + cu * fy + ch * fz;
          if (z + r < NEAR_M) continue;
          const x = cs * rx + cu * ry;
          if (Math.abs(x) * fa - z > r * invNormX) continue;
          const y = cs * ux + cu * uy + ch * uz;
          if (Math.abs(y) * f - z > r * invNormY) continue;
        }
        const boundMaxS = Math.abs(cs) + hs;
        const distSag = Math.min(safeR * 0.5, (boundMaxS * boundMaxS) / (2 * safeR));
        const exactMinR = Math.hypot(hs, hu, hh) + distSag + 1.0;
        const centerDist = Math.hypot(cs, cu, ch);
        minDistM = centerDist > exactMinR ? centerDist - exactMinR : 0;
        maxS = boundMaxS;
      }
    } else if (cullActive) {
      minDistM = 0;
    }
    if (meta.hasFoundation) anyFoundation = true;
    if (meta.hasRock) anyRock = true;
    if (minDistM < minDrawDist) minDrawDist = minDistM;
    if (maxS > maxDrawS) maxDrawS = maxS;

    const o = instanceIndex * INSTANCE_FLOATS;
    q.instanceData[o] = ds;
    q.instanceData[o + 1] = du;
    q.instanceData[o + 2] = meta.h;
    q.instanceData[o + 3] = debugSeamOverlay ? 1 : 0;
    q.instanceData[o + 4] = meta.modS;
    q.instanceData[o + 5] = meta.modU;
    q.instanceData[o + 6] = meta.modH;
    q.instanceData[o + 7] = 0;

    let draw = q.draws[instanceIndex];
    if (!draw) {
      draw = { slot, meta, instanceIndex, distSq };
      q.draws[instanceIndex] = draw;
    } else {
      draw.slot = slot;
      draw.meta = meta;
      draw.instanceIndex = instanceIndex;
      draw.distSq = distSq;
    }
    instanceIndex += 1;
  }

  for (let i = 1; i < instanceIndex; i++) {
    const cur = q.draws[i];
    if (!cur) continue;
    let j = i - 1;
    while (j >= 0) {
      const prev = q.draws[j];
      if (!prev || prev.distSq <= cur.distSq) break;
      q.draws[j + 1] = prev;
      j -= 1;
    }
    q.draws[j + 1] = cur;
  }

  q.drawCount = instanceIndex;
  if (instanceIndex > 0) {
    const hasFoundation = anyFoundation;
    const hasRock = anyRock || !anyFoundation;
    const detailTier = minDrawDist >= 68 ? 0 : minDrawDist >= 44 ? 1 : 2;
    const largeRing = safeR >= 50_000 && maxDrawS < safeR * 0.009;
    gpu.activeSpecKey = encodeLitSpecKey(hasFoundation, hasRock, detailTier, largeRing);
    gpu.activePrepassKey = encodePrepassSpecKey(hasFoundation, hasRock, largeRing);
    const wordCount = instanceIndex * INSTANCE_FLOATS;
    let instanceDirty = q.uploadedInstanceWordCount !== wordCount;
    if (!instanceDirty) {
      for (let i = 0; i < wordCount; i++) {
        if (q.instanceWords[i] !== q.uploadedInstanceWords[i]) {
          instanceDirty = true;
          break;
        }
      }
    }
    if (instanceDirty) {
      device.queue.writeBuffer(instanceBuffer, 0, q.instanceData, 0, wordCount);
      q.uploadedInstanceWords.set(q.instanceWords.subarray(0, wordCount));
      q.uploadedInstanceWordCount = wordCount;
      q.lastUploadedBytes = wordCount * 4;
    }
  }
}
