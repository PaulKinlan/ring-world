// Compute baker controller for TerrainMaterialClipmap (#5376, #5374, Prototype #1 T6).
// Encodes batched 64x64 toroidal dirty-block dispatches (<= 16 blocks/dispatch) with 0 runtime allocations.
import bakerWgsl from './baker.wgsl?raw';
import {
  CLIPMAP_BLOCK_TEXELS,
  type ClipmapDirtyBlock,
  MAX_CLIPMAP_BATCH_BLOCKS,
} from './layout.ts';

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;

/** `worldMeta (4)` + `16 * ClipmapBakeBlock (8)` = 132 floats = 528 bytes. */
export const CLIPMAP_BAKE_PARAMS_FLOATS = 4 + MAX_CLIPMAP_BATCH_BLOCKS * 8;
export const CLIPMAP_BAKE_PARAMS_BYTES = CLIPMAP_BAKE_PARAMS_FLOATS * 4;
export const TERRAIN_CLIPMAP_BAKER_WGSL = bakerWgsl;

export interface ClipmapBakeWorldConfig {
  readonly waterLevelM: number;
  readonly circumferenceM: number;
  readonly seed: number;
}

/** CPU reference matching `cmEvalTerrain` & material classification in `baker.wgsl`. */
export function evalClipmapTerrainCpu(
  sIn: number,
  u: number,
  seed = 0,
  circumferenceM = 0,
  waterLevelM = 0,
): {
  heightM: number;
  albedoLinear: [number, number, number];
  roughness: number;
  normal: [number, number, number];
} {
  let s = sIn;
  if (circumferenceM > 1) {
    s = sIn - circumferenceM * Math.floor(sIn / circumferenceM);
  }
  const p = seed * 0.37;
  const k0s = 0.031;
  const k0u = 0.027;
  const k1s = 0.11;
  const k1u = 0.095;
  const k2s = 0.38;
  const k2u = 0.34;
  const a0 = s * k0s + u * k0u + p;
  const b0 = s * 0.019 - u * 0.024 + p * 0.7;
  const a1 = s * k1s - u * k1u + p * 1.3;
  const a2 = s * k2s + u * k2u + p * 2.1;

  const h = 24 + 18 * Math.sin(a0) * Math.cos(b0) + 5.5 * Math.sin(a1) + 1.2 * Math.cos(a2);
  const dhds =
    18 * (k0s * Math.cos(a0) * Math.cos(b0) - 0.019 * Math.sin(a0) * Math.sin(b0)) +
    5.5 * k1s * Math.cos(a1) -
    1.2 * k2s * Math.sin(a2);
  const dhdu =
    18 * (-k0u * Math.sin(a0) * Math.cos(b0) + 0.024 * Math.sin(a0) * Math.sin(b0)) -
    5.5 * k1u * Math.cos(a1) -
    1.2 * k2u * Math.sin(a2);
  const moist = Math.max(
    0,
    Math.min(1, 0.5 + 0.35 * Math.sin(s * 0.043 + p) + 0.15 * Math.cos(u * 0.051)),
  );
  const slope = Math.hypot(dhds, dhdu);

  const smoothstep = (e0: number, e1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
  const mix3 = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    t: number,
  ): [number, number, number] => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

  let albedo: [number, number, number];
  let roughness: number;
  if (h <= waterLevelM + 0.02) {
    albedo = [0.02, 0.08, 0.1];
    roughness = 0.05;
  } else {
    const shoreT = smoothstep(waterLevelM + 0.02, waterLevelM + 2.4, h);
    const grassCol: [number, number, number] = [
      mix(0.14, 0.08, moist),
      mix(0.23, 0.22, moist),
      mix(0.07, 0.09, moist),
    ];
    albedo = mix3([0.54, 0.45, 0.3], grassCol, shoreT);
    roughness = mix(0.9, 0.86, shoreT);
    const rockBlend = smoothstep(0.45, 1.05, slope);
    albedo = mix3(albedo, [0.22, 0.2, 0.19], rockBlend);
    roughness = mix(roughness, 0.78, rockBlend);
    const snowBlend = smoothstep(32, 44, h) * (1 - smoothstep(0.95, 1.55, slope));
    albedo = mix3(albedo, [0.84, 0.87, 0.91], snowBlend);
    roughness = mix(roughness, 0.65, snowBlend);
  }
  const nLen = Math.hypot(-dhds, -dhdu, 1);
  return {
    heightM: h,
    albedoLinear: albedo,
    roughness,
    normal: [-dhds / nLen, -dhdu / nLen, 1 / nLen],
  };
}

