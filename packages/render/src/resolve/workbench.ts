// Workbench for the temporal resolve (packages/render/workbench/resolve.html): a moving
// camera over the high-contrast test scene (test-scene.ts), with temporal anti-aliasing
// on one side and a plain upscale of the same frame on the other, so shimmer, ghosting
// and softness can be judged by eye and the resolve's GPU time read off a real GPU.
//
// It drives the pass through harness.ts, which stands in for the frame loop until
// render-hifi-integration provides the targets. Dynamic resolution (dynres.ts) is fed
// with the GPU time of the scene and resolve passes measured here.
//
// URL parameters (all optional): mode=split|taa|plain|reference, move=walk|pan|still,
// tier=laptop|hero, scale=0.5..1, dynres=1, budget=<ms>, sharp=0..1, zoom=1|2|4,
// motion=mover|all|none, w=<px>&h=<px> (fixed output size), hud=0, speed=<x>.
// `globalThis.__wb` exposes `stats()` and `set(...)` for tools/bench/gpu-checks/render-taa.ts.
import { FRAME_BUDGET_MS, QUALITY_TIERS, type QualityLevel } from '@arcward/core';
import { createGpu, type Gpu } from '../device/device.ts';
import { DynamicResolution } from './dynres.ts';
import { type MotionMode, ResolveHarness } from './harness.ts';

type Mode = 'split' | 'taa' | 'plain' | 'reference';
type Move = 'walk' | 'pan' | 'still';

export interface ResolveWbOptions {
  mode?: Mode;
  move?: Move;
  tier?: QualityLevel;
  /** Fixed internal scale; ignored while `dynres` is on. */
  scale?: number;
  dynres?: boolean;
  /** GPU budget for dynamic resolution, ms. Default: the tier's. */
  budgetMs?: number;
  sharpness?: number;
  historyFrames?: number;
  zoom?: number;
  motion?: MotionMode;
  /** Where the split is, 0..1 across the picture. */
  split?: number;
  speed?: number;
  paused?: boolean;
  hud?: boolean;
  /** Restart the camera path and drop the history. */
  restart?: boolean;
}

interface Summary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface ResolveWbStats {
  ready: boolean;
  fatal: string;
  adapter: string;
  timestamps: boolean;
  frames: number;
  fps: number;
  outputWidth: number;
  outputHeight: number;
  internalWidth: number;
  internalHeight: number;
  scale: number;
  mode: Mode;
  move: Move;
  tier: QualityLevel;
  /** GPU time of the passes, ms, over the last samples (one frame in four is timed). */
  gpu: { resolve: Summary; scene: Summary };
  dynres: {
    on: boolean;
    budgetMs: number;
    steps: [number, number];
    usesGpuTime: boolean;
    /** [frame, scale] at the start and at every change. */
    trace: [number, number][];
  };
  errors: string[];
}

const PRESENT_WGSL = /* wgsl */ `
struct Present {
  // x: split position (px); y: mode (0 split, 1 left image only, 2 right image only);
  // z: zoom; w: exposure
  a: vec4<f32>,
  // xy: canvas size (px); z: 1 = encode sRGB
  b: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Present;
@group(0) @binding(1) var left: texture_2d<f32>;
@group(0) @binding(2) var right: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

fn aces(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn srgb(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3<f32>(0.0031308));
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  // Zoom magnifies the middle of the picture with no filtering, to show single pixels.
  let centre = u.b.xy * 0.5;
  let src = (pos.xy - centre) / u.a.z + centre;
  let dim = vec2<i32>(textureDimensions(left));
  let p = clamp(vec2<i32>(floor(src)), vec2<i32>(0), dim - vec2<i32>(1));
  let useRight = u.a.y > 1.5 || (u.a.y < 0.5 && pos.x >= u.a.x);
  var hdr = textureLoad(left, p, 0).rgb;
  if (useRight) {
    hdr = textureLoad(right, p, 0).rgb;
  }
  var c = aces(max(hdr, vec3<f32>(0.0)) * u.a.w);
  if (u.b.z > 0.5) { c = srgb(c); }
  // The split line.
  if (u.a.y < 0.5 && abs(pos.x - u.a.x) < 1.0) {
    c = vec3<f32>(1.0, 0.85, 0.2);
  }
  return vec4<f32>(c, 1.0);
}
`;

