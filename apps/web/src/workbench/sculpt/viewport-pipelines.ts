// WebGPU pipeline creation and vertex/quad/grid buffer packing helpers for `/wb/sculpt/` (#5860).
import { type DecodedModel, MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { SCULPT_LINE_WGSL, SCULPT_MESH_WGSL, SCULPT_PLANE_WGSL } from './sculpt-wgsl.ts';

export interface SculptPipelines {
  readonly meshBgl: GPUBindGroupLayout;
  readonly planeBgl: GPUBindGroupLayout;
  readonly lineBgl: GPUBindGroupLayout;
  readonly meshSwap: GPURenderPipeline;
  readonly meshOffscreen: GPURenderPipeline;
  readonly wireSwap: GPURenderPipeline;
  readonly wireOffscreen: GPURenderPipeline;
  readonly planeSwap: GPURenderPipeline;
  readonly planeOffscreen: GPURenderPipeline;
}

export function createSculptPipelines(
  dev: GPUDevice,
  swapFormat: GPUTextureFormat,
): SculptPipelines {
  const meshBgl = dev.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  const planeBgl = dev.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  const lineBgl = dev.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
    ],
  });

  const meshModule = dev.createShaderModule({ label: 'sculpt-mesh', code: SCULPT_MESH_WGSL });
  const lineModule = dev.createShaderModule({ label: 'sculpt-line', code: SCULPT_LINE_WGSL });
  const planeModule = dev.createShaderModule({ label: 'sculpt-plane', code: SCULPT_PLANE_WGSL });

  const meshLayout = dev.createPipelineLayout({ bindGroupLayouts: [meshBgl] });
  const lineLayout = dev.createPipelineLayout({ bindGroupLayouts: [lineBgl] });
  const planeLayout = dev.createPipelineLayout({ bindGroupLayouts: [planeBgl] });

  const vertexBufferLayout: GPUVertexBufferLayout = {
    arrayStride: MODEL_VERTEX_LAYOUT.strideBytes,
    stepMode: 'vertex',
    attributes: MODEL_VERTEX_LAYOUT.attributes.map((a) => ({
      format: a.format,
      offset: a.offset,
      shaderLocation: a.shaderLocation,
    })),
  };

  const makeMeshPipe = (format: GPUTextureFormat) =>
    dev.createRenderPipeline({
      layout: meshLayout,
      vertex: { module: meshModule, entryPoint: 'vsMain', buffers: [vertexBufferLayout] },
      fragment: { module: meshModule, entryPoint: 'fsMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

  const makeWirePipe = (format: GPUTextureFormat) =>
    dev.createRenderPipeline({
      layout: lineLayout,
      vertex: {
        module: lineModule,
        entryPoint: 'vsLine',
        buffers: [
          {
            arrayStride: MODEL_VERTEX_LAYOUT.strideBytes,
            stepMode: 'vertex',
            attributes: [{ format: 'float32x3', offset: 0, shaderLocation: 0 }],
          },
        ],
      },
      fragment: {
        module: lineModule,
        entryPoint: 'fsLine',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            },
          },
        ],
      },
      primitive: { topology: 'line-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
    });

  const makePlanePipe = (format: GPUTextureFormat) =>
    dev.createRenderPipeline({
      layout: planeLayout,
      vertex: {
        module: planeModule,
        entryPoint: 'vsPlane',
        buffers: [
          {
            arrayStride: 20,
            stepMode: 'vertex',
            attributes: [
              { format: 'float32x3', offset: 0, shaderLocation: 0 },
              { format: 'float32x2', offset: 12, shaderLocation: 1 },
            ],
          },
        ],
      },
      fragment: {
        module: planeModule,
        entryPoint: 'fsPlane',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
    });

  return {
    meshBgl,
    planeBgl,
    lineBgl,
    meshSwap: makeMeshPipe(swapFormat),
    meshOffscreen: makeMeshPipe('rgba8unorm'),
    wireSwap: makeWirePipe(swapFormat),
    wireOffscreen: makeWirePipe('rgba8unorm'),
    planeSwap: makePlanePipe(swapFormat),
    planeOffscreen: makePlanePipe('rgba8unorm'),
  };
}

export function interleaveDecodedModelVertices(model: DecodedModel): Uint8Array<ArrayBuffer> {
  const n = model.positions.length / 3;
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const out = new Uint8Array(n * stride);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < n; i++) {
    const b = i * stride;
    dv.setFloat32(b, model.positions[i * 3] ?? 0, true);
    dv.setFloat32(b + 4, model.positions[i * 3 + 1] ?? 0, true);
    dv.setFloat32(b + 8, model.positions[i * 3 + 2] ?? 0, true);
    dv.setInt16(b + 12, model.normalsOct[i * 2] ?? 0, true);
    dv.setInt16(b + 14, model.normalsOct[i * 2 + 1] ?? 0, true);
    dv.setUint16(b + 16, model.uvs[i * 2] ?? 0, true);
    dv.setUint16(b + 18, model.uvs[i * 2 + 1] ?? 0, true);
    out[b + 20] = model.masks[i * 4] ?? 0;
    out[b + 21] = model.masks[i * 4 + 1] ?? 255;
    out[b + 22] = model.masks[i * 4 + 2] ?? 0;
    out[b + 23] = model.masks[i * 4 + 3] ?? 0;
  }
  return out;
}

export function buildBlueprintQuads(model: DecodedModel): {
  readonly frontQuad: Float32Array<ArrayBuffer>;
  readonly sideQuad: Float32Array<ArrayBuffer>;
} {
  const b = model.boundsM;
  const cx = (b.min[0] + b.max[0]) * 0.5;
  const cy = (b.min[1] + b.max[1]) * 0.5;
  const cz = (b.min[2] + b.max[2]) * 0.5;
  const span = Math.max(1.2, (b.radius || 1) * 1.15);
  const zBack = b.min[2] - span * 0.55;
  const xSide = b.min[0] - span * 0.55;

  const frontQuad = new Float32Array([
    cx - span,
    cy - span,
    zBack,
    0,
    1,
    cx + span,
    cy - span,
    zBack,
    1,
    1,
    cx + span,
    cy + span,
    zBack,
    1,
    0,
    cx - span,
    cy - span,
    zBack,
    0,
    1,
    cx + span,
    cy + span,
    zBack,
    1,
    0,
    cx - span,
    cy + span,
    zBack,
    0,
    0,
  ]);
  const sideQuad = new Float32Array([
    xSide,
    cy - span,
    cz - span,
    0,
    1,
    xSide,
    cy - span,
    cz + span,
    1,
    1,
    xSide,
    cy + span,
    cz + span,
    1,
    0,
    xSide,
    cy - span,
    cz - span,
    0,
    1,
    xSide,
    cy + span,
    cz + span,
    1,
    0,
    xSide,
    cy + span,
    cz - span,
    0,
    0,
  ]);
  return { frontQuad, sideQuad };
}

export function buildReferenceGridVertices(
  halfExtent: number,
  step: number,
): Float32Array<ArrayBuffer> {
  const verts: number[] = [];
  for (let d = -halfExtent; d <= halfExtent + 1e-4; d += step) {
    verts.push(d, 0, -halfExtent, 0, 0, 0, d, 0, halfExtent, 0, 0, 0);
    verts.push(-halfExtent, 0, d, 0, 0, 0, halfExtent, 0, d, 0, 0, 0);
  }
  return new Float32Array(verts);
}
