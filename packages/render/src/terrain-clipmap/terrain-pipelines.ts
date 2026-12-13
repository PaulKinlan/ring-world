// Bind-group layout creation and specialized render pipeline resolution for TerrainClipmapAdapter (#5376, #4722).
import { SURFACE_UNIFORMS_BYTES } from '../terrain/materials/index.ts';

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;

export interface TerrainClipmapInitDeps {
  readonly device: GPUDevice;
  readonly quality: 'low' | 'high';
  readonly useShaderF16: boolean;
  readonly terrainBindGroupLayout: GPUBindGroupLayout;
  readonly shadowLayout: GPUBindGroupLayout;
  readonly ambientLayout: GPUBindGroupLayout;
  readonly surfaceUniformBuffer: GPUBuffer;
  readonly vertexState: GPUVertexState;
  readonly colorTargets: GPUColorTargetState[];
  readonly primitiveState: GPUPrimitiveState;
  readonly depthGreater: GPUDepthStencilState;
  readonly depthEqual: GPUDepthStencilState;
  readonly pendingSpecPromises: Set<Promise<void>>;
  readonly isAlive: () => boolean;
}

export interface TerrainClipmapResolveBucketsArgs {
  readonly useEqual: boolean;
  readonly surfacesEnabled: boolean;
  readonly detailEnabled: boolean;
  readonly hasAo: boolean;
  readonly hasSuppress: boolean;
  readonly hasStrata: boolean;
  readonly hasCanopy: boolean;
  readonly hasCutout: boolean;
  readonly hasDigCutout: boolean;
  readonly fineCounts: Uint16Array;
  readonly coarseCounts: Uint16Array;
  readonly bucketMetaFlags: Uint8Array;
  readonly colorBucketPipes: (GPURenderPipeline | null)[];
  readonly waterFlag: number;
  readonly snowFlag: number;
  readonly wetFlag: number;
  readonly canopyFlag: number;
  readonly rimFlag: number;
}

export function createClipmapBakeBgl(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'terrain-clipmap.bake-bgl',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      {
        binding: 2,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
      },
      {
        binding: 3,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 4,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      { binding: 5, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
      {
        binding: 6,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d-array' },
      },
      {
        binding: 7,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d-array' },
      },
    ],
  });
}

export function createClipmapSampleBgl(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'terrain-clipmap.sample-bgl',
    entries: [
      { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
      {
        binding: 1,
        visibility: GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 2,
        visibility: GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      { binding: 3, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      {
        binding: 4,
        visibility: GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform', minBindingSize: SURFACE_UNIFORMS_BYTES },
      },
    ],
  });
}

export function createClipmapSurfacesRoBgl(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'terrain-clipmap.surfaces-ro-bgl',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
        buffer: { type: 'uniform', minBindingSize: SURFACE_UNIFORMS_BYTES },
      },
      {
        binding: 1,
        visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 2,
        visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 3,
        visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
        sampler: { type: 'filtering' },
      },
    ],
  });
}

export function buildClipmapNearSpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_AO: (key & 1) !== 0 ? 1 : 0,
    TER_HAS_SUPPRESS: (key & 2) !== 0 ? 1 : 0,
    TER_HAS_WET: (key & 4) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 8) !== 0 ? 1 : 0,
    TER_HAS_WATER: (key & 16) !== 0 ? 1 : 0,
    TER_HAS_DIG_CUTOUT: (key & 32) !== 0 ? 1 : 0,
    TER_HAS_RIM_FACE: (key & 64) !== 0 ? 1 : 0,
    TER_HAS_NEAR_SHADOW: (key & 128) !== 0 ? 1 : 0,
    TER_SURFACES_ACTIVE: (key & 256) !== 0 ? 1 : 0,
    TER_HAS_DETAIL: (key & 512) !== 0 ? 1 : 0,
    TER_HAS_FAR_OCEAN_REFL: (key & 256) === 0 ? 1 : 0,
    TER_HAS_MAT_FOOTPRINT: 0,
  };
}

export function buildClipmapNearVertSpecConstants(key: number): Record<string, number> {
  const hasWater = (key & 16) !== 0;
  return {
    TER_HAS_WATER: hasWater ? 1 : 0,
    TER_HAS_SUPPRESS: hasWater && (key & 2) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 8) !== 0 ? 1 : 0,
  };
}

