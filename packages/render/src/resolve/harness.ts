// Runs the resolve pass by itself over the test scene (test-scene.ts): what the frame
// loop will do for it once render-hifi-integration is in, in miniature. Used by the
// workbench (workbench.ts) and the browser tests.
//
// Each frame it draws the scene at the internal resolution with this frame's jitter,
// fills the frame uniforms the way core's contract says (jittered viewProj, jitter-free
// prevViewProj with the camera's movement folded in, jitter, sizes), hands the pass a
// frame context with `targets`, and swaps the two history textures.
import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type FrameTargets,
  RENDER_TARGETS,
  type RingSpec,
  renderTargetExtent,
} from '@arcward/core';
import { debugRing } from '../debug/ring.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { applyJitter, jitterNdc } from './jitter.ts';
import { type ResolveOptions, ResolvePass } from './pass.ts';
import { MOTION_UNWRITTEN } from './reproject.ts';
import { MOVER_RADIUS_M, moverPosition, TEST_SCENE_WGSL } from './test-scene.ts';

export interface HarnessCamera {
  /** Position in the scene, metres: x forward at yaw 0, y to the right, z up. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

/** Which pixels get a motion vector: none, all, or only the moving ball. */
export type MotionMode = 'none' | 'all' | 'mover';

export interface HarnessOptions {
  outputWidth: number;
  outputHeight: number;
  /** Internal resolution as a fraction of the output, per axis. Default 1. */
  scale?: number;
  /** Options for the resolve pass. */
  resolve?: ResolveOptions;
  /** Default 'mover': static things reproject from depth, the ball has vectors. */
  motion?: MotionMode;
  /** Jitter the projection. Default true. */
  jitter?: boolean;
}

/** An image read back from the GPU: linear RGBA floats, row by row. */
export interface HarnessImage {
  width: number;
  height: number;
  data: Float32Array;
}

/** IEEE half float (as in rgba16float) to a number. */
export function halfToFloat(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac ? Number.NaN : sign * Number.POSITIVE_INFINITY;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

const SCENE_FLOATS = 20;
const MOTION_INDEX: Record<MotionMode, number> = { none: 0, all: 1, mover: 2 };

interface SceneTargets {
  width: number;
  height: number;
  color: GPUTexture;
  depth: GPUTexture;
  motion: GPUTexture;
  colorView: GPUTextureView;
  depthView: GPUTextureView;
  motionView: GPUTextureView;
  desc: GPURenderPassDescriptor;
}

function makeSceneTargets(
  device: GPUDevice,
  width: number,
  height: number,
  label: string,
): SceneTargets {
  const texRenderAttachment =
    typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
  const texBinding =
    typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
  const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
  const usage = texRenderAttachment | texBinding;
  const color = device.createTexture({
    label: `${label} colour`,
    size: { width, height },
    format: 'rgba16float',
    usage: usage | texCopySrc,
  });
  const depth = device.createTexture({
    label: `${label} depth`,
    size: { width, height },
    format: 'depth32float',
    usage,
  });
  const motion = device.createTexture({
    label: `${label} motion`,
    size: { width, height },
    format: RENDER_TARGETS.motion.format,
    usage,
  });
  const colorView = color.createView();
  const depthView = depth.createView();
  const motionView = motion.createView();
  return {
    width,
    height,
    color,
    depth,
    motion,
    colorView,
    depthView,
    motionView,
    desc: {
      label,
      colorAttachments: [
        {
          view: colorView,
          loadOp: 'clear',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: 'store',
        },
        {
          view: motionView,
          loadOp: 'clear',
          clearValue: { r: MOTION_UNWRITTEN, g: MOTION_UNWRITTEN, b: 0, a: 0 },
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    },
  };
}

function destroySceneTargets(t: SceneTargets | null): void {
  t?.color.destroy();
  t?.depth.destroy();
  t?.motion.destroy();
}

export class ResolveHarness {
  readonly device: GPUDevice;
  readonly pass: ResolvePass;
  readonly camera: HarnessCamera = { x: 0, y: 0, z: 1.7, yaw: 0.12, pitch: -0.06, fovRad: 1.1 };
  motion: MotionMode;
  jitter: boolean;
  /** Frames drawn. */
  frames = 0;
  outputWidth: number;
  outputHeight: number;

  #scale: number;
  #scene: SceneTargets | null = null;
  #reference: SceneTargets | null = null;
  #history: [GPUTexture, GPUTexture] | null = null;
  #historyViews: [GPUTextureView, GPUTextureView] | null = null;
  readonly #pipeline: GPURenderPipeline;
  readonly #frameBuffer: GPUBuffer;
  readonly #sceneBuffer: GPUBuffer;
  readonly #refFrameBuffer: GPUBuffer;
  readonly #refSceneBuffer: GPUBuffer;
  readonly #group: GPUBindGroup;
  readonly #refGroup: GPUBindGroup;
  readonly #frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
  readonly #sceneData = new Float32Array(SCENE_FLOATS);
  readonly #vp = mat4();
  readonly #vpJittered = mat4();
  readonly #inv = mat4();
  readonly #prevVp = mat4();
  readonly #prevCam = { x: 0, y: 0, z: 0, valid: false };
  readonly #jitterNow: [number, number] = [0, 0];
  readonly #jitterLast: [number, number] = [0, 0];
  readonly #mover: [number, number, number] = [0, 0, 0];
  readonly #moverPrev: [number, number, number] = [0, 0, 0];
  #moverValid = false;
  readonly #targets: FrameTargets & { historyWriteTexture?: GPUTexture };
  readonly #ctx: FrameContext;

  private constructor(
    device: GPUDevice,
    pipeline: GPURenderPipeline,
    layout: GPUBindGroupLayout,
    o: HarnessOptions,
  ) {
    this.device = device;
    this.#pipeline = pipeline;
    this.pass = new ResolvePass(o.resolve);
    this.motion = o.motion ?? 'mover';
    this.jitter = o.jitter ?? true;
    this.outputWidth = Number.isFinite(o.outputWidth) ? Math.max(1, Math.round(o.outputWidth)) : 1;
    this.outputHeight = Number.isFinite(o.outputHeight)
      ? Math.max(1, Math.round(o.outputHeight))
      : 1;
    this.#scale = o.scale !== undefined && Number.isFinite(o.scale) && o.scale > 0 ? o.scale : 1;
    const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const uniform = (label: string, size: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: bufUniform | bufCopyDst });
    this.#frameBuffer = uniform('harness frame uniforms', FRAME_UNIFORMS_BYTES);
    this.#sceneBuffer = uniform('harness scene', SCENE_FLOATS * 4);
    this.#refFrameBuffer = uniform('harness reference frame uniforms', FRAME_UNIFORMS_BYTES);
    this.#refSceneBuffer = uniform('harness reference scene', SCENE_FLOATS * 4);
    const group = (frame: GPUBuffer, scene: GPUBuffer): GPUBindGroup =>
      device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: frame } },
          { binding: 1, resource: { buffer: scene } },
        ],
      });
    this.#group = group(this.#frameBuffer, this.#sceneBuffer);
    this.#refGroup = group(this.#refFrameBuffer, this.#refSceneBuffer);
    this.#targets = {
      views: {},
      internalWidth: 1,
      internalHeight: 1,
      outputWidth: this.outputWidth,
      outputHeight: this.outputHeight,
    };
    // The pass reads only the fields set here and in `frame`; the rest of FrameContext
    // (view, ring, origin) belongs to passes that draw the world.
    this.#ctx = {
      device,
      frameUniforms: this.#frameBuffer,
      quality: 'high',
      timeS: 0,
      width: 1,
      height: 1,
      targets: this.#targets,
    } as unknown as FrameContext;
  }

  static async create(device: GPUDevice, o: HarnessOptions): Promise<ResolveHarness> {
    const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
    const layout = device.createBindGroupLayout({
      label: 'resolve test scene',
      entries: [
        { binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageFragment, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({
      label: 'resolve test scene',
      code: `${FRAME_UNIFORMS_WGSL}\n${TEST_SCENE_WGSL}`,
    });
    const pipeline = await device.createRenderPipelineAsync({
      label: 'resolve test scene',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: 'rgba16float' }, { format: RENDER_TARGETS.motion.format }],
      },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
      primitive: { topology: 'triangle-list' },
    });
    const h = new ResolveHarness(device, pipeline, layout, o);
    await h.pass.init(device, debugRing() as RingSpec);
    h.#allocate();
    return h;
  }

  get scale(): number {
    return this.#scale;
  }

  get internalWidth(): number {
    return renderTargetExtent(this.outputWidth, this.#scale);
  }

  get internalHeight(): number {
    return renderTargetExtent(this.outputHeight, this.#scale);
  }

  /** Changes the internal resolution. The history is at the output size and is kept. */
  setScale(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0 || scale === this.#scale) return;
    this.#scale = scale;
    destroySceneTargets(this.#scene);
    this.#scene = null;
    this.#allocate();
  }

  /** Changes the output size. The history is recreated (and so starts empty). */
  resize(outputWidth: number, outputHeight: number): void {
    if (!Number.isFinite(outputWidth) || !Number.isFinite(outputHeight)) return;
    const w = Math.max(1, Math.round(outputWidth));
    const h = Math.max(1, Math.round(outputHeight));
    if (w === this.outputWidth && h === this.outputHeight) return;
    this.outputWidth = w;
    this.outputHeight = h;
    this.#release();
    this.#allocate();
  }

  /** The camera jumped: forget where it was, and drop the history. */
  cut(): void {
    this.#prevCam.valid = false;
    this.#moverValid = false;
    this.pass.resetHistory();
  }

  /**
   * Draws the scene and resolves it. Returns the resolved image (rgba16float, output
   * size): this frame's history texture.
   */
  frame(encoder: GPUCommandEncoder, timeS: number): GPUTextureView {
    const scene = this.#scene as SceneTargets;
    const views = this.#historyViews as [GPUTextureView, GPUTextureView];
    const cam = this.camera;
    const iw = scene.width;
    const ih = scene.height;

    // Matrices, as core's contract has them.
    viewProjection(cam.yaw, cam.pitch, cam.fovRad, iw / ih, this.#vp);
    this.#jitterLast[0] = this.#jitterNow[0];
    this.#jitterLast[1] = this.#jitterNow[1];
    if (this.jitter) jitterNdc(this.frames, iw, ih, this.#jitterNow);
    else this.#jitterNow[0] = this.#jitterNow[1] = 0;
    applyJitter(this.#vp, this.#jitterNow[0], this.#jitterNow[1], this.#vpJittered);
    invert(this.#vpJittered, this.#inv);
    const prev = this.#prevCam;
    if (!prev.valid) {
      this.#prevVp.set(this.#vp);
      prev.x = cam.x;
      prev.y = cam.y;
      prev.z = cam.z;
    }
    moverPosition(timeS, this.#mover);
    if (!this.#moverValid) {
      this.#moverPrev[0] = this.#mover[0];
      this.#moverPrev[1] = this.#mover[1];
      this.#moverPrev[2] = this.#mover[2];
    }
    this.#writeFrame(
      this.#frameData,
      this.#vpJittered,
      this.#inv,
      iw,
      ih,
      cam.x - prev.x,
      cam.y - prev.y,
      cam.z - prev.z,
    );
    this.device.queue.writeBuffer(this.#frameBuffer, 0, this.#frameData);
    this.#writeScene(timeS, MOTION_INDEX[this.motion], 1, iw, ih);
    this.device.queue.writeBuffer(this.#sceneBuffer, 0, this.#sceneData);

    const pass = encoder.beginRenderPass(scene.desc);
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#group);
    pass.draw(3);
    pass.end();

    // What the frame loop will put on the context.
    const write = this.frames % 2;
    const t = this.#targets;
    const history = this.#history as [GPUTexture, GPUTexture];
    t.views.history = views[1 - write];
    if (this.motion === 'none') delete t.views.motion;
    else t.views.motion = scene.motionView;
    t.historyWrite = views[write];
    t.historyWriteTexture = history[write];
    t.internalWidth = iw;
    t.internalHeight = ih;
    t.outputWidth = this.outputWidth;
    t.outputHeight = this.outputHeight;
    const ctx = this.#ctx;
    ctx.encoder = encoder;
    ctx.colorView = scene.colorView;
    ctx.depthView = scene.depthView;
    ctx.width = iw;
    ctx.height = ih;
    ctx.timeS = timeS;
    this.pass.encode(ctx);

    // This frame becomes "last frame".
    this.#prevVp.set(this.#vp);
    prev.x = cam.x;
    prev.y = cam.y;
    prev.z = cam.z;
    prev.valid = true;
    this.#moverPrev[0] = this.#mover[0];
    this.#moverPrev[1] = this.#mover[1];
    this.#moverPrev[2] = this.#mover[2];
    this.#moverValid = true;
    this.frames++;
    return views[write] as GPUTextureView;
  }

  /**
   * Draws the reference: the scene as it is now, at the output resolution, with
   * `samplesPerSide` squared samples per pixel and no jitter. Returns it (rgba16float).
   * Call after `frame` for the same time.
   */
  reference(encoder: GPUCommandEncoder, timeS: number, samplesPerSide = 6): GPUTextureView {
    const ref = this.#reference as SceneTargets;
    const cam = this.camera;
    const vp = viewProjection(cam.yaw, cam.pitch, cam.fovRad, ref.width / ref.height, mat4());
    const inv = mat4();
    invert(vp, inv);
    const data = new Float32Array(FRAME_UNIFORM_FLOATS);
    const jn0 = this.#jitterNow[0];
    const jn1 = this.#jitterNow[1];
    this.#jitterNow[0] = this.#jitterNow[1] = 0;
    this.#writeFrame(data, vp, inv, ref.width, ref.height, 0, 0, 0);
    this.#jitterNow[0] = jn0;
    this.#jitterNow[1] = jn1;
    this.device.queue.writeBuffer(this.#refFrameBuffer, 0, data);
    moverPosition(timeS, this.#mover);
    this.#writeScene(timeS, 0, Math.max(2, samplesPerSide), ref.width, ref.height);
    this.device.queue.writeBuffer(this.#refSceneBuffer, 0, this.#sceneData);
    const pass = encoder.beginRenderPass(ref.desc);
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#refGroup);
    pass.draw(3);
    pass.end();
    return ref.colorView;
  }

  /**
   * Reads an image back as linear RGBA floats, row by row: the last resolved frame, the
   * last reference, or the last scene colour before the resolve. For tests and
   * measurements, not per frame.
   */
  async read(which: 'resolved' | 'reference' | 'scene'): Promise<HarnessImage> {
    let texture: GPUTexture;
    if (which === 'resolved') {
      // `frames` was incremented after the frame that wrote it.
      texture = (this.#history as [GPUTexture, GPUTexture])[(this.frames + 1) % 2] as GPUTexture;
    } else if (which === 'reference') {
      texture = (this.#reference as SceneTargets).color;
    } else {
      texture = (this.#scene as SceneTargets).color;
    }
    const { width, height } = texture;
    const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufMapRead = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
    const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
    const buffer = this.device.createBuffer({
      size: bytesPerRow * height,
      usage: bufCopyDst | bufMapRead,
    });
    let mapped = false;
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width, height });
      this.device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(mapRead);
      mapped = true;
      const src = new Uint16Array(buffer.getMappedRange());
      const data = new Float32Array(width * height * 4);
      const rowWords = bytesPerRow / 2;
      for (let y = 0; y < height; y++) {
        for (let i = 0; i < width * 4; i++) {
          data[y * width * 4 + i] = halfToFloat(src[y * rowWords + i] as number);
        }
      }
      return { width, height, data };
    } finally {
      if (mapped) {
        try {
          buffer.unmap();
        } catch {
          // Device may already be lost.
        }
      }
      buffer.destroy();
    }
  }

  /** The frame uniform buffer of the last frame (for a tone map that reads exposure from it). */
  get frameUniforms(): GPUBuffer {
    return this.#frameBuffer;
  }

  /** This frame's scene colour before the resolve (internal size), for debug views. */
  get sceneColorView(): GPUTextureView {
    return (this.#scene as SceneTargets).colorView;
  }

  destroy(): void {
    this.pass.destroy();
    this.#release();
    this.#frameBuffer.destroy();
    this.#sceneBuffer.destroy();
    this.#refFrameBuffer.destroy();
    this.#refSceneBuffer.destroy();
  }

  #writeFrame(
    out: Float32Array,
    viewProj: ArrayLike<number>,
    invViewProj: ArrayLike<number>,
    width: number,
    height: number,
    movedX: number,
    movedY: number,
    movedZ: number,
  ): void {
    const O = FRAME_UNIFORM_OFFSETS;
    out.fill(0);
    out.set(viewProj as Float64Array, O.viewProj);
    out.set(invViewProj as Float64Array, O.invViewProj);
    out[O.viewport] = width;
    out[O.viewport + 1] = height;
    out[O.viewport + 2] = 1 / width;
    out[O.viewport + 3] = 1 / height;
    out[O.time + 3] = 1; // exposure
    // prevViewProj: a position relative to this frame's camera, to last frame's clip
    // space. Relative to last frame's camera the point is `moved` further on.
    const p = this.#prevVp;
    for (let i = 0; i < 12; i++) out[O.prevViewProj + i] = p[i] as number;
    for (let r = 0; r < 4; r++) {
      out[O.prevViewProj + 12 + r] =
        (p[r] as number) * movedX +
        (p[4 + r] as number) * movedY +
        (p[8 + r] as number) * movedZ +
        (p[12 + r] as number);
    }
    for (let i = 0; i < 16; i += 5) out[O.cloudShadow + i] = 1;
    out[O.jitter] = this.#jitterNow[0];
    out[O.jitter + 1] = this.#jitterNow[1];
    out[O.jitter + 2] = this.#jitterLast[0];
    out[O.jitter + 3] = this.#jitterLast[1];
    out[O.internalSize] = width;
    out[O.internalSize + 1] = height;
    out[O.internalSize + 2] = 1 / width;
    out[O.internalSize + 3] = 1 / height;
    out[O.outputSize] = this.outputWidth;
    out[O.outputSize + 1] = this.outputHeight;
    out[O.outputSize + 2] = 1 / this.outputWidth;
    out[O.outputSize + 3] = 1 / this.outputHeight;
    out[O.exposure] = 1;
    out[O.exposure + 1] = 1;
    out.fill(1, O.artDials, O.artDials + 4);
  }

  #writeScene(timeS: number, motion: number, samples: number, width: number, height: number): void {
    const s = this.#sceneData;
    const cam = this.camera;
    s[0] = cam.x;
    s[1] = cam.y;
    s[2] = cam.z;
    s[3] = timeS;
    s[4] = this.#mover[0];
    s[5] = this.#mover[1];
    s[6] = this.#mover[2];
    s[7] = MOVER_RADIUS_M;
    s[8] = this.#moverPrev[0];
    s[9] = this.#moverPrev[1];
    s[10] = this.#moverPrev[2];
    s[11] = 0;
    s[12] = motion;
    s[13] = samples;
    s[14] = width;
    s[15] = height;
    // The angle of one output pixel, the same for the scene and the reference.
    s[16] = cam.fovRad / this.outputHeight;
  }

  #allocate(): void {
    const device = this.device;
    if (!this.#scene) {
      this.#scene = makeSceneTargets(
        device,
        this.internalWidth,
        this.internalHeight,
        'harness scene',
      );
    }
    if (!this.#reference) {
      this.#reference = makeSceneTargets(
        device,
        this.outputWidth,
        this.outputHeight,
        'harness reference',
      );
    }
    if (!this.#history) {
      const texRenderAttachment =
        typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
      const texBinding =
        typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
      const texStorage =
        typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
      const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
      const histUsage = texRenderAttachment | texBinding | texStorage | texCopySrc;
      const make = (i: number): GPUTexture =>
        device.createTexture({
          label: `harness history ${i}`,
          size: { width: this.outputWidth, height: this.outputHeight },
          format: RENDER_TARGETS.history.format,
          usage: histUsage,
        });
      this.#history = [make(0), make(1)];
      this.#historyViews = [this.#history[0].createView(), this.#history[1].createView()];
    }
  }

  #release(): void {
    destroySceneTargets(this.#scene);
    destroySceneTargets(this.#reference);
    this.#scene = null;
    this.#reference = null;
    this.#history?.[0].destroy();
    this.#history?.[1].destroy();
    this.#history = null;
    this.#historyViews = null;
    this.#targets.historyWriteTexture = undefined;
  }
}
