// GPU-culled depth-only CSM shadow caster for `TreePass` (#1067).
// Registers with `registerShadowCaster` so forests cast directional shadows (including from trees
// behind the camera) into `CascadeShadowPart` across all active cascades with zero per-frame allocations.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PLANT_TILE_LEVEL,
  type RingKey,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { CASTER_REACH_M, type CascadeFrame } from '../shadows/cascades.ts';
import {
  SHADOW_CASTER_WGSL,
  SHADOW_DEPTH_STENCIL,
  SHADOW_FRONT_FACE,
  type ShadowCaster,
  shadowCasterLayout,
} from '../shadows/casters.ts';
import { MAX_CASCADES } from '../shadows/layout.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { MAX_TREE_VARIANTS, TREE_VERTEX_STRIDE_BYTES, type TreeMeshCache } from './meshes.ts';
import { MAX_INSTANCES_PER_TILE, PLANT_TILE_EDGE_M, type PlantTileSlot } from './residency.ts';
import shadowCullWgsl from './shadow-cull.wgsl?raw';
import shadowDrawWgsl from './shadow-draw.wgsl?raw';

const LEVEL0_PER_PLANT_TILE = 1 << PLANT_TILE_LEVEL;
const HALF_TILE_M = PLANT_TILE_EDGE_M * 0.5;
const PERIODIC_ANCHOR_M = 4096;
const WORKGROUP_SIZE = 64;
const MAX_SHADOW_TILES = 512;
const SHADOW_TILE_STRIDE_FLOATS = 8; // 2 x vec4 = 32 bytes
const SHADOW_TILE_STRIDE_BYTES = SHADOW_TILE_STRIDE_FLOATS * 4;
const MAX_SHADOW_CHUNKS = MAX_SHADOW_TILES * (MAX_INSTANCES_PER_TILE / WORKGROUP_SIZE);
const SHADOW_BUCKET_COUNT = MAX_CASCADES * MAX_TREE_VARIANTS; // 256
const SHADOW_COUNTERS_U32S = SHADOW_BUCKET_COUNT * 3; // counts, cursors, bases
const SHADOW_CHUNK_MASK_U32S = MAX_SHADOW_CHUNKS * 2; // 64-lane visibility bitmask per chunk
const SHADOW_ARG_STRIDE_BYTES = 20; // 5 x u32 DrawIndexedIndirectArgs
const SHADOW_INDIRECT_BYTES = SHADOW_BUCKET_COUNT * SHADOW_ARG_STRIDE_BYTES; // 5120
const SHADOW_CONFIG_BYTES = 160; // 10 x vec4 (sunAndReach + 4 spheres + countsAndCaps + limits + cascadeCaps + minBoundR + windParams)
const SHADOW_DRAW_BUCKET_BYTES = 32; // ids: vec4<u32>, dims: vec4<f32>
const VISIBLE_SHADOW_TREE_BYTES = 32; // 2 x vec4<f32>
/** Maximum cascades receiving tree depth draws (Cascades 0..2; Cascade 3 relies on HeightfieldPart). */
export const MAX_TREE_SHADOW_CASCADES = 3;
/** Per-cascade rank-sorted tree retention fractions (Cascades 0..3). */
export const SHADOW_CASCADE_MAX_RANK: readonly [number, number, number, number] = [
  1.0, 0.65, 0.25, 0.0,
];
/** Per-cascade minimum unpadded tree bound radius as a multiple of cascade texel size (cascades 0..3). */
export const SHADOW_MIN_BOUND_TEXELS: readonly [number, number, number, number] = [0, 2.5, 4.5, 0];
/** Per-cascade instance ceilings preventing dense dawn forests from saturating rasterization (#1198). */
export const SHADOW_CASCADE_MAX_INSTANCES: readonly [number, number, number, number] = [
  1536, 2048, 2048, 0,
];
const MAX_VISIBLE_SHADOW =
  SHADOW_CASCADE_MAX_INSTANCES[0] +
  SHADOW_CASCADE_MAX_INSTANCES[1] +
  SHADOW_CASCADE_MAX_INSTANCES[2]; // 5632 (~180 KB)