export function buildClipmapFarSpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_DETAIL: 0,
    TER_HAS_SUPPRESS: (key & 1) !== 0 ? 1 : 0,
    TER_HAS_STRATA: (key & 2) !== 0 ? 1 : 0,
    TER_HAS_CANOPY: (key & 4) !== 0 ? 1 : 0,
    TER_HAS_SNOW: (key & 8) !== 0 ? 1 : 0,
    TER_HAS_GEOLOGY: (key & 16) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 32) !== 0 ? 1 : 0,
    TER_HAS_WATER: (key & 128) !== 0 ? 1 : 0,
    TER_HAS_DIG_CUTOUT: (key & 256) !== 0 ? 1 : 0,
    TER_HAS_WET: (key & 512) !== 0 ? 1 : 0,
    TER_HAS_RIM_FACE: (key & 1024) !== 0 ? 1 : 0,
    TER_HAS_FAR_OCEAN_REFL: 1,
    TER_HAS_MAT_FOOTPRINT: 0,
    TER_SURFACES_ACTIVE: 1,
  };
}

export function buildClipmapFarVertSpecConstants(key: number): Record<string, number> {
  const hasWater = (key & 128) !== 0;
  return {
    TER_HAS_WATER: hasWater ? 1 : 0,
    TER_HAS_SUPPRESS: hasWater && (key & 1) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 32) !== 0 ? 1 : 0,
  };
}

export class TerrainClipmapPipelineCache {
  readonly #specNear = new Map<number, GPURenderPipeline>();
  readonly #specNearPending = new Set<number>();
  readonly #specFar = new Map<number, GPURenderPipeline>();
  readonly #specFarPending = new Set<number>();

  #deps: TerrainClipmapInitDeps | null = null;
  #shaderMod: GPUShaderModule | null = null;
  #renderLayout: GPUPipelineLayout | null = null;
  #pipeNear: GPURenderPipeline | null = null;
  #pipeNearEqual: GPURenderPipeline | null = null;
  #pipeFar: GPURenderPipeline | null = null;
  #pipeFarEqual: GPURenderPipeline | null = null;
  #destroyed = false;

  get ready(): boolean {
    return !this.#destroyed && this.#pipeNear !== null && this.#pipeFar !== null;
  }

  attach(
    deps: TerrainClipmapInitDeps,
    shaderMod: GPUShaderModule,
    renderLayout: GPUPipelineLayout,
    pipes: readonly [
      GPURenderPipeline,
      GPURenderPipeline,
      GPURenderPipeline,
      GPURenderPipeline,
    ],
  ): void {
    this.#destroyed = false;
    this.#deps = deps;
    this.#shaderMod = shaderMod;
    this.#renderLayout = renderLayout;
    this.#pipeNear = pipes[0];
    this.#pipeNearEqual = pipes[1];
    this.#pipeFar = pipes[2];
    this.#pipeFarEqual = pipes[3];
  }

  clear(): void {
    this.#destroyed = true;
    this.#deps = null;
    this.#shaderMod = null;
    this.#renderLayout = null;
    this.#pipeNear = null;
    this.#pipeNearEqual = null;
    this.#pipeFar = null;
    this.#pipeFarEqual = null;
    this.#specNear.clear();
    this.#specNearPending.clear();
    this.#specFar.clear();
    this.#specFarPending.clear();
  }

