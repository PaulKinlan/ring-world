// Pipeline specialization constant builders & cache key helpers for WaterPass.

export interface WaterLitSpecOpts {
  readonly isHero: boolean;
  readonly hasEmissive: boolean;
  readonly hasSceneCopy: boolean;
  readonly hasRefl: boolean;
  readonly canFly: boolean;
  readonly hasMicro: boolean;
  readonly hasOneill: boolean;
  readonly hasFarFade: boolean;
  readonly hwDepth: boolean;
  readonly hasIce: boolean;
  readonly hasNearDetail: boolean;
  readonly isMidOrFar: boolean;
}

export interface WaterPrepassSpecOpts {
  readonly canFly: boolean;
  readonly hasMicro: boolean;
  readonly hasOneill: boolean;
  readonly hasFarFade: boolean;
  readonly noDiscard: boolean;
  readonly hasIce: boolean;
}

export function waterLitPipelineKey(o: WaterLitSpecOpts): number {
  return (
    (o.isHero ? 1024 : 0) |
    (o.hasEmissive ? 512 : 0) |
    (o.hasSceneCopy ? 256 : 0) |
    (o.hasRefl ? 128 : 0) |
    (o.canFly ? 64 : 0) |
    (o.hasMicro ? 32 : 0) |
    (o.hasOneill ? 16 : 0) |
    (o.hasFarFade ? 8 : 0) |
    (o.hasIce ? 4 : 0) |
    (o.hasNearDetail ? 2 : 0) |
    (o.isMidOrFar ? 1 : 0)
  );
}

export function buildWaterVertSpecConstants(
  isHero: boolean,
  hasIce: boolean,
): Record<string, number> {
  return {
    W_IS_HERO: isHero ? 1 : 0,
    W_HAS_ICE: hasIce ? 1 : 0,
  };
}

export function buildWaterLitSpecConstants(o: WaterLitSpecOpts): Record<string, number> {
  return {
    W_IS_HERO: o.isHero ? 1 : 0,
    W_HAS_EMISSIVE: o.hasEmissive ? 1 : 0,
    W_HAS_SCENE_COPY: o.hasSceneCopy ? 1 : 0,
    W_HAS_REFL: o.hasRefl ? 1 : 0,
    W_CAN_FLY: o.canFly ? 1 : 0,
    W_HAS_MICRO: o.hasMicro ? 1 : 0,
    W_HAS_ONEILL_LIT: o.hasOneill ? 1 : 0,
    W_HAS_FAR_LIT: o.hasFarFade ? 1 : 0,
    W_HW_DEPTH: o.hwDepth ? 1 : 0,
    W_HAS_ICE: o.hasIce ? 1 : 0,
    W_HAS_NEAR_DETAIL: o.hasNearDetail ? 1 : 0,
    W_IS_MID_OR_FAR: o.isMidOrFar ? 1 : 0,
  };
}

export function waterPrepassPipelineKey(o: WaterPrepassSpecOpts): number {
  return (
    (o.canFly ? 32 : 0) |
    (o.hasMicro ? 16 : 0) |
    (o.hasOneill ? 8 : 0) |
    (o.hasFarFade ? 4 : 0) |
    (o.noDiscard ? 2 : 0) |
    (o.hasIce ? 1 : 0)
  );
}

export function buildWaterPrepassSpecConstants(o: WaterPrepassSpecOpts): Record<string, number> {
  return {
    W_CAN_FLY: o.canFly ? 1 : 0,
    W_HAS_MICRO: o.hasMicro ? 1 : 0,
    W_HAS_ONEILL_PREPASS: o.hasOneill ? 1 : 0,
    W_HAS_FAR_PREPASS: o.hasFarFade ? 1 : 0,
    W_PREPASS_DISCARD: o.noDiscard ? 0 : 1,
    W_HAS_ICE: o.hasIce ? 1 : 0,
  };
}

interface WaterLitDrawState {
  readonly bindGroup: GPUBindGroup;
  readonly depthBindGroup: GPUBindGroup | null;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly coarseIndexBuffer: GPUBuffer | null;
  readonly indexCount: number;
  readonly coarseIndexCount: number;
  readonly nearCount: number;
  readonly midCount: number;
  readonly midLitCount: number;
  readonly coarseCount: number;
  readonly coarsePreCount: number;
  readonly nearPipe: GPURenderPipeline | null;
  readonly midPipe: GPURenderPipeline | null;
  readonly farPipe: GPURenderPipeline | null;
  readonly coarsePrePipe: GPURenderPipeline | null;
}

export function drawWaterLitSlices(pass: GPURenderPassEncoder, s: WaterLitDrawState): void {
  pass.setBindGroup(0, s.bindGroup);
  if (s.depthBindGroup) pass.setBindGroup(1, s.depthBindGroup);
  pass.setVertexBuffer(0, s.vertexBuffer);
  let activePipe: GPURenderPipeline | null = null;
  const setPipe = (pipe: GPURenderPipeline | null) => {
    if (pipe && pipe !== activePipe) {
      pass.setPipeline(pipe);
      activePipe = pipe;
    }
  };
  const fineCount = s.nearCount + s.midCount + s.midLitCount;
  if (fineCount > 0) {
    pass.setIndexBuffer(s.indexBuffer, 'uint16');
    if (s.nearCount > 0 && s.nearPipe) {
      setPipe(s.nearPipe);
      pass.drawIndexed(s.indexCount, s.nearCount, 0, 0, 0);
    }
    if (s.midCount > 0 && s.midPipe) {
      setPipe(s.midPipe);
      pass.drawIndexed(s.indexCount, s.midCount, 0, 0, s.nearCount);
    }
    if (s.midLitCount > 0 && s.farPipe) {
      setPipe(s.farPipe);
      pass.drawIndexed(s.indexCount, s.midLitCount, 0, 0, s.nearCount + s.midCount);
    }
  }
  const coarseLitCount = s.coarseCount - s.coarsePreCount;
  if (s.coarseCount > 0 && s.coarseIndexBuffer) {
    pass.setIndexBuffer(s.coarseIndexBuffer, 'uint16');
    if (s.coarsePreCount > 0 && s.coarsePrePipe) {
      setPipe(s.coarsePrePipe);
      pass.drawIndexed(s.coarseIndexCount, s.coarsePreCount, 0, 0, fineCount);
    }
    if (coarseLitCount > 0 && s.farPipe) {
      setPipe(s.farPipe);
      pass.drawIndexed(s.coarseIndexCount, coarseLitCount, 0, 0, fineCount + s.coarsePreCount);
    }
  }
}