/** Kept exported for callers referencing far cascade thinning; Cascade 3 tree shadows are now disabled (0). */
export const SHADOW_FAR_CASCADE_MAX_RANK = SHADOW_CASCADE_MAX_RANK[3];
/** Conservative vertical + crown radius pad (metres) for coarse tile-to-cascade overlap tests. */
const TILE_CROWN_PAD_M = 48;

/**
 * Physical upstream star-ray reach (m) for tree shadow casters as a function of star elevation
 * `sunZ = sin(elev)`. A 36 m tree casts a shadow of `36 / tan(elev)` (~64–240 m) rather than
 * `CASTER_REACH_M` (1000 m, sized for kilometre-tall ridges), keeping grazing dawn frustums lean (#1198).
 */
export function treeShadowReachM(sunZ: number): number {
  if (!Number.isFinite(sunZ) || !(sunZ > 0)) return 0;
  return Math.min(240, Math.max(64, 36 / Math.max(sunZ, 0.15)));
}

/** Composes shadow-cull.wgsl with optional `shader-f16` sway/height scaling (`f32` fallback). */
export function buildTreeShadowCullShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? shadowCullWgsl.replace('alias sf16 = f32;', 'alias sf16 = f16;')
    : shadowCullWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${composeWgsl(
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    body,
  )}`;
}

export const TREE_SHADOW_CULL_SHADER_WGSL = buildTreeShadowCullShaderWgsl(false);
export const TREE_SHADOW_CULL_SHADER_F16_WGSL = buildTreeShadowCullShaderWgsl(true);

export const TREE_SHADOW_DRAW_SHADER_WGSL = composeWgsl(
  SHADOW_CASTER_WGSL,
  CYLINDER_MATH_WGSL,
  shadowDrawWgsl,
);

/**
 * Pure CPU helper testing whether a camera-relative bounding sphere `(cx, cy, cz, r)` can cast a
 * shadow into any cascade of `cascades` along the star ray, returning a bitmask over `[0, count)`.
 */
export function tileCascadeOverlapMask(
  cx: number,
  cy: number,
  cz: number,
  tileRadiusM: number,
  cascades: CascadeFrame,
  reachM: number = CASTER_REACH_M,
): number {
  const count = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  if (count === 0) return 0;
  const sunX = cascades.sun[0] ?? 0;
  const sunY = cascades.sun[1] ?? 0;
  const sunZ = cascades.sun[2] ?? 0;
  if (!(sunZ > 0)) return 0;
  const spheres = cascades.sphere;
  let mask = 0;
  for (let c = 0; c < count; c++) {
    const o = c * 4;
    const sx = spheres[o] ?? 0;
    const sy = spheres[o + 1] ?? 0;
    const sz = spheres[o + 2] ?? 0;
    const sr = spheres[o + 3] ?? 0;
    if (!(sr > 0)) continue;
    const rx = cx - sx;
    const ry = cy - sy;
    const rz = cz - sz;
    const rSum = sr + tileRadiusM;
    const proj = rx * sunX + ry * sunY + rz * sunZ;
    if (proj < -rSum || proj > rSum + reachM) continue;
    const perpSq = rx * rx + ry * ry + rz * rz - proj * proj;
    if (perpSq <= rSum * rSum) {
      mask |= 1 << c;
    }
  }
  return mask;
}

export interface TreeShadowSources {
  readonly ringKey: RingKey;
  readonly slots: readonly PlantTileSlot[];
  readonly meshes: TreeMeshCache;
  readonly packedPoolBuffer: GPUBuffer;
  readonly poolGen: number;
  readonly variantTableBuffer: GPUBuffer;
  readonly windTimeS: number;
  readonly windStrength: number;
  readonly variantCount: number;
  readonly bucketHeightsM: Float32Array;
}

export interface TreeShadowPrepareCallbacks {
  /** Ensures pending mesh uploads, variant tables, and tree wind uniforms are synced before culling. */
  syncForShadow(ctx: FrameContext): TreeShadowSources | null;
}

export class TreeShadowCaster implements ShadowCaster {
  readonly name = 'trees';
  /** Bitmask (bit `c` = cascade `c`) of cascades with overlapping tree tiles this frame. */
  activeCascadeMask = 0;
  /** Cascades actually culled (and drawable) this frame: `activeCascadeMask & drawHint`. */
  lastCulledCascadeMask = 0;
  /** Cull workgroup chunks dispatched this frame (0 when every active cascade was reused). */
  lastCulledChunkCount = 0;

  readonly #device: GPUDevice;
  readonly #callbacks: TreeShadowPrepareCallbacks;
  readonly #configBuf = new ArrayBuffer(SHADOW_CONFIG_BYTES);
  readonly #configF32 = new Float32Array(this.#configBuf);
  readonly #configU32 = new Uint32Array(this.#configBuf);
  readonly #drawParamsF32 = new Float32Array(4);
  readonly #tileBuf = new ArrayBuffer(MAX_SHADOW_TILES * SHADOW_TILE_STRIDE_BYTES);
  readonly #tileF32 = new Float32Array(this.#tileBuf);
  readonly #tileU32 = new Uint32Array(this.#tileBuf);
  readonly #chunks = new Uint32Array(MAX_SHADOW_CHUNKS);
  readonly #dynOffset: [number] = [0];
  readonly #computeDesc: GPUComputePassDescriptor = { label: 'trees shadow cull' };
  readonly #cascadeMaskLo = new Uint32Array(MAX_CASCADES);
  readonly #cascadeMaskHi = new Uint32Array(MAX_CASCADES);
  readonly #bucketStrideBytes: number;
  readonly #bucketUniformBuf: ArrayBuffer;
  readonly #bucketUniformF32: Float32Array;
  readonly #bucketUniformU32: Uint32Array;

  readonly #configBuffer: GPUBuffer;
  readonly #drawParamsBuffer: GPUBuffer;
  readonly #tilesBuffer: GPUBuffer;
  readonly #chunksBuffer: GPUBuffer;
  readonly #countersBuffer: GPUBuffer;
  readonly #indirectBuffer: GPUBuffer;
  readonly #visibleBuffer: GPUBuffer;
  readonly #bucketBuffer: GPUBuffer;
  readonly #cullBgl: GPUBindGroupLayout;
  readonly #meshBgl: GPUBindGroupLayout;
  readonly #bucketBgl: GPUBindGroupLayout;
  readonly #meshBindGroup: GPUBindGroup;
  readonly #bucketBindGroup: GPUBindGroup;

  #clearPipeline: GPUComputePipeline | null = null;
  #countPipeline: GPUComputePipeline | null = null;
  #prefixPipeline: GPUComputePipeline | null = null;
  #scatterPipeline: GPUComputePipeline | null = null;
  #drawPipeline: GPURenderPipeline | null = null;

  #cullBindGroup: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundPoolGen = -1;
  #boundVariantTable: GPUBuffer | null = null;
  #bucketHeightsSynced = false;
  #active = false;
  #activeCascades = 0;
  #activeVariantCount = 0;
  #activeMeshes: TreeMeshCache | null = null;
  #usingF16 = false;
  #destroyed = false;

  /** True when active shadow-cull compute pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Diagnostic mirror of `usingF16`. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  private constructor(device: GPUDevice, callbacks: TreeShadowPrepareCallbacks) {
    this.#device = device;
    this.#callbacks = callbacks;
    this.#bucketStrideBytes = Math.max(256, device.limits.minUniformBufferOffsetAlignment);
    this.#bucketUniformBuf = new ArrayBuffer(SHADOW_BUCKET_COUNT * this.#bucketStrideBytes);
    this.#bucketUniformF32 = new Float32Array(this.#bucketUniformBuf);
    this.#bucketUniformU32 = new Uint32Array(this.#bucketUniformBuf);

    const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufStorage = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
    const bufIndirect = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;
    const stageCompute = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
    const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;

    const created: GPUBuffer[] = [];
    const makeBuf = (label: string, size: number, usage: GPUBufferUsageFlags): GPUBuffer => {
      const b = device.createBuffer({ label, size, usage });
      created.push(b);
      return b;
    };
    try {
      this.#configBuffer = makeBuf(
        'trees shadow cull config',
        SHADOW_CONFIG_BYTES,
        bufUniform | bufCopyDst,
      );
      this.#drawParamsBuffer = makeBuf('trees shadow draw params', 16, bufUniform | bufCopyDst);
      this.#tilesBuffer = makeBuf(
        'trees shadow cull tiles',
        MAX_SHADOW_TILES * SHADOW_TILE_STRIDE_BYTES,
        bufStorage | bufCopyDst,
      );
      this.#chunksBuffer = makeBuf(
        'trees shadow cull chunks',
        MAX_SHADOW_CHUNKS * 4,
        bufStorage | bufCopyDst,
      );
      this.#countersBuffer = makeBuf(
        'trees shadow counters',
        (SHADOW_COUNTERS_U32S + SHADOW_CHUNK_MASK_U32S) * 4,
        bufStorage,
      );
      this.#indirectBuffer = makeBuf(
        'trees shadow indirect args',
        SHADOW_INDIRECT_BYTES,
        bufStorage | bufIndirect,
      );
      this.#visibleBuffer = makeBuf(
        'trees shadow visible instances',
        MAX_VISIBLE_SHADOW * VISIBLE_SHADOW_TREE_BYTES,
        bufStorage,
      );
      this.#bucketBuffer = makeBuf(
        'trees shadow buckets',
        SHADOW_BUCKET_COUNT * this.#bucketStrideBytes,
        bufUniform | bufCopyDst,
      );

      this.#cullBgl = device.createBindGroupLayout({
        label: 'trees shadow cull',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 2, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 3, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 5, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 6, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 7, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 8, visibility: stageCompute, buffer: { type: 'storage' } },
        ],
      });
      this.#meshBgl = device.createBindGroupLayout({
        label: 'trees shadow mesh',
        entries: [
          { binding: 0, visibility: stageVertex, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageVertex, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: stageVertex, buffer: { type: 'read-only-storage' } },
        ],
      });
      this.#meshBindGroup = device.createBindGroup({
        label: 'trees shadow mesh',
        layout: this.#meshBgl,
        entries: [
          { binding: 0, resource: { buffer: this.#drawParamsBuffer } },
          { binding: 1, resource: { buffer: this.#countersBuffer } },
          { binding: 2, resource: { buffer: this.#visibleBuffer } },
        ],
      });
      this.#bucketBgl = device.createBindGroupLayout({
        label: 'trees shadow bucket',
        entries: [
          {
            binding: 0,
            visibility: stageVertex,
            buffer: {
              type: 'uniform',
              hasDynamicOffset: true,
              minBindingSize: SHADOW_DRAW_BUCKET_BYTES,
            },
          },
        ],
      });
      this.#bucketBindGroup = device.createBindGroup({
        label: 'trees shadow buckets',
        layout: this.#bucketBgl,
        entries: [
          {
            binding: 0,
            resource: { buffer: this.#bucketBuffer, offset: 0, size: SHADOW_DRAW_BUCKET_BYTES },
          },
        ],
      });
    } catch (err) {
      for (const b of created) b.destroy();
      throw err;
    }
  }

  static async create(
    device: GPUDevice,
    callbacks: TreeShadowPrepareCallbacks,
  ): Promise<TreeShadowCaster> {
    const caster = new TreeShadowCaster(device, callbacks);
    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const drawMod = device.createShaderModule({
        label: 'trees shadow draw',
        code: TREE_SHADOW_DRAW_SHADER_WGSL,
      });
      const cullLayout = device.createPipelineLayout({
        label: 'trees shadow cull',
        bindGroupLayouts: [caster.#cullBgl],
      });
      const drawLayout = device.createPipelineLayout({
        label: 'trees shadow draw',
        bindGroupLayouts: [shadowCasterLayout(device), caster.#meshBgl, caster.#bucketBgl],
      });
      const buildCullPipelines = (useF16: boolean) => {
        const cullMod = device.createShaderModule({
          label: useF16 ? 'trees shadow cull.f16' : 'trees shadow cull',
          code: useF16 ? TREE_SHADOW_CULL_SHADER_F16_WGSL : TREE_SHADOW_CULL_SHADER_WGSL,
        });
        return Promise.all([
          device.createComputePipelineAsync({
            label: 'trees shadow clear',
            layout: cullLayout,
            compute: { module: cullMod, entryPoint: 'csShadowClear' },
          }),
          device.createComputePipelineAsync({
            label: 'trees shadow count',
            layout: cullLayout,
            compute: { module: cullMod, entryPoint: 'csShadowCount' },
          }),
          device.createComputePipelineAsync({
            label: 'trees shadow prefix',
            layout: cullLayout,
            compute: { module: cullMod, entryPoint: 'csShadowPrefix' },
          }),
          device.createComputePipelineAsync({
            label: 'trees shadow scatter',
            layout: cullLayout,
            compute: { module: cullMod, entryPoint: 'csShadowScatter' },
          }),
        ]);
      };
      const compileCullPipelines = async (): Promise<{
        usedF16: boolean;
        pipelines: Awaited<ReturnType<typeof buildCullPipelines>>;
      }> => {
        if (!hasF16) {
          return { usedF16: false, pipelines: await buildCullPipelines(false) };
        }
        try {
          return { usedF16: true, pipelines: await buildCullPipelines(true) };
        } catch (err) {
          if (caster.#destroyed) throw err;
          return { usedF16: false, pipelines: await buildCullPipelines(false) };
        }
      };
      const [cullRes, drawP] = await Promise.all([
        compileCullPipelines(),
        device.createRenderPipelineAsync({
          label: 'trees shadow depth',
          layout: drawLayout,
          vertex: {
            module: drawMod,
            entryPoint: 'vsShadow',
            buffers: [
              {
                arrayStride: TREE_VERTEX_STRIDE_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 24, format: 'float32x2' },
                ],
              },
            ],
          },
          primitive: {
            topology: 'triangle-list',
            frontFace: SHADOW_FRONT_FACE,
            // Canopy leaf cards cast shadows from both sides regardless of sun angle.
            cullMode: 'none',
          },
          depthStencil: SHADOW_DEPTH_STENCIL,
        }),
      ]);
      if (caster.#destroyed) return caster;
      const [clearP, countP, prefixP, scatterP] = cullRes.pipelines;
      caster.#clearPipeline = clearP;
      caster.#countPipeline = countP;
      caster.#prefixPipeline = prefixP;
      caster.#scatterPipeline = scatterP;
      caster.#drawPipeline = drawP;
      caster.#usingF16 = cullRes.usedF16;
      return caster;
    } catch (err) {
      caster.destroy();
      throw err;
    }
  }

  /** Marks cached bucket height uniforms dirty after new tree variant meshes arrive. */
  markVariantsDirty(): void {
    this.#bucketHeightsSynced = false;
  }

  prepareShadow(ctx: FrameContext, cascades: CascadeFrame): void {
    this.#active = false;
    this.activeCascadeMask = 0;
    this.lastCulledCascadeMask = 0;
    this.lastCulledChunkCount = 0;
    this.#activeCascades = 0;
    this.#activeVariantCount = 0;
    this.#activeMeshes = null;
    if (
      this.#destroyed ||
      !this.#clearPipeline ||
      !this.#countPipeline ||
      !this.#prefixPipeline ||
      !this.#scatterPipeline ||
      !this.#drawPipeline
    ) {
      return;
    }
    const cCount = Math.min(MAX_TREE_SHADOW_CASCADES, Math.max(0, cascades.count | 0));
    if (cCount === 0) return;

    const sunZ = cascades.sun[2] ?? 0;
    const reachM = treeShadowReachM(sunZ);
    if (!(reachM > 0)) return;

    const src = this.#callbacks.syncForShadow(ctx);
    if (!src || src.variantCount <= 0 || src.meshes.loadedCount <= 0) return;

    if (!this.#bucketHeightsSynced) {
      this.#syncBucketUniforms(src.bucketHeightsM, src.variantCount);
      this.#bucketHeightsSynced = true;
    }

    const cam = ctx.view;
    const circ = ctx.ring.circumferenceM;
    const R = Math.max(1000, ctx.ring.radiusM);
    const camH = cam.h;
    const slots = src.slots;
    const tileF32 = this.#tileF32;
    const tileU32 = this.#tileU32;
    const chunks = this.#chunks;
    this.#cascadeMaskLo.fill(0);
    this.#cascadeMaskHi.fill(0);

    let tileCount = 0;
    let chunkCount = 0;
    let culledMask = 0;
    // Cascades the shadow pass will reuse from an earlier frame need no culling this frame
    // (`CascadeFrame.drawHint`); they still count towards `activeCascadeMask` and the per-cascade
    // variant masks below so cascade trimming and reuse decisions see the full caster footprint.
    const drawHint = (cascades.drawHint ?? 0xffffffff) & ((1 << cCount) - 1);

    for (let i = 0; i < slots.length && tileCount < MAX_SHADOW_TILES; i++) {
      const slot = slots[i] as PlantTileSlot;
      if (!slot.occupied || slot.count <= 0 || slot.ringKey !== src.ringKey) continue;

      const centerTs0 = slot.ts * LEVEL0_PER_PLANT_TILE + (LEVEL0_PER_PLANT_TILE >> 1);
      const dsCenter = deltaAlong(cam.ts0, cam.s, centerTs0, 0, circ);
      const du0 = slot.tu * PLANT_TILE_EDGE_M - cam.u;
      const duCenter = du0 + HALF_TILE_M;
      const midH = 0.5 * (slot.minH + slot.maxH);
      const halfSpanH = 0.5 * Math.max(0, slot.maxH - slot.minH) + TILE_CROWN_PAD_M;
      const sagitta = (dsCenter * dsCenter) / (2 * R);
      const cz = midH - camH + sagitta;
      const tileRadius = Math.hypot(HALF_TILE_M, HALF_TILE_M, halfSpanH) + sagitta;

      const cMask =
        tileCascadeOverlapMask(dsCenter, duCenter, cz, tileRadius, cascades, reachM) &
        ((1 << cCount) - 1);
      if (cMask === 0) continue;

      const cullMask = cMask & drawHint;
      if (cullMask !== 0) {
        const tileChunks = Math.ceil(slot.count / WORKGROUP_SIZE);
        if (chunkCount + tileChunks > MAX_SHADOW_CHUNKS) break;

        const tIdx = tileCount++;
        const o = tIdx * SHADOW_TILE_STRIDE_FLOATS;
        tileF32[o] = dsCenter - HALF_TILE_M;
        tileF32[o + 1] = du0;
        tileF32[o + 2] = floorMod(slot.ts * PLANT_TILE_EDGE_M, PERIODIC_ANCHOR_M);
        tileF32[o + 3] = floorMod(slot.tu * PLANT_TILE_EDGE_M, PERIODIC_ANCHOR_M);
        tileU32[o + 4] = slot.slot >>> 0;
        tileU32[o + 5] = slot.count >>> 0;
        tileU32[o + 6] = cullMask >>> 0;
        tileU32[o + 7] = 0;
        culledMask |= cullMask;

        for (let c = 0; c < tileChunks; c++) {
          chunks[chunkCount++] = ((c << 16) | tIdx) >>> 0;
        }
      }
      for (let c = 0; c < cCount; c++) {
        if ((cMask & (1 << c)) !== 0) {
          this.#cascadeMaskLo[c] = ((this.#cascadeMaskLo[c] ?? 0) | slot.variantMaskLo) >>> 0;
          this.#cascadeMaskHi[c] = ((this.#cascadeMaskHi[c] ?? 0) | slot.variantMaskHi) >>> 0;
        }
      }
    }

    let activeMask = 0;
    for (let c = 0; c < cCount; c++) {
      if ((this.#cascadeMaskLo[c] ?? 0) !== 0 || (this.#cascadeMaskHi[c] ?? 0) !== 0) {
        activeMask |= 1 << c;
      }
    }
    if (activeMask === 0) return;
    if (tileCount === 0 || chunkCount === 0) {
      // Every overlapping cascade is reused from an earlier frame: report them active (so the
      // shadow pass keeps its cached layers) but cull and draw nothing this frame.
      this.activeCascadeMask = activeMask;
      return;
    }

    this.#ensureBindGroups(
      ctx.frameUniforms,
      src.variantTableBuffer,
      src.packedPoolBuffer,
      src.poolGen,
    );
    if (!this.#cullBindGroup) return;

    const f32 = this.#configF32;
    const u32 = this.#configU32;
    f32[0] = cascades.sun[0] ?? 0;
    f32[1] = cascades.sun[1] ?? 0;
    f32[2] = sunZ;
    f32[3] = reachM;
    for (let c = 0; c < MAX_CASCADES; c++) {
      const dst = 4 + c * 4;
      if (c < cCount) {
        const so = c * 4;
        f32[dst] = cascades.sphere[so] ?? 0;
        f32[dst + 1] = cascades.sphere[so + 1] ?? 0;
        f32[dst + 2] = cascades.sphere[so + 2] ?? 0;
        f32[dst + 3] = cascades.sphere[so + 3] ?? 0;
      } else {
        f32[dst] = 0;
        f32[dst + 1] = 0;
        f32[dst + 2] = 0;
        f32[dst + 3] = 0;
      }
    }
    u32[20] = src.variantCount >>> 0;
    u32[21] = chunkCount >>> 0;
    u32[22] = MAX_VISIBLE_SHADOW >>> 0;
    u32[23] = cCount >>> 0;
    f32[24] = SHADOW_CASCADE_MAX_RANK[0];
    f32[25] = SHADOW_CASCADE_MAX_RANK[1];
    f32[26] = SHADOW_CASCADE_MAX_RANK[2];
    f32[27] = SHADOW_CASCADE_MAX_RANK[3];
    u32[28] = SHADOW_CASCADE_MAX_INSTANCES[0] >>> 0;
    u32[29] = SHADOW_CASCADE_MAX_INSTANCES[1] >>> 0;
    u32[30] = SHADOW_CASCADE_MAX_INSTANCES[2] >>> 0;
    u32[31] = SHADOW_CASCADE_MAX_INSTANCES[3] >>> 0;
    for (let c = 0; c < MAX_CASCADES; c++) {
      const texelM = c < cCount ? (cascades.texelM[c] ?? 0) : 0;
      f32[32 + c] = texelM * (SHADOW_MIN_BOUND_TEXELS[c] ?? 0);
    }
    f32[36] = src.windTimeS;
    f32[37] = src.windStrength;
    f32[38] = 0;
    f32[39] = 0;

    this.#drawParamsF32[0] = src.windTimeS;
    this.#drawParamsF32[1] = src.windStrength;
    this.#drawParamsF32[2] = R;
    this.#drawParamsF32[3] = camH;

    const q = this.#device.queue;
    q.writeBuffer(this.#configBuffer, 0, this.#configBuf);
    q.writeBuffer(this.#drawParamsBuffer, 0, this.#drawParamsF32);
    q.writeBuffer(this.#tilesBuffer, 0, this.#tileBuf, 0, tileCount * SHADOW_TILE_STRIDE_BYTES);
    q.writeBuffer(this.#chunksBuffer, 0, chunks.buffer, chunks.byteOffset, chunkCount * 4);

    const cpass = ctx.encoder.beginComputePass(this.#computeDesc);
    try {
      cpass.setBindGroup(0, this.#cullBindGroup);
      cpass.setPipeline(this.#clearPipeline);
      cpass.dispatchWorkgroups(Math.ceil(SHADOW_BUCKET_COUNT / WORKGROUP_SIZE));
      cpass.setPipeline(this.#countPipeline);
      cpass.dispatchWorkgroups(chunkCount);
      cpass.setPipeline(this.#prefixPipeline);
      cpass.dispatchWorkgroups(1);
      cpass.setPipeline(this.#scatterPipeline);
      cpass.dispatchWorkgroups(chunkCount);
    } finally {
      cpass.end();
    }

    this.#active = true;
    this.activeCascadeMask = activeMask;
    this.lastCulledCascadeMask = culledMask;
    this.lastCulledChunkCount = chunkCount;
    this.#activeCascades = cCount;
    this.#activeVariantCount = src.variantCount;
    this.#activeMeshes = src.meshes;
  }

  drawShadow(pass: GPURenderPassEncoder, cascade: number, _ctx: FrameContext): void {
    if (
      this.#destroyed ||
      !this.#active ||
      cascade < 0 ||
      cascade >= this.#activeCascades ||
      (this.lastCulledCascadeMask & (1 << cascade)) === 0 ||
      !this.#drawPipeline ||
      !this.#activeMeshes
    ) {
      return;
    }
    const maskLo = this.#cascadeMaskLo[cascade] ?? 0;
    const maskHi = this.#cascadeMaskHi[cascade] ?? 0;
    if (maskLo === 0 && maskHi === 0) return;

    const meshes = this.#activeMeshes;
    const slots = meshes.atlas.slots;
    const variantCount = this.#activeVariantCount;
    const stride = this.#bucketStrideBytes;
    const dyn = this.#dynOffset;
    const bucketBase = cascade * MAX_TREE_VARIANTS;

    pass.setPipeline(this.#drawPipeline);
    pass.setBindGroup(1, this.#meshBindGroup);
    pass.setVertexBuffer(0, meshes.vertexBuffer);
    pass.setIndexBuffer(meshes.indexBuffer, 'uint32');

    for (let v = 0; v < variantCount; v++) {
      const bit = v < 32 ? maskLo & (1 << v) : maskHi & (1 << (v - 32));
      if (bit === 0) continue;
      const alloc = slots[v];
      if (!alloc?.ready || (alloc.lod1IndexCount === 0 && alloc.lod0IndexCount === 0)) continue;
      const b = bucketBase + v;
      dyn[0] = b * stride;
      pass.setBindGroup(2, this.#bucketBindGroup, dyn);
      pass.drawIndexedIndirect(this.#indirectBuffer, b * SHADOW_ARG_STRIDE_BYTES);
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#active = false;
    this.activeCascadeMask = 0;
    this.#activeMeshes = null;
    this.#configBuffer.destroy();
    this.#drawParamsBuffer.destroy();
    this.#tilesBuffer.destroy();
    this.#chunksBuffer.destroy();
    this.#countersBuffer.destroy();
    this.#indirectBuffer.destroy();
    this.#visibleBuffer.destroy();
    this.#bucketBuffer.destroy();
    this.#clearPipeline = null;
    this.#countPipeline = null;
    this.#prefixPipeline = null;
    this.#scatterPipeline = null;
    this.#drawPipeline = null;
    this.#usingF16 = false;
    this.#cullBindGroup = null;
    this.#boundUniforms = null;
    this.#boundVariantTable = null;
    this.#boundPoolGen = -1;
  }

  #syncBucketUniforms(heightsM: Float32Array, variantCount: number): void {
    const strideWords = this.#bucketStrideBytes / 4;
    const u32 = this.#bucketUniformU32;
    const f32 = this.#bucketUniformF32;
    for (let c = 0; c < MAX_CASCADES; c++) {
      for (let v = 0; v < variantCount && v < MAX_TREE_VARIANTS; v++) {
        const b = c * MAX_TREE_VARIANTS + v;
        const o = b * strideWords;
        u32[o] = b >>> 0;
        u32[o + 1] = 0;
        u32[o + 2] = v >>> 0;
        u32[o + 3] = 0;
        f32[o + 4] = heightsM[v] ?? 10;
        f32[o + 5] = 0;
        f32[o + 6] = 0;
        f32[o + 7] = 0;
      }
    }
    this.#device.queue.writeBuffer(this.#bucketBuffer, 0, this.#bucketUniformBuf);
  }

  #ensureBindGroups(
    frameUniforms: GPUBuffer,
    variantTable: GPUBuffer,
    packedPool: GPUBuffer,
    poolGen: number,
  ): void {
    const uChanged = this.#boundUniforms !== frameUniforms;
    const pChanged = this.#boundPoolGen !== poolGen;
    const vChanged = this.#boundVariantTable !== variantTable;

    if (uChanged || pChanged || vChanged || !this.#cullBindGroup) {
      this.#cullBindGroup = this.#device.createBindGroup({
        label: 'trees shadow cull',
        layout: this.#cullBgl,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#configBuffer } },
          { binding: 2, resource: { buffer: variantTable } },
          { binding: 3, resource: { buffer: this.#tilesBuffer } },
          { binding: 4, resource: { buffer: this.#chunksBuffer } },
          { binding: 5, resource: { buffer: packedPool } },
          { binding: 6, resource: { buffer: this.#countersBuffer } },
          { binding: 7, resource: { buffer: this.#indirectBuffer } },
          { binding: 8, resource: { buffer: this.#visibleBuffer } },
        ],
      });
    }

    this.#boundUniforms = frameUniforms;
    this.#boundPoolGen = poolGen;
    this.#boundVariantTable = variantTable;
  }
}
