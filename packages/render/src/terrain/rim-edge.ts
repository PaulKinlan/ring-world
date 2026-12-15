// Solid 3D megastructure outer rim-edge fascia, chamfered parapet coping, stepped service ledge,
// and solid ribbed underside keel rendered alongside TerrainPass (issue #5487).
//
// Zero allocations per frame: static unit-profile vertex + index buffers, 16-float uniform buffer
// per active rim side (+W/2 North, -W/2 South), skipped completely when the camera is far from
// both rims (> 280 km) so interior ring scenes pay 0.000 ms GPU cost.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  RENDER_TARGETS,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import rimEdgeBodyWgsl from './rim-edge.wgsl?raw';

/** Number of exponential segments along s spanning [-sReachM, +sReachM]. */
export const RIM_EDGE_S_SEGS = 192;
/** Profile control points wrapping parapet coping -> chamfer -> service ledge -> keel -> underside. */
export const RIM_EDGE_PROFILE_VERTS = 9;
/** Stride in float32 lanes per rim-edge vertex (`posInfo: vec4 + profInfo: vec4`). */
export const RIM_EDGE_VERTEX_STRIDE_FLOATS = 8;
const RIM_EDGE_VERTEX_STRIDE_BYTES = RIM_EDGE_VERTEX_STRIDE_FLOATS * 4;
/** Uniform buffer size per rim side (4 x vec4<f32> = 64 bytes). */
export const RIM_EDGE_UNIFORM_FLOATS = 16;
const RIM_EDGE_UNIFORM_BYTES = RIM_EDGE_UNIFORM_FLOATS * 4;
/** Maximum camera distance (m) from a rim edge at which the 3D outer fascia is drawn. */
export const RIM_EDGE_MAX_VIS_DIST_M = 280_000;
/** Periodic detail lattice (m) matching terrain.wgsl's 4096 m detail anchor. */
const RIM_DETAIL_PERIOD_M = 4096;

