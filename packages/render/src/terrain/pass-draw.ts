// Indexed fine/coarse/farCoarse GPU draw submission for TerrainPass prepass and color passes.
import { AMBIENT_BIND_GROUP } from '../ambient/resources.ts';
import {
  BUCKET_COUNT,
  BUCKET_CUTOUT_OFFSET,
  type TerrainBucketState,
  type TerrainGpuState,
  TOTAL_BUCKET_COUNT,
} from './pass-shared.ts';

/** Encodes prepass or color instanced tile draws across fine, coarse, and far-coarse grid tiers. */
export function drawTerrainGeometry(
  pass: GPURenderPassEncoder,
  gpu: TerrainGpuState,
  buckets: TerrainBucketState,
  pipeline: GPURenderPipeline,
  vertexBuffer: GPUBuffer,
  indexBuffer: GPUBuffer,
  isPrepass = false,
  prepassFarPipeline: GPURenderPipeline | null = null,
  colorBucketPipes: (GPURenderPipeline | null)[] | null = null,
  clipSampleBindGroup: GPUBindGroup | null = null,
): void {
  const shadows = gpu.shadows;
  const ambient = gpu.ambient;
  const surfaces = gpu.surfaces;
  if (!shadows || !ambient || !surfaces) return;
  shadows.flush();
  pass.setBindGroup(0, gpu.bindGroup);
  pass.setBindGroup(1, shadows.bindGroup);
  // Prepass runs before AmbientPass and never samples ambientAt; bind the permanent fallback so
  // AmbientPass resizing/destroying history textures later in the same encoder never invalidates submit.
  pass.setBindGroup(AMBIENT_BIND_GROUP, isPrepass ? ambient.fallbackBindGroup : ambient.bindGroup);
  pass.setBindGroup(
    3,
    !isPrepass && clipSampleBindGroup ? clipSampleBindGroup : surfaces.bindGroup,
  );
  pass.setVertexBuffer(0, vertexBuffer);

  const fineCount = buckets.preparedFineCount;
  const coarseCount = buckets.preparedCoarseCount;
  const farCoarseCount = buckets.preparedFarCoarseCount;

  if (!isPrepass) {
    if (!colorBucketPipes) {
      pass.setPipeline(pipeline);
      if (fineCount > 0) {
        pass.setIndexBuffer(indexBuffer, 'uint16');
        pass.drawIndexed(gpu.indexCount, fineCount, 0, 0, 0);
      }
      if (coarseCount > 0 && gpu.coarseIndexBuffer) {
        pass.setIndexBuffer(gpu.coarseIndexBuffer, 'uint16');
        pass.drawIndexed(gpu.coarseIndexCount, coarseCount, 0, 0, fineCount);
      }
      if (farCoarseCount > 0 && gpu.farCoarseIndexBuffer) {
        pass.setIndexBuffer(gpu.farCoarseIndexBuffer, 'uint16');
        pass.drawIndexed(gpu.farCoarseIndexCount, farCoarseCount, 0, 0, fineCount + coarseCount);
      }
      return;
    }

    const bucketLimit = buckets.hasWindowCutoutTiles ? TOTAL_BUCKET_COUNT : BUCKET_COUNT;
    let boundColor: GPURenderPipeline | null = null;
    const drawCoalesced = (counts: Uint16Array, idxCount: number, baseInst: number): void => {
      let off = baseInst;
      let b = 0;
      while (b < bucketLimit) {
        const cnt = counts[b] ?? 0;
        if (cnt === 0) {
          b++;
          continue;
        }
        const pipe = (colorBucketPipes[b] as GPURenderPipeline | null) ?? pipeline;
        let runCnt = cnt;
        let next = b + 1;
        while (next < bucketLimit) {
          const nextCnt = counts[next] ?? 0;
          if (
            nextCnt > 0 &&
            ((colorBucketPipes[next] as GPURenderPipeline | null) ?? pipeline) !== pipe
          ) {
            break;
          }
          runCnt += nextCnt;
          next++;
        }
        if (boundColor !== pipe) {
          pass.setPipeline(pipe);
          boundColor = pipe;
        }
        pass.drawIndexed(idxCount, runCnt, 0, 0, off);
        off += runCnt;
        b = next;
      }
    };

    if (fineCount > 0) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      drawCoalesced(buckets.fineBucketCounts, gpu.indexCount, 0);
    }
    if (coarseCount > 0 && gpu.coarseIndexBuffer) {
      pass.setIndexBuffer(gpu.coarseIndexBuffer, 'uint16');
      drawCoalesced(buckets.coarseBucketCounts, gpu.coarseIndexCount, fineCount);
    }
    if (farCoarseCount > 0 && gpu.farCoarseIndexBuffer) {
      pass.setIndexBuffer(gpu.farCoarseIndexBuffer, 'uint16');
      drawCoalesced(
        buckets.farCoarseBucketCounts,
        gpu.farCoarseIndexCount,
        fineCount + coarseCount,
      );
    }
    return;
  }

  const farPipeline = prepassFarPipeline ?? gpu.prepassFarPipeline ?? pipeline;
  const hasCutoutTiles = buckets.hasWindowCutoutTiles;
  const cutoutNearPipe = gpu.prepassCutoutPipeline ?? pipeline;
  const cutoutFarPipe = gpu.prepassFarCutoutPipeline ?? farPipeline;
  const nearLimit = buckets.prepassNearBucketLimit;
  let boundPipeline: GPURenderPipeline | null = null;
  const bindPrepass = (next: GPURenderPipeline): void => {
    if (boundPipeline !== next) {
      pass.setPipeline(next);
      boundPipeline = next;
    }
  };
  const drawPrepassTier = (counts: Uint16Array, idxCount: number, baseInst: number): void => {
    let solidNear = 0;
    for (let b = 0; b < nearLimit; b++) solidNear += counts[b] ?? 0;
    let solidFar = 0;
    for (let b = nearLimit; b < BUCKET_COUNT; b++) solidFar += counts[b] ?? 0;
    let off = baseInst;
    if (solidNear > 0) {
      bindPrepass(pipeline);
      pass.drawIndexed(idxCount, solidNear, 0, 0, off);
      off += solidNear;
    }
    if (solidFar > 0) {
      bindPrepass(farPipeline);
      pass.drawIndexed(idxCount, solidFar, 0, 0, off);
      off += solidFar;
    }
    if (!hasCutoutTiles) return;
    let cutoutNear = 0;
    for (let b = BUCKET_CUTOUT_OFFSET; b < BUCKET_CUTOUT_OFFSET + nearLimit; b++) {
      cutoutNear += counts[b] ?? 0;
    }
    let cutoutFar = 0;
    for (let b = BUCKET_CUTOUT_OFFSET + nearLimit; b < TOTAL_BUCKET_COUNT; b++) {
      cutoutFar += counts[b] ?? 0;
    }
    if (cutoutNear > 0) {
      bindPrepass(cutoutNearPipe);
      pass.drawIndexed(idxCount, cutoutNear, 0, 0, off);
      off += cutoutNear;
    }
    if (cutoutFar > 0) {
      bindPrepass(cutoutFarPipe);
      pass.drawIndexed(idxCount, cutoutFar, 0, 0, off);
    }
  };

  if (fineCount > 0) {
    pass.setIndexBuffer(indexBuffer, 'uint16');
    drawPrepassTier(buckets.fineBucketCounts, gpu.indexCount, 0);
  }
  if (coarseCount > 0 && gpu.coarseIndexBuffer) {
    pass.setIndexBuffer(gpu.coarseIndexBuffer, 'uint16');
    drawPrepassTier(buckets.coarseBucketCounts, gpu.coarseIndexCount, fineCount);
  }
  if (farCoarseCount > 0 && gpu.farCoarseIndexBuffer) {
    pass.setIndexBuffer(gpu.farCoarseIndexBuffer, 'uint16');
    drawPrepassTier(
      buckets.farCoarseBucketCounts,
      gpu.farCoarseIndexCount,
      fineCount + coarseCount,
    );
  }
}