  resolveBuckets(args: TerrainClipmapResolveBucketsArgs): {
    activePipeline: GPURenderPipeline;
    useBucketPipes: boolean;
  } {
    const useEqual = args.useEqual;
    const nearFallback = (useEqual ? this.#pipeNearEqual : this.#pipeNear) as GPURenderPipeline;
    const farFallback = (useEqual ? this.#pipeFarEqual : this.#pipeFar) as GPURenderPipeline;
    const equalNearBit = useEqual ? 1024 : 0;
    const equalFarBit = useEqual ? 64 : 0;
    const surfActiveBit = args.surfacesEnabled ? 256 : 0;
    const detailBit = !args.surfacesEnabled && args.detailEnabled ? 512 : 0;
    const cutoutBit = args.hasCutout ? 8 : 0;
    const digBit = args.hasDigCutout ? 32 : 0;

    if (!args.surfacesEnabled) {
      let allFlags = 0;
      for (let b = 0; b < args.bucketMetaFlags.length; b++) {
        allFlags |= args.bucketMetaFlags[b] ?? 0;
      }
      const mWater = (allFlags & args.waterFlag) !== 0;
      const key =
        (args.hasAo ? 1 : 0) |
        (args.hasSuppress && mWater ? 2 : 0) |
        cutoutBit |
        (mWater ? 16 : 0) |
        digBit |
        ((allFlags & args.rimFlag) !== 0 ? 64 : 0) |
        128 |
        detailBit |
        equalNearBit;
      const activePipeline = this.#resolveSpec(
        this.#specNear,
        this.#specNearPending,
        key,
        nearFallback,
        useEqual ? 'terrain.clipmap.m1.equal' : 'terrain.clipmap.m1',
        'fsClipmap',
        useEqual,
        buildClipmapNearSpecConstants,
        buildClipmapNearVertSpecConstants,
      );
      return { activePipeline, useBucketPipes: false };
    }

    const bucketPipes = args.colorBucketPipes;
    const fineCounts = args.fineCounts;
    const coarseCounts = args.coarseCounts;
    const flagsArr = args.bucketMetaFlags;
    const strataBit = args.hasStrata ? 2 : 0;
    const canopyBit = args.hasCanopy ? 4 : 0;
    const farCutoutBit = args.hasCutout ? 32 : 0;
    const farDigBit = args.hasDigCutout ? 256 : 0;

    let firstActive: GPURenderPipeline | null = null;
    for (let b = 0; b < bucketPipes.length; b++) {
      const isActive = (fineCounts[b] ?? 0) + (coarseCounts[b] ?? 0) > 0;
      const isFarBucket = b >= 6;
      if (!isActive) {
        bucketPipes[b] = isFarBucket ? farFallback : nearFallback;
        continue;
      }
      const f = flagsArr[b] ?? 0;
      const hasWater = (f & args.waterFlag) !== 0;
      const hasSup = args.hasSuppress && hasWater;
      const hasWet = (f & args.wetFlag) !== 0;
      const hasRim = (f & args.rimFlag) !== 0;
      if (!isFarBucket) {
        const key =
          (b < 4 && args.hasAo ? 1 : 0) |
          (hasSup ? 2 : 0) |
          (hasWet ? 4 : 0) |
          cutoutBit |
          (hasWater ? 16 : 0) |
          digBit |
          (hasRim ? 64 : 0) |
          (b < 2 ? 128 : 0) |
          surfActiveBit |
          equalNearBit;
        const pipe = this.#resolveSpec(
          this.#specNear,
          this.#specNearPending,
          key,
          nearFallback,
          useEqual ? 'terrain.clipmap.equal' : 'terrain.clipmap',
          'fsClipmap',
          useEqual,
          buildClipmapNearSpecConstants,
          buildClipmapNearVertSpecConstants,
        );
        bucketPipes[b] = pipe;
        if (!firstActive) firstActive = pipe;
      } else {
        const key =
          (hasSup ? 1 : 0) |
          strataBit |
          ((f & args.canopyFlag) !== 0 ? canopyBit : 0) |
          ((f & args.snowFlag) !== 0 ? 8 : 0) |
          ((b & 1) !== 0 ? 16 : 0) |
          farCutoutBit |
          equalFarBit |
          (hasWater ? 128 : 0) |
          farDigBit |
          (hasWet ? 512 : 0) |
          (hasRim ? 1024 : 0);
        const pipe = this.#resolveSpec(
          this.#specFar,
          this.#specFarPending,
          key,
          farFallback,
          useEqual ? 'terrain.clipmap.far.equal' : 'terrain.clipmap.far',
          'fsClipmapFar',
          useEqual,
          buildClipmapFarSpecConstants,
          buildClipmapFarVertSpecConstants,
        );
        bucketPipes[b] = pipe;
        if (!firstActive) firstActive = pipe;
      }
    }
    return { activePipeline: firstActive ?? nearFallback, useBucketPipes: true };
  }

  #resolveSpec(
    cache: Map<number, GPURenderPipeline>,
    pending: Set<number>,
    key: number,
    fallback: GPURenderPipeline,
    label: string,
    entryPoint: string,
    useEqual: boolean,
    buildConstants: (k: number) => Record<string, number>,
    buildVertConstants: (k: number) => Record<string, number>,
  ): GPURenderPipeline {
    const hit = cache.get(key);
    if (hit) return hit;
    const deps = this.#deps;
    if (
      !pending.has(key) &&
      deps &&
      this.#shaderMod &&
      this.#renderLayout &&
      typeof deps.device.createRenderPipelineAsync === 'function'
    ) {
      pending.add(key);
      const p: Promise<void> = deps.device
        .createRenderPipelineAsync({
          label,
          layout: this.#renderLayout,
          vertex: { ...deps.vertexState, constants: buildVertConstants(key) },
          fragment: {
            module: this.#shaderMod,
            entryPoint,
            targets: deps.colorTargets,
            constants: buildConstants(key),
          },
          primitive: deps.primitiveState,
          depthStencil: useEqual ? deps.depthEqual : deps.depthGreater,
        })
        .then(
          (compiled) => {
            deps.pendingSpecPromises.delete(p);
            if (!this.#destroyed && deps.isAlive()) cache.set(key, compiled);
          },
          () => {
            deps.pendingSpecPromises.delete(p);
          },
        );
      deps.pendingSpecPromises.add(p);
    }
    return fallback;
  }
}
