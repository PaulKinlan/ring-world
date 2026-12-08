// The renderer: device, targets, uniforms, passes and one frame of work. The worker entry
// (worker.ts) drives it with requestAnimationFrame; tests and benches call `frame()`.
//
// Per frame, in order: read the view and input snapshots, interpolate and predict look,
// move the floating origin, write the frame uniforms, clear the targets, encode the passes
// in `order`, tone map to the canvas, run post-tone-map hooks, submit. Code on this path
// allocates nothing of its own; the WebGPU calls that must return new objects (command
// encoder, the canvas texture and its view, the command buffer) are the only exceptions.
import {
  emptyInputState,
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  frameMetric,
  type InputState,
  type Quality,
  type RenderPass,
  type RingSpec,
  readInput,
  readView,
  renderPhaseMetric,
  SIM_TICK_MS,
  type SnapshotViews,
  type ViewState,
} from '@arcward/core';
import { gpuErrorScope, type Hist, nowEpoch, obs } from '@arcward/obs';
import { createGpu, type Gpu, NoWebGpuError } from '../device/device.ts';
import { GpuTimer, MAX_SEGMENTS } from '../device/gpu-timer.ts';
import { CanvasOutput, type Output, TextureOutput } from './output.ts';
import { discoverPasses, enabledPasses, type PassEntry } from './passes.ts';
import { SceneTargets } from './targets.ts';
import { type PostToneMapHook, ToneMap } from './tonemap.ts';
import { FrameUniformWriter, type UniformInputs } from './uniforms.ts';
import { emptyOrigin, interpolateView, tickAlpha, updateOrigin } from './view.ts';

/** Device losses recovered per session before giving up (plan section 8). */
export const MAX_RECOVERIES = 3;

/** What the renderer reads snapshots through: @arcward/transport's SnapshotReader fits. */
export interface SnapshotSource {
  read<S>(fn: (v: SnapshotViews, out: S) => boolean, out: S): boolean;
  sequence(): number;
}

export interface RendererOptions {
  /** Where frames are shown. Leave out to draw into a texture of `size` instead (tests, benches). */
  canvas?: OffscreenCanvas | HTMLCanvasElement;
  /** Drawing size without a canvas, device pixels. Default 640 x 360. */
  size?: { width: number; height: number };
  flags: ReadonlySet<string>;
  quality: Quality;
  /** Default: every `src/*\/pass.ts` found in this package, filtered by flags. */
  passes?: readonly PassEntry[];
  /** Let the canvas texture be copied (screenshots in tests and benches). Default false. */
  readable?: boolean;
  /** For tests: a GPU object other than navigator.gpu. */
  gpu?: GPU;
  view?: SnapshotSource | null;
  input?: SnapshotSource | null;
  /** The device was lost more than MAX_RECOVERIES times, or never came up. */
  onFatal?: (reason: string) => void;
  /** After each device (re)creation. */
  onDevice?: (gpu: Gpu) => void;
  /**
   * After a set of passes is created and installed: on the first ring and again after each
   * device recovery. Lets the page hand passes what they need from outside the renderer,
   * such as the worldgen job pool (issue #148).
   */
  onPasses?: (passes: readonly RenderPass[], ring: RingSpec) => void;
}

export interface RendererStats {
  frames: number;
  recoveries: number;
  rebases: number;
  /** Names of the passes running, in order. */
  passes: string[];
  lastCpuMs: number;
}

interface Hists {
  read: Hist;
  uniforms: Hist;
  encode: Hist;
  submit: Hist;
  frame: Hist;
}

