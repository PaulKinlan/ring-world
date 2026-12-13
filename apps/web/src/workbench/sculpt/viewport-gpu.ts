// Real WebGPU viewport engine for `/wb/sculpt/` (#5860): draws `MODEL_VERTEX_LAYOUT` meshes,
// crisp wireframe overlays, reference floor grid, Front/Side blueprint reference planes, live
// PBR relief normal skins, and exact offscreen RGBA8 readback captures for 6-view turnarounds.
import type { Condition, DecodedModel, StarClass } from '@arcward/core';
import { createGpu, type Gpu } from '@arcward/render';
import { buildViewProjMatrix, computeCameraBasis, type SculptCameraState } from './camera.ts';
import { createNeutralReliefRgba } from './nano-banana-client.ts';
import { buildSculptProvincePalette, computeSunLightUniforms } from './palette-bridge.ts';
import {
  buildBlueprintQuads,
  buildReferenceGridVertices,
  createSculptPipelines,
  interleaveDecodedModelVertices,
  type SculptPipelines,
} from './viewport-pipelines.ts';

export type SculptInspectMode =
  | 'lit'
  | 'smooth-normals'
  | 'flat-normals'
  | 'uv'
  | 'ao'
  | 'edge-wear';

const INSPECT_MODE_INDEX: Readonly<Record<SculptInspectMode, number>> = {
  lit: 0,
  'smooth-normals': 1,
  'flat-normals': 2,
  uv: 3,
  ao: 4,
  'edge-wear': 5,
};

interface ViewportRenderParams {
  readonly inspectMode: SculptInspectMode;
  readonly wireframe: boolean;
  readonly activeLod: number;
  readonly provinceId: string;
  readonly starClass: StarClass;
  readonly dayFrac: number;
  readonly condition: Condition;
  readonly reliefStrength: number;
  readonly blueprintFrontOpacity: number;
  readonly blueprintSideOpacity: number;
}

export class SculptGpuViewport {
  readonly gpu: Gpu;
  readonly canvas: HTMLCanvasElement;
  readonly context: GPUCanvasContext;
  readonly swapFormat: GPUTextureFormat;
  readonly adapterLabel: string;

  readonly #pipes: SculptPipelines;
  readonly #meshUniformBuf: GPUBuffer;
  readonly #wireUniformBuf: GPUBuffer;
  readonly #gridUniformBuf: GPUBuffer;
  readonly #planeFrontUniformBuf: GPUBuffer;
  readonly #planeSideUniformBuf: GPUBuffer;
  readonly #sampler: GPUSampler;

  #meshBindGroup: GPUBindGroup;
  readonly #wireBindGroup: GPUBindGroup;
  readonly #gridBindGroup: GPUBindGroup;
  #planeFrontBindGroup: GPUBindGroup;
  #planeSideBindGroup: GPUBindGroup;

  #reliefTex: GPUTexture;
  #blueprintFrontTex: GPUTexture;
  #blueprintSideTex: GPUTexture;

  #vertexBuf: GPUBuffer | null = null;
  #indexBuf: GPUBuffer | null = null;
  #indexFormat: GPUIndexFormat = 'uint32';
  #wireIndexBuf: GPUBuffer | null = null;
  #wireIndexCount = 0;

  readonly #gridVertexBuf: GPUBuffer;
  readonly #gridVertexCount: number;
  readonly #frontQuadBuf: GPUBuffer;
  readonly #sideQuadBuf: GPUBuffer;

  #depthTex: GPUTexture | null = null;
  #depthW = 0;
  #depthH = 0;
  #model: DecodedModel | null = null;
  #uncapturedErrors = 0;