/** Packs dirty block descriptors and world tuning metadata into `CLIPMAP_BAKE_PARAMS_BYTES`. */
export function packClipmapBakeParams(
  outF32: Float32Array,
  outU32: Uint32Array,
  blocks: readonly ClipmapDirtyBlock[],
  world: ClipmapBakeWorldConfig,
): number {
  const count = Math.min(MAX_CLIPMAP_BATCH_BLOCKS, blocks.length);
  outF32[0] = world.waterLevelM;
  outF32[1] = world.circumferenceM;
  outF32[2] = count;
  outF32[3] = world.seed;
  for (let i = 0; i < count; i++) {
    const b = blocks[i];
    if (!b) continue;
    const base = 4 + i * 8;
    outF32[base] = b.worldOriginS;
    outF32[base + 1] = b.worldOriginU;
    outF32[base + 2] = b.texelM;
    outF32[base + 3] = b.level;
    outU32[base + 4] = b.dstX >>> 0;
    outU32[base + 5] = b.dstY >>> 0;
    outU32[base + 6] = b.level >>> 0;
    outU32[base + 7] = 0;
  }
  return count;
}

export class ClipmapBaker {
  readonly #buf = new ArrayBuffer(CLIPMAP_BAKE_PARAMS_BYTES);
  readonly #f32 = new Float32Array(this.#buf);
  readonly #u32 = new Uint32Array(this.#buf);
  readonly #passDesc: GPUComputePassDescriptor = { label: 'terrain-clipmap.bake' };

  #device: GPUDevice | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipeline: GPUComputePipeline | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundAlbedoView: GPUTextureView | null = null;
  #boundNormalView: GPUTextureView | null = null;
  #initGen = 0;

  async init(device: GPUDevice): Promise<void> {
    const gen = ++this.#initGen;
    this.#device = device;
    this.#paramsBuffer = device.createBuffer({
      label: 'terrain-clipmap.bake-params',
      size: CLIPMAP_BAKE_PARAMS_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    this.#layout = device.createBindGroupLayout({
      label: 'terrain-clipmap.bake-bgl',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d-array' },
        },
        {
          binding: 2,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d-array' },
        },
      ],
    });
    const mod = device.createShaderModule({ label: 'terrain-clipmap.baker', code: bakerWgsl });
    const pipe = await device.createComputePipelineAsync({
      label: 'terrain-clipmap.bake-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      compute: { module: mod, entryPoint: 'cs' },
    });
    if (gen !== this.#initGen) return;
    this.#pipeline = pipe;
  }

  get ready(): boolean {
    return this.#pipeline !== null && this.#paramsBuffer !== null && this.#layout !== null;
  }

  /** Dispatches compute workgroups (`8x8xblockCount`) for dirty 64x64 toroidal blocks. */
  dispatch(
    encoder: GPUCommandEncoder,
    albedoView: GPUTextureView,
    normalView: GPUTextureView,
    blocks: readonly ClipmapDirtyBlock[],
    world: ClipmapBakeWorldConfig,
  ): number {
    if (!this.#device || !this.#pipeline || !this.#paramsBuffer || !this.#layout) return 0;
    const count = packClipmapBakeParams(this.#f32, this.#u32, blocks, world);
    if (count <= 0) return 0;

    if (
      !this.#bindGroup ||
      this.#boundAlbedoView !== albedoView ||
      this.#boundNormalView !== normalView
    ) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'terrain-clipmap.bake-bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuffer } },
          { binding: 1, resource: albedoView },
          { binding: 2, resource: normalView },
        ],
      });
      this.#boundAlbedoView = albedoView;
      this.#boundNormalView = normalView;
    }

    this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#buf, 0, (4 + count * 8) * 4);
    const wgPerBlockSide = CLIPMAP_BLOCK_TEXELS / 8;
    const pass = encoder.beginComputePass(this.#passDesc);
    try {
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.dispatchWorkgroups(wgPerBlockSide, wgPerBlockSide, count);
    } finally {
      pass.end();
    }
    return count;
  }

  destroy(): void {
    this.#initGen++;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundAlbedoView = null;
    this.#boundNormalView = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
  }
}