export class Renderer {
  readonly stats: RendererStats = {
    frames: 0,
    recoveries: 0,
    rebases: 0,
    passes: [],
    lastCpuMs: 0,
  };
  readonly uniforms = new FrameUniformWriter();
  readonly origin = emptyOrigin();
  /** Last known good camera, after interpolation and look prediction. */
  readonly view: ViewState = emptyViewState();
  readonly #opts: RendererOptions;
  readonly #entries: readonly PassEntry[];
  readonly #targets = new SceneTargets();
  #snap: ViewState = emptyViewState();
  /** Read target: promoted to #snap only when the seqlock read succeeds. */
  #stage: ViewState = emptyViewState();
  readonly #input: InputState = emptyInputState();
  readonly #toCamera = new Float64Array(3);
  readonly #uniformInputs: UniformInputs = {
    view: this.view,
    ring: null,
    toCamera: this.#toCamera,
    width: 1,
    height: 1,
    frameIndex: 0,
    exposure: 1,
  };
  readonly #commands: GPUCommandBuffer[] = [];
  readonly #hooks: PostToneMapHook[] = [];
  readonly #hist: Hists;
  readonly #ctx: FrameContext;
  #gpu: Gpu | null = null;
  #out: Output | null = null;
  #width: number;
  #height: number;
  #format: GPUTextureFormat = 'bgra8unorm';
  #uniformBuffer: GPUBuffer | null = null;
  #toneMap: ToneMap | null = null;
  #timer: GpuTimer | null = null;
  #passes: RenderPass[] = [];
  #ring: RingSpec | null = null;
  #quality: Quality;
  #lastTick = -1;
  #tickArrivalMs = 0;
  #startMs = 0;
  #firstFrameMs = -1;
  #destroyed = false;
  #setupGen = 0;
  #encoding = false;

  constructor(opts: RendererOptions) {
    this.#opts = opts;
    this.#quality = opts.quality;
    // With a canvas, its own size until the first resize; without, `size`.
    this.#width = opts.canvas ? 0 : (opts.size?.width ?? 640);
    this.#height = opts.canvas ? 0 : (opts.size?.height ?? 360);
    this.#entries = enabledPasses(opts.passes ?? discoverPasses(), opts.flags);
    this.#hist = {
      read: obs.hist(renderPhaseMetric('read')),
      uniforms: obs.hist(renderPhaseMetric('uniforms')),
      encode: obs.hist(renderPhaseMetric('encode')),
      submit: obs.hist(renderPhaseMetric('submit')),
      frame: obs.hist(frameMetric('render')),
    };
    this.#ctx = {
      device: undefined as unknown as GPUDevice,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: undefined as unknown as GPUBuffer,
      view: this.view,
      origin: { absS: 0, u: 0, h: 0 },
      ring: undefined as unknown as RingSpec,
      timeS: 0,
      quality: opts.quality,
      width: 1,
      height: 1,
    };
  }

  /** Creates the device and everything on it. Rejects with NoWebGpuError when there is no WebGPU. */
  async start(): Promise<Gpu> {
    this.#startMs = performance.now();
    return this.#setup();
  }

  get device(): GPUDevice | null {
    return this.#gpu?.device ?? null;
  }

  /** Milliseconds from start() to the end of the first submitted frame, or -1. */
  get firstFrameMs(): number {
    return this.#firstFrameMs;
  }

  /** The canvas format the tone map writes. */
  get format(): GPUTextureFormat {
    return this.#format;
  }

  get ring(): RingSpec | null {
    return this.#ring;
  }

  setSnapshots(view: SnapshotSource | null, input: SnapshotSource | null): void {
    this.#opts.view = view;
    this.#opts.input = input;
  }

  setRing(ring: RingSpec): void {
    const first = this.#ring === null;
    this.#ring = ring;
    if (!this.#gpu) return;
    if (first) void this.#initPasses(this.#setupGen);
    // A copy: a pass that throws is removed from #passes while we go round.
    else for (const p of this.#passes.slice()) this.#guard(p, () => p.setRing(ring), 'setRing');
  }

  setQuality(q: Quality): void {
    this.#quality = q;
  }

  /** Sets the drawing buffer size from CSS pixels and device pixel ratio. */
  resize(width: number, height: number, dpr: number): void {
    const max = this.#gpu?.device.limits.maxTextureDimension2D ?? 8192;
    this.#width = Math.max(1, Math.min(max, Math.round(width * dpr)));
    this.#height = Math.max(1, Math.min(max, Math.round(height * dpr)));
    this.#out?.resize(this.#width, this.#height);
  }

  /** Adds a hook that runs on the canvas after the tone map. Returns its remover. */
  addPostToneMapHook(hook: PostToneMapHook): () => void {
    this.#hooks.push(hook);
    return () => {
      const i = this.#hooks.indexOf(hook);
      if (i >= 0) this.#hooks.splice(i, 1);
    };
  }

  /** Renders one frame. `nowMs` is this thread's performance.now() (the rAF time). */
  frame(nowMs: number = performance.now()): void {
    const gpu = this.#gpu;
    const out = this.#out;
    const uniforms = this.#uniformBuffer;
    const toneMap = this.#toneMap;
    const timer = this.#timer;
    if (!gpu || !out || !uniforms || !toneMap || !timer || this.#encoding) return;
    const device = gpu.device;
    const h = this.#hist;
    obs.frame();
    const t0 = performance.now();

    // 1. Snapshots.
    const view = this.#opts.view;
    if (view?.read(readView, this.#stage)) {
      const s = this.#snap;
      this.#snap = this.#stage;
      this.#stage = s;
      if (this.#snap.tick !== this.#lastTick) {
        this.#lastTick = this.#snap.tick;
        this.#tickArrivalMs = nowMs;
      }
    }
    const input = this.#opts.input;
    const haveInput = !!input && input.sequence() !== 0 && input.read(readInput, this.#input);
    const t1 = performance.now();

    // 2. Camera, origin, uniforms.
    const ring = this.#ring;
    const width = out.width;
    const height = out.height;
    if (ring) {
      // Sim stamps ticks in epoch ms (core view-snapshot.ts); fall back to when this thread
      // first saw the tick if the stamp is missing.
      const epoch = nowEpoch();
      const stamped = Math.abs(epoch - this.#snap.tickTimeMs) < 1000;
      const alpha = stamped
        ? tickAlpha(epoch, this.#snap.tickTimeMs, SIM_TICK_MS)
        : tickAlpha(nowMs, this.#tickArrivalMs, SIM_TICK_MS);
      interpolateView(this.#snap, this.#input, haveInput, alpha, ring.circumferenceM, this.view);
      if (updateOrigin(this.origin, this.view, ring.circumferenceM, this.#toCamera)) {
        this.stats.rebases++;
        obs.count('render.rebase', 1);
      }
    } else {
      interpolateView(this.#snap, this.#input, haveInput, 1, 1 << 30, this.view);
      this.#toCamera.fill(0);
    }
    const ui = this.#uniformInputs;
    ui.ring = ring;
    ui.width = width;
    ui.height = height;
    ui.frameIndex = this.stats.frames;
    const data = this.uniforms.write(ui);
    device.queue.writeBuffer(uniforms, 0, data.buffer, data.byteOffset, FRAME_UNIFORMS_BYTES);
    const t2 = performance.now();

    // 3. Encode.
    this.#targets.ensure(device, width, height);
    const targets = this.#targets;
    const ctx = this.#ctx;
    ctx.device = device;
    ctx.colorView = targets.colorView as GPUTextureView;
    ctx.depthView = targets.depthView as GPUTextureView;
    ctx.frameUniforms = uniforms;
    ctx.origin.absS = this.origin.ts0 * 64 + this.origin.s;
    ctx.origin.u = this.origin.u;
    ctx.origin.h = this.origin.h;
    ctx.timeS = this.view.timeS;
    ctx.quality = this.#quality;
    ctx.width = width;
    ctx.height = height;
    this.#encoding = true;
    let encoder: GPUCommandEncoder;
    try {
      encoder = device.createCommandEncoder();
      const passEncoder = timer.begin(encoder);
      ctx.encoder = passEncoder;
      encoder.beginRenderPass(targets.clear).end();
      if (ring) {
        ctx.ring = ring;
        const passes = this.#passes;
        for (let i = 0; i < passes.length; i++) {
          const p = passes[i] as RenderPass;
          timer.beginSegment(i);
          try {
            p.encode(ctx);
          } catch (e) {
            // The encoder may be locked inside the pass's render pass, and the pass's
            // resources are referenced: abandon this frame unsubmitted, drop the pass.
            timer.abort();
            this.#dropPass(p, e, 'encode');
            return;
          }
        }
        timer.beginSegment(passes.length);
      } else {
        timer.beginSegment(0);
      }
      const canvasTexture = out.current();
      const canvasView = canvasTexture.createView();
      toneMap.encode(passEncoder, ctx.colorView, canvasView);
      for (let i = 0; i < this.#hooks.length; i++)
        (this.#hooks[i] as PostToneMapHook)(passEncoder, canvasView, canvasTexture);
      timer.endSegment();
      timer.resolve(encoder);
    } finally {
      this.#encoding = false;
    }
    const t3 = performance.now();

    // 4. Submit.
    this.#commands[0] = encoder.finish();
    device.queue.submit(this.#commands);
    timer.afterSubmit();
    const t4 = performance.now();

    h.read.add(t1 - t0);
    h.uniforms.add(t2 - t1);
    h.encode.add(t3 - t2);
    h.submit.add(t4 - t3);
    h.frame.add(t4 - t0);
    this.stats.lastCpuMs = t4 - t0;
    this.stats.frames++;
    if (this.#firstFrameMs < 0) this.#firstFrameMs = t4 - this.#startMs;
  }

  /** Releases everything. The renderer cannot be used again. */
  destroy(): void {
    this.#destroyed = true;
    this.#teardown();
    this.#gpu?.device.destroy();
    this.#gpu = null;
  }

  async #setup(): Promise<Gpu> {
    const gen = ++this.#setupGen;
    const gpu = await createGpu(this.#opts.gpu ?? globalThis.navigator?.gpu);
    if (this.#destroyed) {
      gpu.device.destroy();
      throw new Error('renderer destroyed during start');
    }
    const device = gpu.device;
    device.lost.then((info) => this.#onLost(device, info));
    const navGpu = this.#opts.gpu ?? globalThis.navigator.gpu;
    const canvas = this.#opts.canvas;
    let out: Output;
    if (canvas) {
      try {
        out = new CanvasOutput(
          canvas,
          device,
          navGpu.getPreferredCanvasFormat(),
          !!this.#opts.readable,
        );
      } catch (e) {
        throw new NoWebGpuError(e instanceof Error ? e.message : String(e));
      }
      if (this.#width > 0) out.resize(this.#width, this.#height);
    } else {
      out = new TextureOutput(device, this.#width, this.#height);
    }
    this.#format = out.format;
    this.#uniformBuffer = device.createBuffer({
      label: 'frame uniforms',
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#toneMap = gpuErrorScope(
      device,
      'tonemap',
      () => new ToneMap(device, this.#format, this.#uniformBuffer as GPUBuffer),
    );
    this.#timer = new GpuTimer(device, gpu.timestamps);
    this.#timer.setSegments(['tonemap']);
    this.#out = out;
    this.#gpu = gpu;
    this.#opts.onDevice?.(gpu);
    if (this.#ring) await this.#initPasses(gen);
    return gpu;
  }

  async #initPasses(gen: number): Promise<void> {
    const gpu = this.#gpu;
    const ring = this.#ring;
    if (!gpu || !ring) return;
    const made: RenderPass[] = [];
    for (const e of this.#entries) {
      let p: RenderPass | undefined;
      try {
        p = e.module.default();
        const pass = p;
        await gpuErrorScope(gpu.device, `pass.init.${pass.name}`, () =>
          pass.init(gpu.device, ring),
        );
        made.push(pass);
      } catch (err) {
        obs.error(err, { kind: 'render.pass', phase: 'init', pass: p?.name ?? e.id });
        try {
          p?.destroy();
        } catch {
          // already reported the init failure
        }
      }
    }
    // A device loss or a second setRing while we waited: this set is stale.
    if (gen !== this.#setupGen || this.#destroyed || this.#passes.length > 0) {
      for (const p of made) this.#guard(p, () => p.destroy(), 'destroy');
      return;
    }
    made.sort((a, b) => a.order - b.order);
    // Install first, so a pass that throws in setRing below is removed from the live list.
    this.#passes = made;
    if (this.#ring !== ring) {
      const now = this.#ring as RingSpec;
      for (const p of made.slice()) this.#guard(p, () => p.setRing(now), 'setRing');
    }
    this.#syncSegments();
    try {
      this.#opts.onPasses?.(this.#passes.slice(), this.#ring as RingSpec);
    } catch (e) {
      obs.error(e, { kind: 'render.onPasses' });
    }
  }

  #syncSegments(): void {
    const names = this.#passes.map((p) => p.name);
    this.stats.passes = names;
    if (names.length + 1 > MAX_SEGMENTS) obs.event('render.too-many-passes', { n: names.length });
    this.#timer?.setSegments([...names, 'tonemap']);
  }

  #dropPass(p: RenderPass, err: unknown, phase: string): void {
    obs.error(err, { kind: 'render.pass', phase, pass: p.name });
    const i = this.#passes.indexOf(p);
    if (i >= 0) this.#passes.splice(i, 1);
    this.#guard(p, () => p.destroy(), 'destroy');
    this.#syncSegments();
  }

  #guard(p: RenderPass, fn: () => void, phase: string): void {
    try {
      fn();
    } catch (e) {
      if (phase === 'destroy') obs.error(e, { kind: 'render.pass', phase, pass: p.name });
      else this.#dropPass(p, e, phase);
    }
  }

  #teardown(): void {
    for (const p of this.#passes) this.#guard(p, () => p.destroy(), 'destroy');
    this.#passes = [];
    this.stats.passes = [];
    this.#timer?.destroy();
    this.#timer = null;
    this.#targets.destroy();
    this.#uniformBuffer?.destroy();
    this.#uniformBuffer = null;
    this.#toneMap = null;
    this.#out?.destroy();
    this.#out = null;
  }

  async #onLost(device: GPUDevice, info: GPUDeviceLostInfo): Promise<void> {
    if (this.#destroyed || this.#gpu?.device !== device) return;
    this.#teardown();
    this.#gpu = null;
    if (this.stats.recoveries >= MAX_RECOVERIES) {
      const reason = `GPU device lost ${this.stats.recoveries + 1} times; last: ${info.reason} ${info.message}`;
      obs.error(reason, { kind: 'render.fatal' });
      this.#opts.onFatal?.(reason);
      return;
    }
    this.stats.recoveries++;
    const t0 = performance.now();
    try {
      await this.#setup();
      obs.event('gpu.recovered', {
        attempt: this.stats.recoveries,
        reason: info.reason,
        ms: Math.round(performance.now() - t0),
      });
    } catch (e) {
      const reason = `GPU device could not be recreated: ${e instanceof Error ? e.message : String(e)}`;
      obs.error(reason, { kind: 'render.fatal' });
      this.#opts.onFatal?.(reason);
    }
  }
}