/** Complete WGSL source for the 3D megastructure rim-edge fascia pipelines. */
export const RIM_EDGE_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${rimEdgeBodyWgsl}`;

interface RimEdgeDimensions {
  /** Vertical depth (m) of the megastructure foundation slab below datum `h = 0`. */
  readonly slabDepthM: number;
  /** Horizontal outward thickness (m) of the parapet coping & outer armored fascia. */
  readonly flangeM: number;
  /** Inward horizontal span (m) of the solid ribbed underside hull deck beneath `-slabDepthM`. */
  readonly undersideSpanM: number;
  /** Parapet coping elevation (m) above datum `h = 0`. */
  readonly copingTopH: number;
  /** Half-length (m) of the curved rim fascia along `s` around the camera. */
  readonly sReachM: number;
}

/**
 * Physical rim-edge foundation thickness, outward flange, and underside span derived strictly
 * from `ring.widthM` and `ring.circumferenceM` (matching the WGSL formula in `terrain.wgsl` and
 * `horizon-skirt/skirt.wgsl` across all ring classes and O'Neill cylinders).
 */
export function computeRimSlabDepthM(widthM: number): number {
  if (!Number.isFinite(widthM) || widthM <= 0) return 220;
  return Math.max(220, Math.min(1400, widthM * 0.0025));
}

export function computeRimEdgeDimensions(
  ring: Pick<RingSpec, 'widthM' | 'circumferenceM' | 'ends'>,
): RimEdgeDimensions {
  const widthM = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM : 1000;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 65536;
  const slabDepthM = computeRimSlabDepthM(widthM);
  const flangeM = Math.max(56, Math.min(210, widthM * 0.00045));
  const undersideSpanM = Math.min(widthM * 0.25, 6000);
  const copingTopH = isCappedCylinder(ring) ? 18 : 34;
  const sReachM = Math.min(circ * 0.22, 220_000);
  return { slabDepthM, flangeM, undersideSpanM, copingTopH, sReachM };
}

interface ProfilePoint {
  readonly uFactor: number;
  readonly hFactor: number;
  readonly nU: number;
  readonly nH: number;
  readonly vCoord: number;
  readonly isUnderside: number;
}

/**
 * Closed 9-point cross-section wrapping outward from the rim edge (`uOut = 0..flangeM`)
 * down to `-slabDepthM` and back inward underneath the ring (`uOut = -undersideSpanM`).
 * Segment normals point strictly outward in `(uOut, h)`: `(0, -dH, +dU)` on North rim.
 */
const RIM_PROFILE: readonly ProfilePoint[] = [
  // 0: Inner parapet coping anchor (top surface, +h)
  { uFactor: 0.0, hFactor: 1.0, nU: 0.0, nH: 1.0, vCoord: 0.0, isUnderside: 0 },
  // 1: Outer parapet coping lip (beveled top-outward shoulder)
  { uFactor: 0.52, hFactor: 1.0, nU: 0.38, nH: 0.925, vCoord: 0.12, isUnderside: 0 },
  // 2: Upper 45-degree chamfered armor shoulder
  { uFactor: 0.8, hFactor: -0.07, nU: 0.82, nH: 0.57, vCoord: 0.24, isUnderside: 0 },
  // 3: Upper vertical armored bulkhead (above service gantry shelf)
  { uFactor: 0.8, hFactor: -0.35, nU: 0.98, nH: 0.18, vCoord: 0.44, isUnderside: 0 },
  // 4: Projecting stepped service gantry shelf outer edge
  { uFactor: 1.0, hFactor: -0.4, nU: 0.96, nH: 0.28, vCoord: 0.54, isUnderside: 0 },
  // 5: Heavy lower armored foundation bulkhead
  { uFactor: 1.0, hFactor: -0.78, nU: 0.99, nH: -0.14, vCoord: 0.78, isUnderside: 0 },
  // 6: Heavy 45-degree chamfered lower keel chin
  { uFactor: 0.58, hFactor: -1.0, nU: 0.65, nH: -0.76, vCoord: 0.9, isUnderside: 0 },
  // 7: Keel underside outer edge (below rim wall)
  { uFactor: 0.0, hFactor: -1.0, nU: 0.0, nH: -1.0, vCoord: 0.96, isUnderside: 1 },
  // 8: Solid ribbed underside hull deck return extending inward beneath the ring
  { uFactor: 1.0, hFactor: -1.0, nU: 0.0, nH: -1.0, vCoord: 1.0, isUnderside: 1 },
];

interface RimEdgeMeshData {
  readonly vertices: Float32Array;
  readonly northIndices: Uint16Array;
  readonly southIndices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
}

/**
 * Builds the shared static rim-edge fascia vertex buffer and separate CW-outward index buffers
 * for North (`+W/2`) and South (`-W/2`) rims (`frontFace: 'cw'`, `cullMode: 'back'`).
 */
export function buildRimEdgeMesh(sSegs = RIM_EDGE_S_SEGS): RimEdgeMeshData {
  if (!Number.isInteger(sSegs) || sSegs < 2) {
    throw new RangeError(`buildRimEdgeMesh: expected integer sSegs >= 2, got ${sSegs}`);
  }
  const sVerts = sSegs + 1;
  const pVerts = RIM_PROFILE.length;
  const vertexCount = sVerts * pVerts;
  if (vertexCount > 0xffff) {
    throw new RangeError(`buildRimEdgeMesh: vertexCount ${vertexCount} exceeds uint16 max`);
  }

  const vertices = new Float32Array(vertexCount * RIM_EDGE_VERTEX_STRIDE_FLOATS);
  let vo = 0;
  for (let si = 0; si <= sSegs; si++) {
    const sNorm = (si / sSegs) * 2 - 1;
    for (let pi = 0; pi < pVerts; pi++) {
      const pt = RIM_PROFILE[pi] as ProfilePoint;
      vertices[vo++] = sNorm;
      vertices[vo++] = pi;
      vertices[vo++] = pt.nU;
      vertices[vo++] = pt.nH;
      vertices[vo++] = pt.uFactor;
      vertices[vo++] = pt.hFactor;
      vertices[vo++] = pt.vCoord;
      vertices[vo++] = pt.isUnderside;
    }
  }

  const pQuads = pVerts - 1;
  const indexCount = sSegs * pQuads * 6;
  const northIndices = new Uint16Array(indexCount);
  const southIndices = new Uint16Array(indexCount);
  let ni = 0;
  let siIdx = 0;
  for (let s = 0; s < sSegs; s++) {
    const row0 = s * pVerts;
    const row1 = (s + 1) * pVerts;
    for (let p = 0; p < pQuads; p++) {
      const v00 = row0 + p;
      const v10 = row1 + p;
      const v01 = row0 + p + 1;
      const v11 = row1 + p + 1;
      // North (+u): (v10 - v00) x (v01 - v00) = (+s) x (+profile) = (0, -dH, +dU) = outward.
      northIndices[ni++] = v00;
      northIndices[ni++] = v10;
      northIndices[ni++] = v01;
      northIndices[ni++] = v10;
      northIndices[ni++] = v11;
      northIndices[ni++] = v01;
      // South (-u): mirrored in u -> flip winding so outward normal stays (0, +dH, +dU_profile).
      southIndices[siIdx++] = v00;
      southIndices[siIdx++] = v01;
      southIndices[siIdx++] = v10;
      southIndices[siIdx++] = v10;
      southIndices[siIdx++] = v01;
      southIndices[siIdx++] = v11;
    }
  }

  return { vertices, northIndices, southIndices, vertexCount, indexCount };
}

/**
 * Packs uniform lanes for one rim side (`rimSign = +1` North or `-1` South) in float64 before
 * downcasting to float32, preserving sub-mm precision on Great Rings (`W = 1.6e9 m`, `C = 9.6e11 m`).
 */
export function packRimEdgeUniforms(
  ring: RingSpec,
  camTs0: number,
  camS: number,
  camU: number,
  rimSign: 1 | -1,
  out: Float32Array,
): void {
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 500;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 65536;
  const dims = computeRimEdgeDimensions(ring);
  const rimURel = rimSign * halfW - camU;
  // Exact periodic 4096 m phase matching TerrainPass's detailCoord anchor across floating-origin wraps.
  const qTiles = RIM_DETAIL_PERIOD_M / TILE_BASE_M; // 64
  const carry = Math.floor(camS / TILE_BASE_M);
  const localS = camS - carry * TILE_BASE_M;
  const sPhaseM = floorMod(camTs0 + carry, qTiles) * TILE_BASE_M + localS;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const defaultedBanded =
    isCappedCylinder(ring) &&
    (rawBands === undefined || rawBands === null || !Number.isFinite(rawBands)) &&
    typeof ring.generator === 'string' &&
    ring.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const bandPairs = isCappedCylinder(ring)
    ? defaultedBanded
      ? windowBandPairCount({ ends: 'caps', bands: 6 })
      : windowBandPairCount(ring)
    : 0;
  const tint = ring.atmosphere?.tintRGB;
  const hasAir =
    typeof ring.atmosphere?.density === 'number' &&
    Number.isFinite(ring.atmosphere.density) &&
    ring.atmosphere.density > 0
      ? ring.atmosphere.density
      : 0;

  out[0] = rimURel;
  out[1] = rimSign;
  out[2] = sPhaseM;
  out[3] = dims.sReachM;

  out[4] = dims.slabDepthM;
  out[5] = dims.flangeM;
  out[6] = dims.undersideSpanM;
  out[7] = dims.copingTopH;

  out[8] = bandPairs;
  out[9] = bandPairs > 0 && circ > 0 ? bandPairs / circ : 0;
  out[10] = isCappedCylinder(ring) ? 1 : 0;
  out[11] = hasAir;

  out[12] = Number.isFinite(tint?.[0]) ? Math.max(0, tint?.[0] as number) : 0.16;
  out[13] = Number.isFinite(tint?.[1]) ? Math.max(0, tint?.[1] as number) : 0.38;
  out[14] = Number.isFinite(tint?.[2]) ? Math.max(0, tint?.[2] as number) : 0.92;
  out[15] = 0;
}

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
const GPU_BUF_VERTEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;

/**
 * Self-contained GPU renderer for the 3D megastructure outer rim fascia & underside keel, owned
 * by `TerrainPass` so it shares the exact prepass and coalesced TBDR colour pass with zero extra
 * render-pass switches.
 */
export class RimEdgeRenderer {
  #device: GPUDevice | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #northIndexBuffer: GPUBuffer | null = null;
  #southIndexBuffer: GPUBuffer | null = null;
  #northUniformBuf: GPUBuffer | null = null;
  #southUniformBuf: GPUBuffer | null = null;
  #northBindGroup: GPUBindGroup | null = null;
  #southBindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #initToken = 0;
  #indexCount = 0;
  #drawNorth = false;
  #drawSouth = false;
  readonly #northData = new Float32Array(RIM_EDGE_UNIFORM_FLOATS);
  readonly #southData = new Float32Array(RIM_EDGE_UNIFORM_FLOATS);

  get activeSideCount(): number {
    return (this.#drawNorth ? 1 : 0) + (this.#drawSouth ? 1 : 0);
  }

  async init(device: GPUDevice): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    try {
      const layout = device.createBindGroupLayout({
        label: 'terrain.rim-edge.layout',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const module = device.createShaderModule({
        label: 'terrain.rim-edge.wgsl',
        code: RIM_EDGE_SHADER_WGSL,
      });
      const buffers: GPUVertexBufferLayout[] = [
        {
          arrayStride: RIM_EDGE_VERTEX_STRIDE_BYTES,
          stepMode: 'vertex',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
          ],
        },
      ];
      const primitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'back',
        frontFace: 'cw',
      };
      const colorTargets: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];
      const prepassTargets: GPUColorTargetState[] = [
        { format: RENDER_TARGETS.normalRoughness.format },
        { format: RENDER_TARGETS.motion.format },
      ];

      const mesh = buildRimEdgeMesh();
      this.#vertexBuffer = device.createBuffer({
        label: 'terrain.rim-edge.vb',
        size: mesh.vertices.byteLength,
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#vertexBuffer, 0, mesh.vertices as Float32Array<ArrayBuffer>);

      this.#northIndexBuffer = device.createBuffer({
        label: 'terrain.rim-edge.ib.north',
        size: mesh.northIndices.byteLength,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(
        this.#northIndexBuffer,
        0,
        mesh.northIndices as Uint16Array<ArrayBuffer>,
      );

      this.#southIndexBuffer = device.createBuffer({
        label: 'terrain.rim-edge.ib.south',
        size: mesh.southIndices.byteLength,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(
        this.#southIndexBuffer,
        0,
        mesh.southIndices as Uint16Array<ArrayBuffer>,
      );

      this.#northUniformBuf = device.createBuffer({
        label: 'terrain.rim-edge.ub.north',
        size: RIM_EDGE_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#southUniformBuf = device.createBuffer({
        label: 'terrain.rim-edge.ub.south',
        size: RIM_EDGE_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });

      const [pipeline, pipelineEqual, prepassPipeline] = await Promise.all([
        device.createRenderPipelineAsync({
          label: 'terrain.rim-edge.color',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsRim', buffers },
          fragment: { module, entryPoint: 'fsRim', targets: colorTargets },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        device.createRenderPipelineAsync({
          label: 'terrain.rim-edge.color.equal',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsRim', buffers },
          fragment: { module, entryPoint: 'fsRim', targets: colorTargets },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
        device.createRenderPipelineAsync({
          label: 'terrain.rim-edge.prepass',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsRimPrepass', buffers },
          fragment: { module, entryPoint: 'fsRimPrepass', targets: prepassTargets },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
      ]);
      if (token !== this.#initToken) return;

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#pipelineEqual = pipelineEqual;
      this.#prepassPipeline = prepassPipeline;
      this.#indexCount = mesh.indexCount;
    } catch (err) {
      if (token === this.#initToken) this.destroy();
      throw err;
    }
  }

  /** True when `camU` sits within rim-edge skirt visibility of either rim wall. */
  isVisibleAt(widthM: number, camU: number): boolean {
    const halfW = widthM * 0.5;
    if (!Number.isFinite(halfW) || halfW <= 0 || !Number.isFinite(camU)) return false;
    const visRadiusM = Math.min(RIM_EDGE_MAX_VIS_DIST_M, Math.max(halfW * 0.28, 3_500));
    return Math.abs(halfW - camU) <= visRadiusM || Math.abs(-halfW - camU) <= visRadiusM;
  }

  prepare(ctx: FrameContext): void {
    this.#drawNorth = false;
    this.#drawSouth = false;
    const device = this.#device;
    const layout = this.#layout;
    const northBuf = this.#northUniformBuf;
    const southBuf = this.#southUniformBuf;
    if (
      !device ||
      !layout ||
      !northBuf ||
      !southBuf ||
      !ctx.ring ||
      !ctx.view ||
      !ctx.frameUniforms
    ) {
      return;
    }
    const halfW = ctx.ring.widthM * 0.5;
    if (!Number.isFinite(halfW) || halfW <= 0) return;
    const camU = ctx.view.u;
    // Activate when within the rim-mountain zone (~28% of half-width, capped at RIM_EDGE_MAX_VIS_DIST_M
    // and at least 3.5 km) or anywhere outside |u| > halfW, keeping interior ring frames at 0 draws.
    const visRadiusM = Math.min(RIM_EDGE_MAX_VIS_DIST_M, Math.max(halfW * 0.28, 3_500));
    const distNorth = Math.abs(halfW - camU);
    const distSouth = Math.abs(-halfW - camU);
    const drawNorth = distNorth <= visRadiusM;
    const drawSouth = distSouth <= visRadiusM;
    if (!drawNorth && !drawSouth) return;

    if (this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#northBindGroup = device.createBindGroup({
        label: 'terrain.rim-edge.bg.north',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: northBuf } },
        ],
      });
      this.#southBindGroup = device.createBindGroup({
        label: 'terrain.rim-edge.bg.south',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: southBuf } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (drawNorth) {
      packRimEdgeUniforms(ctx.ring, ctx.view.ts0, ctx.view.s, camU, 1, this.#northData);
      device.queue.writeBuffer(northBuf, 0, this.#northData);
      this.#drawNorth = true;
    }
    if (drawSouth) {
      packRimEdgeUniforms(ctx.ring, ctx.view.ts0, ctx.view.s, camU, -1, this.#southData);
      device.queue.writeBuffer(southBuf, 0, this.#southData);
      this.#drawSouth = true;
    }
  }

  draw(pass: GPURenderPassEncoder, mode: 'prepass' | 'color' | 'color-equal'): void {
    if (!this.#drawNorth && !this.#drawSouth) return;
    const vb = this.#vertexBuffer;
    const pipe =
      mode === 'prepass'
        ? this.#prepassPipeline
        : mode === 'color-equal'
          ? this.#pipelineEqual
          : this.#pipeline;
    if (!vb || !pipe || this.#indexCount <= 0) return;

    pass.setPipeline(pipe);
    pass.setVertexBuffer(0, vb);
    if (this.#drawNorth && this.#northBindGroup && this.#northIndexBuffer) {
      pass.setBindGroup(0, this.#northBindGroup);
      pass.setIndexBuffer(this.#northIndexBuffer, 'uint16');
      pass.drawIndexed(this.#indexCount);
    }
    if (this.#drawSouth && this.#southBindGroup && this.#southIndexBuffer) {
      pass.setBindGroup(0, this.#southBindGroup);
      pass.setIndexBuffer(this.#southIndexBuffer, 'uint16');
      pass.drawIndexed(this.#indexCount);
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#drawNorth = false;
    this.#drawSouth = false;
    this.#indexCount = 0;
    this.#boundFrameUniforms = null;
    this.#northBindGroup = null;
    this.#southBindGroup = null;
    this.#pipeline = null;
    this.#pipelineEqual = null;
    this.#prepassPipeline = null;
    this.#layout = null;
    this.#device = null;
    try {
      this.#vertexBuffer?.destroy();
    } catch {}
    try {
      this.#northIndexBuffer?.destroy();
    } catch {}
    try {
      this.#southIndexBuffer?.destroy();
    } catch {}
    try {
      this.#northUniformBuf?.destroy();
    } catch {}
    try {
      this.#southUniformBuf?.destroy();
    } catch {}
    this.#vertexBuffer = null;
    this.#northIndexBuffer = null;
    this.#southIndexBuffer = null;
    this.#northUniformBuf = null;
    this.#southUniformBuf = null;
  }
}