  private constructor(gpu: Gpu, canvas: HTMLCanvasElement, context: GPUCanvasContext) {
    this.gpu = gpu;
    this.canvas = canvas;
    this.context = context;
    this.swapFormat = navigator.gpu.getPreferredCanvasFormat();
    const info = gpu.info;
    this.adapterLabel = `${info.vendor || 'unknown'} · ${info.architecture || info.description || 'webgpu'}`;

    const dev = gpu.device;
    dev.addEventListener('uncapturederror', () => {
      this.#uncapturedErrors++;
    });
    this.context.configure({ device: dev, format: this.swapFormat, alphaMode: 'opaque' });

    this.#sampler = dev.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });

    this.#reliefTex = this.#createTextureFromRgba(createNeutralReliefRgba(), 1, 1);
    this.#blueprintFrontTex = this.#createTextureFromRgba(new Uint8Array([32, 48, 72, 255]), 1, 1);
    this.#blueprintSideTex = this.#createTextureFromRgba(new Uint8Array([32, 48, 72, 255]), 1, 1);

    const makeUniform = (size: number) =>
      dev.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    this.#meshUniformBuf = makeUniform(256);
    this.#wireUniformBuf = makeUniform(80);
    this.#gridUniformBuf = makeUniform(80);
    this.#planeFrontUniformBuf = makeUniform(80);
    this.#planeSideUniformBuf = makeUniform(80);

    this.#pipes = createSculptPipelines(dev, this.swapFormat);

    this.#meshBindGroup = this.#buildMeshBindGroup();
    this.#wireBindGroup = dev.createBindGroup({
      layout: this.#pipes.lineBgl,
      entries: [{ binding: 0, resource: { buffer: this.#wireUniformBuf } }],
    });
    this.#gridBindGroup = dev.createBindGroup({
      layout: this.#pipes.lineBgl,
      entries: [{ binding: 0, resource: { buffer: this.#gridUniformBuf } }],
    });
    this.#planeFrontBindGroup = this.#buildPlaneBindGroup(
      this.#planeFrontUniformBuf,
      this.#blueprintFrontTex,
    );
    this.#planeSideBindGroup = this.#buildPlaneBindGroup(
      this.#planeSideUniformBuf,
      this.#blueprintSideTex,
    );

    const gridData = buildReferenceGridVertices(6, 0.5);
    this.#gridVertexCount = gridData.length / 6;
    this.#gridVertexBuf = dev.createBuffer({
      size: gridData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(this.#gridVertexBuf, 0, gridData);

    this.#frontQuadBuf = dev.createBuffer({
      size: 6 * 5 * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.#sideQuadBuf = dev.createBuffer({
      size: 6 * 5 * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(canvas: HTMLCanvasElement): Promise<SculptGpuViewport> {
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU canvas context unavailable');
    const gpu = await createGpu();
    return new SculptGpuViewport(gpu, canvas, context);
  }

  get uncapturedErrors(): number {
    return this.#uncapturedErrors;
  }

  setModel(model: DecodedModel, edgeIndices: Uint32Array): void {
    const dev = this.gpu.device;
    this.#model = model;
    this.#vertexBuf?.destroy();
    this.#indexBuf?.destroy();
    this.#wireIndexBuf?.destroy();

    const interleaved = interleaveDecodedModelVertices(model);
    this.#vertexBuf = dev.createBuffer({
      size: Math.max(24, interleaved.byteLength),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(this.#vertexBuf, 0, interleaved);

    this.#indexFormat = model.indices instanceof Uint16Array ? 'uint16' : 'uint32';
    const rawIdx = new Uint8Array(
      model.indices.buffer,
      model.indices.byteOffset,
      model.indices.byteLength,
    );
    const alignedIdxSize = (rawIdx.byteLength + 3) & ~3;
    const idxCopy = new Uint8Array(alignedIdxSize);
    idxCopy.set(rawIdx);
    this.#indexBuf = dev.createBuffer({
      size: Math.max(4, alignedIdxSize),
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(this.#indexBuf, 0, idxCopy);

    this.#wireIndexCount = edgeIndices.length;
    this.#wireIndexBuf = dev.createBuffer({
      size: Math.max(4, edgeIndices.byteLength),
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(this.#wireIndexBuf, 0, edgeIndices);

    const quads = buildBlueprintQuads(model);
    dev.queue.writeBuffer(this.#frontQuadBuf, 0, quads.frontQuad);
    dev.queue.writeBuffer(this.#sideQuadBuf, 0, quads.sideQuad);
  }

  setReliefTexture(rgba: Uint8Array, width: number, height: number): void {
    this.#reliefTex.destroy();
    this.#reliefTex = this.#createTextureFromRgba(rgba, width, height);
    this.#meshBindGroup = this.#buildMeshBindGroup();
  }

  setBlueprintTexture(
    plane: 'front' | 'side',
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
  ): void {
    const tex = this.#createTextureFromRgba(rgba, width, height);
    if (plane === 'front') {
      this.#blueprintFrontTex.destroy();
      this.#blueprintFrontTex = tex;
      this.#planeFrontBindGroup = this.#buildPlaneBindGroup(this.#planeFrontUniformBuf, tex);
    } else {
      this.#blueprintSideTex.destroy();
      this.#blueprintSideTex = tex;
      this.#planeSideBindGroup = this.#buildPlaneBindGroup(this.#planeSideUniformBuf, tex);
    }
  }

  renderFrame(cam: SculptCameraState, params: ViewportRenderParams): void {
    const w = Math.max(1, this.canvas.width);
    const h = Math.max(1, this.canvas.height);
    const depthTex = this.#ensureDepth(w, h);
    const tex = this.context.getCurrentTexture();
    const encoder = this.gpu.device.createCommandEncoder();
    this.#encodeIntoTarget(
      encoder,
      tex.createView(),
      depthTex.createView(),
      w,
      h,
      cam,
      params,
      false,
    );
    this.gpu.device.queue.submit([encoder.finish()]);
  }

  async captureViewToCanvas(
    width: number,
    height: number,
    cam: SculptCameraState,
    params: ViewportRenderParams,
  ): Promise<HTMLCanvasElement> {
    const dev = this.gpu.device;
    const colorTex = dev.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = dev.createTexture({
      size: [width, height],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const bytesPerRow = (width * 4 + 255) & ~255;
    const readBuf = dev.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    try {
      const encoder = dev.createCommandEncoder();
      this.#encodeIntoTarget(
        encoder,
        colorTex.createView(),
        depthTex.createView(),
        width,
        height,
        cam,
        params,
        true,
      );
      encoder.copyTextureToBuffer({ texture: colorTex }, { buffer: readBuf, bytesPerRow }, [
        width,
        height,
      ]);
      dev.queue.submit([encoder.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const mapped = new Uint8Array(readBuf.getMappedRange());
      const out = document.createElement('canvas');
      out.width = width;
      out.height = height;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('2D context unavailable for WebGPU capture');
      const imgData = ctx.createImageData(width, height);
      for (let row = 0; row < height; row++) {
        const srcStart = row * bytesPerRow;
        imgData.data.set(mapped.subarray(srcStart, srcStart + width * 4), row * width * 4);
      }
      readBuf.unmap();
      ctx.putImageData(imgData, 0, 0);
      return out;
    } finally {
      colorTex.destroy();
      depthTex.destroy();
      readBuf.destroy();
    }
  }

  #createTextureFromRgba(
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
  ): GPUTexture {
    const dev = this.gpu.device;
    const tex = dev.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const copy = new Uint8Array(width * height * 4);
    copy.set(rgba.subarray(0, copy.byteLength));
    dev.queue.writeTexture({ texture: tex }, copy, { bytesPerRow: width * 4 }, [width, height]);
    return tex;
  }

  #buildMeshBindGroup(): GPUBindGroup {
    return this.gpu.device.createBindGroup({
      layout: this.#pipes.meshBgl,
      entries: [
        { binding: 0, resource: { buffer: this.#meshUniformBuf } },
        { binding: 1, resource: this.#sampler },
        { binding: 2, resource: this.#reliefTex.createView() },
      ],
    });
  }

  #buildPlaneBindGroup(uniformBuf: GPUBuffer, tex: GPUTexture): GPUBindGroup {
    return this.gpu.device.createBindGroup({
      layout: this.#pipes.planeBgl,
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: this.#sampler },
        { binding: 2, resource: tex.createView() },
      ],
    });
  }

  #ensureDepth(w: number, h: number): GPUTexture {
    if (this.#depthTex && this.#depthW === w && this.#depthH === h) return this.#depthTex;
    this.#depthTex?.destroy();
    this.#depthW = w;
    this.#depthH = h;
    this.#depthTex = this.gpu.device.createTexture({
      size: [w, h],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    return this.#depthTex;
  }

  #encodeIntoTarget(
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    depthView: GPUTextureView,
    w: number,
    h: number,
    cam: SculptCameraState,
    params: ViewportRenderParams,
    offscreen: boolean,
  ): void {
    const dev = this.gpu.device;
    const vp = buildViewProjMatrix(cam, w / Math.max(1, h));
    const basis = computeCameraBasis(cam);
    const pal = buildSculptProvincePalette(params.provinceId);
    const light = computeSunLightUniforms(params.starClass, params.dayFrac, params.condition);

    const meshU = new Float32Array(64);
    meshU.set(vp, 0);
    meshU.set(
      [basis.eye[0], basis.eye[1], basis.eye[2], INSPECT_MODE_INDEX[params.inspectMode]],
      16,
    );
    meshU.set([light.sunDir[0], light.sunDir[1], light.sunDir[2], light.wearAmount], 20);
    meshU.set([light.sunRgb[0], light.sunRgb[1], light.sunRgb[2], params.reliefStrength], 24);
    meshU.set([pal.dustRgb[0], pal.dustRgb[1], pal.dustRgb[2], pal.dustAmount], 28);
    meshU.set([pal.coverRgb[0], pal.coverRgb[1], pal.coverRgb[2], pal.coverPeak], 32);
    for (let s = 0; s < 8; s++) {
      meshU.set(pal.slots[s] ?? [0.5, 0.5, 0.5, 0.5], 36 + s * 4);
    }
    dev.queue.writeBuffer(this.#meshUniformBuf, 0, meshU);

    const writeMatColor = (buf: GPUBuffer, c: readonly [number, number, number, number]) => {
      const u = new Float32Array(20);
      u.set(vp, 0);
      u.set(c, 16);
      dev.queue.writeBuffer(buf, 0, u);
    };
    writeMatColor(this.#wireUniformBuf, [0.45, 0.85, 1.0, 0.72]);
    writeMatColor(this.#gridUniformBuf, [0.24, 0.31, 0.42, 0.5]);
    writeMatColor(this.#planeFrontUniformBuf, [
      Math.max(0, Math.min(1, params.blueprintFrontOpacity)),
      0,
      0,
      0,
    ]);
    writeMatColor(this.#planeSideUniformBuf, [
      Math.max(0, Math.min(1, params.blueprintSideOpacity)),
      0,
      0,
      0,
    ]);

    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: colorView,
          clearValue: { r: 0.045, g: 0.062, b: 0.09, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    const wirePipe = offscreen ? this.#pipes.wireOffscreen : this.#pipes.wireSwap;
    const meshPipe = offscreen ? this.#pipes.meshOffscreen : this.#pipes.meshSwap;
    const planePipe = offscreen ? this.#pipes.planeOffscreen : this.#pipes.planeSwap;

    pass.setPipeline(wirePipe);
    pass.setBindGroup(0, this.#gridBindGroup);
    pass.setVertexBuffer(0, this.#gridVertexBuf);
    pass.draw(this.#gridVertexCount);

    if (params.blueprintFrontOpacity > 0.01) {
      pass.setPipeline(planePipe);
      pass.setBindGroup(0, this.#planeFrontBindGroup);
      pass.setVertexBuffer(0, this.#frontQuadBuf);
      pass.draw(6);
    }
    if (params.blueprintSideOpacity > 0.01) {
      pass.setPipeline(planePipe);
      pass.setBindGroup(0, this.#planeSideBindGroup);
      pass.setVertexBuffer(0, this.#sideQuadBuf);
      pass.draw(6);
    }

    if (this.#model && this.#vertexBuf && this.#indexBuf) {
      const lod =
        this.#model.lods[Math.max(0, Math.min(this.#model.lods.length - 1, params.activeLod))];
      const firstIndex = lod?.firstIndex ?? 0;
      const indexCount = lod?.indexCount ?? this.#model.indices.length;

      pass.setPipeline(meshPipe);
      pass.setBindGroup(0, this.#meshBindGroup);
      pass.setVertexBuffer(0, this.#vertexBuf);
      pass.setIndexBuffer(this.#indexBuf, this.#indexFormat);
      pass.drawIndexed(indexCount, 1, firstIndex, 0, 0);

      if (params.wireframe && this.#wireIndexBuf && this.#wireIndexCount > 0) {
        pass.setPipeline(wirePipe);
        pass.setBindGroup(0, this.#wireBindGroup);
        pass.setVertexBuffer(0, this.#vertexBuf);
        pass.setIndexBuffer(this.#wireIndexBuf, 'uint32');
        pass.drawIndexed(this.#wireIndexCount);
      }
    }

    pass.end();
  }
}