/** Times render passes with timestamp queries: one frame in four, results a frame or two late. */
class PassTimer {
  /** Most passes timed in one frame. */
  static readonly MAX = 4;
  readonly enabled: boolean;
  /** Called with the ms of each timed pass of a frame, in the order they were begun. */
  onSample: (ms: Float64Array, passes: number) => void = () => {};
  readonly #device: GPUDevice;
  readonly #querySet: GPUQuerySet | null = null;
  readonly #resolve: GPUBuffer | null = null;
  readonly #ring: { buffer: GPUBuffer; busy: boolean }[] = [];
  readonly #ms = new Float64Array(PassTimer.MAX);
  #slot = 0;
  #frame = 0;
  #current: { buffer: GPUBuffer; busy: boolean } | null = null;
  #destroyed = false;

  constructor(device: GPUDevice, timestamps: boolean) {
    this.#device = device;
    this.enabled = timestamps;
    if (!timestamps) return;
    const bufQueryResolve =
      typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.QUERY_RESOLVE : 0x0200;
    const bufCopySrc = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufMapRead = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
    this.#querySet = device.createQuerySet({ type: 'timestamp', count: PassTimer.MAX * 2 });
    this.#resolve = device.createBuffer({
      size: PassTimer.MAX * 16,
      usage: bufQueryResolve | bufCopySrc,
    });
    for (let i = 0; i < 3; i++) {
      this.#ring.push({
        buffer: device.createBuffer({
          size: PassTimer.MAX * 16,
          usage: bufCopyDst | bufMapRead,
        }),
        busy: false,
      });
    }
  }

  /** Starts a frame; returns the encoder to hand to the passes that should be timed. */
  begin(encoder: GPUCommandEncoder): GPUCommandEncoder {
    this.#slot = 0;
    this.#current = null;
    if (!this.#querySet || ++this.#frame % 4 !== 0) return encoder;
    const free = this.#ring.find((r) => !r.busy);
    if (!free) return encoder;
    this.#current = free;
    const querySet = this.#querySet;
    return new Proxy(encoder, {
      get: (target, prop) => {
        if (prop === 'beginRenderPass' || prop === 'beginComputePass') {
          return (desc?: GPURenderPassDescriptor | GPUComputePassDescriptor) => {
            const tw =
              this.#slot < PassTimer.MAX
                ? {
                    querySet,
                    beginningOfPassWriteIndex: this.#slot * 2,
                    endOfPassWriteIndex: this.#slot++ * 2 + 1,
                  }
                : undefined;
            if (prop === 'beginRenderPass') {
              const d = desc as GPURenderPassDescriptor;
              return target.beginRenderPass(tw ? { ...d, timestampWrites: tw } : d);
            }
            const d = desc as GPUComputePassDescriptor | undefined;
            return target.beginComputePass(tw ? { ...d, timestampWrites: tw } : d);
          };
        }
        const v: unknown = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }

  /** Call with the real encoder after the timed passes, before finish(). */
  end(encoder: GPUCommandEncoder): void {
    const rb = this.#current;
    if (!rb || !this.#querySet || !this.#resolve || this.#slot === 0) {
      this.#current = null;
      return;
    }
    encoder.resolveQuerySet(this.#querySet, 0, this.#slot * 2, this.#resolve, 0);
    encoder.copyBufferToBuffer(this.#resolve, 0, rb.buffer, 0, this.#slot * 16);
  }

  /** Call after queue.submit(). */
  afterSubmit(): void {
    const rb = this.#current;
    this.#current = null;
    if (!rb || this.#slot === 0) return;
    const passes = this.#slot;
    rb.busy = true;
    const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
    try {
      rb.buffer.mapAsync(mapRead, 0, passes * 16).then(
        () => {
          let ok = false;
          try {
            if (!this.#destroyed) {
              const t = new BigUint64Array(rb.buffer.getMappedRange(0, passes * 16));
              for (let i = 0; i < passes; i++) {
                this.#ms[i] = Number((t[i * 2 + 1] as bigint) - (t[i * 2] as bigint)) / 1e6;
              }
              ok = true;
            }
          } catch {
            // Device loss or destroyed buffer during readback.
          } finally {
            try {
              rb.buffer.unmap();
            } catch {
              // Buffer may already be unmapped or destroyed.
            }
            rb.busy = false;
          }
          if (ok && !this.#destroyed) {
            try {
              this.onSample(this.#ms, passes);
            } catch {
              // Isolate callback throw from mapAsync microtask chain.
            }
          }
        },
        () => {
          rb.busy = false;
        },
      );
    } catch {
      rb.busy = false;
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#current = null;
    this.#querySet?.destroy();
    this.#resolve?.destroy();
    for (const r of this.#ring) r.buffer.destroy();
    void this.#device;
  }
}

/** The last 256 samples of something, for percentiles. */
class Window {
  readonly #v = new Float64Array(256);
  #n = 0;
  #i = 0;

  add(v: number): void {
    this.#v[this.#i] = v;
    this.#i = (this.#i + 1) % this.#v.length;
    if (this.#n < this.#v.length) this.#n++;
  }

  clear(): void {
    this.#n = 0;
    this.#i = 0;
  }

  summary(): Summary {
    const n = this.#n;
    if (n === 0) return { count: 0, p50: 0, p95: 0, max: 0 };
    const s = Array.from(this.#v.subarray(0, n)).sort((a, b) => a - b);
    const at = (p: number): number => s[Math.min(n - 1, Math.floor(p * n))] as number;
    return { count: n, p50: at(0.5), p95: at(0.95), max: s[n - 1] as number };
  }
}

/** The GPU frame budget of a tier, ms (core budgets.ts). */
function tierBudgetMs(tier: QualityLevel): number {
  return tier === 'hero' ? FRAME_BUDGET_MS.gpuHero : FRAME_BUDGET_MS.gpu;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const canvas = document.getElementById('resolve-canvas') as HTMLCanvasElement;
  const hudEl = document.getElementById('hud') as HTMLElement;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dockEl = document.getElementById('dock') as HTMLElement;
  const errEl = document.getElementById('err') as HTMLElement;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;
  const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

  const num = (name: string, fallback: number): number => {
    const v = Number(q.get(name));
    return q.has(name) && Number.isFinite(v) ? v : fallback;
  };
  const oneOf = <T extends string>(name: string, all: readonly T[], fallback: T): T => {
    const v = q.get(name) as T | null;
    return v && all.includes(v) ? v : fallback;
  };

  const state = {
    mode: oneOf<Mode>('mode', ['split', 'taa', 'plain', 'reference'], 'split'),
    move: oneOf<Move>('move', ['walk', 'pan', 'still'], 'walk'),
    tier: oneOf<QualityLevel>('tier', ['laptop', 'hero'], 'laptop'),
    scale: clamp(num('scale', 0.75), 0.25, 1),
    dynres: q.get('dynres') === '1',
    budgetMs: num('budget', 0),
    sharpness: clamp(num('sharp', 0.5), 0, 1),
    historyFrames: clamp(num('history', 24), 2, 64),
    zoom: clamp(num('zoom', 1), 1, 8),
    motion: oneOf<MotionMode>('motion', ['mover', 'all', 'none'], 'mover'),
    split: clamp(num('split', 0.5), 0, 1),
    speed: clamp(num('speed', 1), 0, 8),
    paused: q.get('paused') === '1',
    hud: q.get('hud') !== '0',
  };
  if (state.budgetMs <= 0) state.budgetMs = tierBudgetMs(state.tier);
  const fixedW = num('w', 0);
  const fixedH = num('h', 0);

  const errors: string[] = [];
  let fatal = '';
  let ready = false;
  let gpu: Gpu | null = null;
  let taa: ResolveHarness | null = null;
  let plain: ResolveHarness | null = null;
  let frames = 0;
  let fps = 0;
  let pathTime = 0;
  const resolveMs = new Window();
  const sceneMs = new Window();
  let dyn = makeDynRes();
  let trace: [number, number][] = [];

  function makeDynRes(): DynamicResolution {
    const t = QUALITY_TIERS[state.tier];
    return new DynamicResolution({
      min: t.internalScaleMin,
      max: t.internalScaleMax,
      budgetMs: state.budgetMs,
    });
  }

  const stats = (): ResolveWbStats => ({
    ready,
    fatal,
    adapter: gpu
      ? `${gpu.info.vendor} ${gpu.info.architecture} ${gpu.info.description}`.trim()
      : '',
    timestamps: gpu?.timestamps ?? false,
    frames,
    fps,
    outputWidth: taa?.outputWidth ?? 0,
    outputHeight: taa?.outputHeight ?? 0,
    internalWidth: taa?.internalWidth ?? 0,
    internalHeight: taa?.internalHeight ?? 0,
    scale: taa?.scale ?? state.scale,
    mode: state.mode,
    move: state.move,
    tier: state.tier,
    gpu: { resolve: resolveMs.summary(), scene: sceneMs.summary() },
    dynres: {
      on: state.dynres,
      budgetMs: state.budgetMs,
      steps: [dyn.steps[0], dyn.steps[1]],
      usesGpuTime: dyn.usesGpuTime,
      trace: trace.slice(),
    },
    errors: errors.slice(),
  });

  function set(o: ResolveWbOptions): void {
    const tierChanged = o.tier !== undefined && o.tier !== state.tier;
    if (o.mode) state.mode = o.mode;
    if (o.move) state.move = o.move;
    if (o.tier) state.tier = o.tier;
    if (o.scale !== undefined) state.scale = clamp(o.scale, 0.25, 1);
    if (o.dynres !== undefined) state.dynres = o.dynres;
    if (o.budgetMs !== undefined) state.budgetMs = Math.max(0.05, o.budgetMs);
    else if (tierChanged) state.budgetMs = tierBudgetMs(state.tier);
    if (o.sharpness !== undefined) state.sharpness = clamp(o.sharpness, 0, 1);
    if (o.historyFrames !== undefined) state.historyFrames = clamp(o.historyFrames, 2, 64);
    if (o.zoom !== undefined) state.zoom = clamp(o.zoom, 1, 8);
    if (o.motion) state.motion = o.motion;
    if (o.split !== undefined) state.split = clamp(o.split, 0, 1);
    if (o.speed !== undefined) state.speed = clamp(o.speed, 0, 8);
    if (o.paused !== undefined) state.paused = o.paused;
    if (o.hud !== undefined) state.hud = o.hud;
    if (tierChanged || o.dynres !== undefined || o.budgetMs !== undefined) {
      dyn = makeDynRes();
      trace = [];
      resolveMs.clear();
      sceneMs.clear();
    }
    if (o.scale !== undefined || o.mode !== undefined) {
      resolveMs.clear();
      sceneMs.clear();
    }
    if (o.restart) {
      pathTime = 0;
      taa?.cut();
      plain?.cut();
    }
    syncUi();
  }

  const handle = { stats, set };
  (globalThis as unknown as { __wb: typeof handle }).__wb = handle;

  // --- Controls -----------------------------------------------------------------------
  const modeEl = el<HTMLSelectElement>('mode');
  const moveEl = el<HTMLSelectElement>('move');
  const tierEl = el<HTMLSelectElement>('tier');
  const motionEl = el<HTMLSelectElement>('motion');
  const zoomEl = el<HTMLSelectElement>('zoom');
  const scaleEl = el<HTMLInputElement>('scale');
  const scaleVal = el<HTMLElement>('scale-val');
  const dynEl = el<HTMLInputElement>('dynres');
  const budgetEl = el<HTMLInputElement>('budget');
  const budgetVal = el<HTMLElement>('budget-val');
  const sharpEl = el<HTMLInputElement>('sharp');
  const sharpVal = el<HTMLElement>('sharp-val');
  const speedEl = el<HTMLInputElement>('speed');
  const speedVal = el<HTMLElement>('speed-val');
  const pauseBtn = el<HTMLButtonElement>('pause');
  const restartBtn = el<HTMLButtonElement>('restart');

  function syncUi(): void {
    modeEl.value = state.mode;
    moveEl.value = state.move;
    tierEl.value = state.tier;
    motionEl.value = state.motion;
    zoomEl.value = String(state.zoom);
    scaleEl.value = String(Math.round(state.scale * 100));
    scaleEl.disabled = state.dynres;
    scaleVal.textContent = `${Math.round((taa?.scale ?? state.scale) * 100)}%`;
    dynEl.checked = state.dynres;
    budgetEl.value = String(Math.round(state.budgetMs * 10));
    budgetVal.textContent = `${state.budgetMs.toFixed(1)} ms`;
    sharpEl.value = String(Math.round(state.sharpness * 100));
    sharpVal.textContent = state.sharpness.toFixed(2);
    speedEl.value = String(Math.round(state.speed * 100));
    speedVal.textContent = `${state.speed.toFixed(2)}x`;
    pauseBtn.textContent = state.paused ? 'Play' : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(state.paused));
    const hideAll = q.get('hud') === '0';
    hudEl.hidden = !state.hud;
    statsEl.hidden = !state.hud;
    dockEl.hidden = !state.hud;
    toggleBtn.hidden = hideAll && !state.hud;
    toggleBtn.textContent = state.hud ? 'Hide UI (H)' : 'Show UI (H)';
  }

  modeEl.onchange = () => set({ mode: modeEl.value as Mode });
  moveEl.onchange = () => set({ move: moveEl.value as Move });
  tierEl.onchange = () => set({ tier: tierEl.value as QualityLevel });
  motionEl.onchange = () => set({ motion: motionEl.value as MotionMode });
  zoomEl.onchange = () => set({ zoom: Number(zoomEl.value) });
  scaleEl.oninput = () => set({ scale: Number(scaleEl.value) / 100 });
  dynEl.onchange = () => set({ dynres: dynEl.checked });
  budgetEl.oninput = () => set({ budgetMs: Number(budgetEl.value) / 10 });
  sharpEl.oninput = () => set({ sharpness: Number(sharpEl.value) / 100 });
  speedEl.oninput = () => set({ speed: Number(speedEl.value) / 100 });
  pauseBtn.onclick = () => set({ paused: !state.paused });
  restartBtn.onclick = () => set({ restart: true });
  toggleBtn.onclick = () => set({ hud: !state.hud });
  addEventListener('keydown', (e) => {
    if (
      e.target instanceof Element &&
      e.target.closest('button, input, select, textarea, [contenteditable]') !== null
    ) {
      return;
    }
    if (e.key === 'h' || e.key === 'H') set({ hud: !state.hud });
    else if (e.key === ' ') {
      e.preventDefault();
      set({ paused: !state.paused });
    } else if (e.key === 't' || e.key === 'T') {
      const order: Mode[] = ['split', 'taa', 'plain'];
      set({ mode: order[(order.indexOf(state.mode) + 1) % order.length] as Mode });
    }
  });

  // Drag: the split line in split mode with the pointer near it, otherwise look around.
  const look = { yaw: 0, pitch: 0 };
  let drag: 'split' | 'look' | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    drag = state.mode === 'split' && Math.abs(x - state.split) < 0.03 ? 'split' : 'look';
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = canvas.getBoundingClientRect();
    if (drag === 'split') state.split = clamp((e.clientX - r.left) / r.width, 0, 1);
    else {
      look.yaw += e.movementX * 0.003;
      look.pitch = clamp(look.pitch - e.movementY * 0.003, -1.2, 1.2);
    }
  });
  const endDrag = (): void => {
    drag = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  syncUi();

  // --- GPU ----------------------------------------------------------------------------
  try {
    gpu = await createGpu();
  } catch (e) {
    fatal = e instanceof Error ? e.message : String(e);
    errEl.textContent = `WebGPU is not available: ${fatal}`;
    errEl.hidden = false;
    hudEl.textContent = 'No WebGPU';
    return;
  }
  const device = gpu.device;
  device.addEventListener('uncapturederror', (e) => {
    const m = (e as GPUUncapturedErrorEvent).error.message;
    if (errors.length < 20) errors.push(m);
    console.error('[webgpu]', m);
  });
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const sizeCanvas = (): [number, number] => {
    const max = device.limits.maxTextureDimension2D;
    const w = fixedW > 0 ? fixedW : Math.round(canvas.clientWidth * devicePixelRatio);
    const h = fixedH > 0 ? fixedH : Math.round(canvas.clientHeight * devicePixelRatio);
    const cw = clamp(w, 16, max);
    const ch = clamp(h, 16, max);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    return [cw, ch];
  };
  const [w0, h0] = sizeCanvas();
  taa = await ResolveHarness.create(device, {
    outputWidth: w0,
    outputHeight: h0,
    scale: state.scale,
    motion: state.motion,
    resolve: { sharpness: state.sharpness, historyFrames: state.historyFrames, taa: true },
  });
  // The same frame with no jitter and no history: what `taa: false` gives.
  plain = await ResolveHarness.create(device, {
    outputWidth: w0,
    outputHeight: h0,
    scale: state.scale,
    jitter: false,
    motion: 'none',
    resolve: { taa: false },
  });

  const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
  const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
  const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
  const presentLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stageFragment, texture: { sampleType: 'float' } },
      { binding: 2, visibility: stageFragment, texture: { sampleType: 'float' } },
    ],
  });
  const presentModule = device.createShaderModule({ label: 'resolve present', code: PRESENT_WGSL });
  const presentPipeline = await device.createRenderPipelineAsync({
    label: 'resolve present',
    layout: device.createPipelineLayout({ bindGroupLayouts: [presentLayout] }),
    vertex: { module: presentModule, entryPoint: 'vs' },
    fragment: { module: presentModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const presentBuffer = device.createBuffer({
    size: 32,
    usage: bufUniform | bufCopyDst,
  });
  const presentData = new Float32Array(8);
  const presentGroups = new Map<GPUTextureView, Map<GPUTextureView, GPUBindGroup>>();
  const presentGroup = (a: GPUTextureView, b: GPUTextureView): GPUBindGroup => {
    let inner = presentGroups.get(a);
    if (!inner) {
      inner = new Map();
      presentGroups.set(a, inner);
    }
    let g = inner.get(b);
    if (!g) {
      g = device.createBindGroup({
        layout: presentLayout,
        entries: [
          { binding: 0, resource: { buffer: presentBuffer } },
          { binding: 1, resource: a },
          { binding: 2, resource: b },
        ],
      });
      inner.set(b, g);
    }
    return g;
  };

  const timer = new PassTimer(device, gpu.timestamps);
  timer.onSample = (ms, passes) => {
    // The TAA harness begins two passes: the scene, then the resolve.
    if (passes < 2) return;
    const scene = ms[0] as number;
    const resolve = ms[1] as number;
    sceneMs.add(scene);
    resolveMs.add(resolve);
    dyn.addGpuSample(scene + resolve);
  };

  ready = true;
  hudEl.textContent = '';
  let lastT = performance.now();
  let fpsT = lastT;
  let fpsFrames = 0;
  let lastStats = 0;

  const frame = (now: number): void => {
    requestAnimationFrame(frame);
    const t = taa as ResolveHarness;
    const p = plain as ResolveHarness;
    const dtMs = now - lastT;
    lastT = now;
    const dt = clamp(dtMs / 1000, 0, 0.1);
    if (!state.paused) pathTime += dt * state.speed;

    // Output size, and with it the history.
    const [cw, ch] = sizeCanvas();
    if (cw !== t.outputWidth || ch !== t.outputHeight) {
      t.resize(cw, ch);
      p.resize(cw, ch);
      presentGroups.clear();
    }

    // Internal resolution: dynamic, or the slider.
    const scale = state.dynres ? dyn.frame(dtMs) : state.scale;
    if (scale !== t.scale) {
      t.setScale(scale);
      p.setScale(scale);
      scaleVal.textContent = `${Math.round(scale * 100)}%`;
    }
    if (trace.at(-1)?.[1] !== scale) trace.push([frames, scale]);
    if (trace.length > 2000) trace.shift();
    if (state.dynres) dyn.recordSize(t.internalWidth * t.internalHeight);

    // The camera path.
    const cam = t.camera;
    if (state.move === 'walk') {
      // Forward along the poles and back, with the sway of a walk and a slow look round.
      const s = pathTime * 1.4;
      cam.x = 14 * (0.5 - 0.5 * Math.cos(s * 0.12));
      cam.y = 0.6 * Math.sin(s * 0.31);
      cam.z = 1.7 + 0.04 * Math.sin(s * 3.6);
      cam.yaw = 0.12 + 0.35 * Math.sin(s * 0.17) + look.yaw;
      cam.pitch = -0.07 + 0.03 * Math.sin(s * 0.23) + look.pitch;
    } else if (state.move === 'pan') {
      cam.x = 0;
      cam.y = 0;
      cam.z = 1.7;
      cam.yaw = 0.12 + pathTime * 0.12 + look.yaw;
      cam.pitch = -0.06 + look.pitch;
    } else {
      cam.x = 0;
      cam.y = 0;
      cam.z = 1.7;
      cam.yaw = 0.12 + look.yaw;
      cam.pitch = -0.06 + look.pitch;
    }
    Object.assign(p.camera, cam);
    t.motion = state.motion;
    t.pass.setSharpness(state.sharpness);
    t.pass.setTuning({ historyFrames: state.historyFrames });

    const encoder = device.createCommandEncoder();
    const timed = timer.begin(encoder);
    let leftView = t.frame(timed, pathTime);
    timer.end(encoder);
    let rightView = leftView;
    if (state.mode === 'split' || state.mode === 'plain') rightView = p.frame(encoder, pathTime);
    if (state.mode === 'reference') leftView = t.reference(encoder, pathTime, 6);

    presentData[0] = state.split * cw;
    presentData[1] = state.mode === 'split' ? 0 : state.mode === 'plain' ? 2 : 1;
    presentData[2] = state.zoom;
    presentData[3] = 1;
    presentData[4] = cw;
    presentData[5] = ch;
    presentData[6] = format.endsWith('-srgb') ? 0 : 1;
    device.queue.writeBuffer(presentBuffer, 0, presentData);
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
      ],
    });
    pass.setPipeline(presentPipeline);
    pass.setBindGroup(0, presentGroup(leftView, rightView));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    timer.afterSubmit();

    frames++;
    fpsFrames++;
    if (now - fpsT >= 500) {
      fps = (fpsFrames * 1000) / (now - fpsT);
      fpsT = now;
      fpsFrames = 0;
    }
    if (state.hud && now - lastStats > 250) {
      lastStats = now;
      const r = resolveMs.summary();
      const sc = sceneMs.summary();
      const gpuLine = gpu?.timestamps
        ? `resolve  ${r.p50.toFixed(2)} ms p50  ${r.p95.toFixed(2)} p95\nscene    ${sc.p50.toFixed(2)} ms p50  ${sc.p95.toFixed(2)} p95`
        : 'no timestamp-query: GPU time not measured';
      statsEl.textContent =
        `${fps.toFixed(0)} fps\n` +
        `output   ${t.outputWidth} x ${t.outputHeight}\n` +
        `internal ${t.internalWidth} x ${t.internalHeight} (${Math.round(t.scale * 100)}%)\n` +
        `${gpuLine}\n` +
        (state.dynres
          ? `dynres   budget ${state.budgetMs.toFixed(1)} ms, steps ${dyn.steps[0]} down ${dyn.steps[1]} up`
          : 'dynres   off');
      hudEl.textContent =
        state.mode === 'split'
          ? 'Left: temporal anti-aliasing. Right: plain upscale. Drag the line.'
          : state.mode === 'taa'
            ? 'Temporal anti-aliasing'
            : state.mode === 'plain'
              ? 'Plain upscale (taa: false)'
              : 'Reference: 36 samples per pixel';
    }
  };
  requestAnimationFrame(frame);
}

main().catch((e) => {
  const errEl = document.getElementById('err');
  if (errEl) {
    errEl.textContent = e instanceof Error ? e.message : String(e);
    errEl.hidden = false;
  }
  const wb = (globalThis as unknown as { __wb?: { stats(): ResolveWbStats } }).__wb;
  const message = e instanceof Error ? e.message : String(e);
  if (wb) {
    const s = wb.stats;
    wb.stats = () => ({ ...s(), fatal: message });
  }
  console.error(e);
});
