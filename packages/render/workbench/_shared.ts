// Shared standalone WebGPU workbench host and cave geometry pass for packages/render/workbench/*.html.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  frameMetric,
  gpuPassMetric,
  LOOK_PITCH_LIMIT_RAD,
  OBS_ENDPOINT,
  type ObsRecord,
  type OverviewData,
  type Quality,
  type RenderPass,
  type RingSpec,
  type TileKey,
  wrapTs,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../src/atmosphere/pass.ts';
import type { HifiFrameContext } from '../src/frame/hifi-hooks.ts';
import type { PassEntry } from '../src/frame/passes.ts';
import { Renderer } from '../src/frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../src/frame/targets.ts';
import { FakeView } from '../src/frame/testing.ts';
import { skyLightFill } from '../src/sky/light-compat.ts';
import { createSkyPass } from '../src/sky/pass.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { TerrainPass } from '../src/terrain/pass.ts';
import { generateSyntheticTile } from '../src/terrain/synthetic.ts';

export interface CameraOrbitState {
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface WorkbenchHostOptions {
  readonly id: string;
  readonly ring?: RingSpec;
  readonly initialCamera: CameraOrbitState;
  readonly initialTimeFrac?: number;
  readonly enableTerrain?: boolean;
  readonly enableAtmosphere?: boolean;
  readonly flags: readonly string[];
  readonly extraPasses: readonly PassEntry[];
  readonly formatExtraStats?: (ctx: {
    readonly quality: Quality;
    readonly timeFrac: number;
    readonly camera: CameraOrbitState;
  }) => string;
  readonly onTick?: (ctx: {
    readonly dtS: number;
    readonly elapsedS: number;
    readonly timeFrac: number;
    readonly camera: CameraOrbitState;
    readonly quality: Quality;
  }) => void;
}

export interface WorkbenchHandle {
  ready: boolean;
  error: string;
  setTimeFrac: (t: number) => void;
  setQuality: (q: Quality) => void;
  setPlaying: (play: boolean) => void;
  stats: () => Record<string, unknown>;
  destroy: () => void;
}

export function preloadSyntheticTerrain(
  terrainPass: TerrainPass,
  ring: RingSpec,
  levels: readonly number[] = [5, 4, 3, 2, 1, 0],
  radiusTiles = 1,
): boolean {
  const rk = computeRingKey(ring);
  let anyLoaded = false;
  for (const level of levels) {
    for (let ts = -radiusTiles; ts <= radiusTiles; ts++) {
      const wrappedTs = wrapTs(ts, level, ring.circumferenceM);
      for (let tu = -radiusTiles; tu <= radiusTiles; tu++) {
        const key: TileKey = { level, ts: wrappedTs, tu };
        if (terrainPass.preloadTile(generateSyntheticTile(ring, rk, key))) {
          anyLoaded = true;
        }
      }
    }
  }
  return anyLoaded;
}

function buildSyntheticOverview(ring: RingSpec, width = 256, height = 16): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const rk = computeRingKey(ring);
  for (let y = 0; y < height; y++) {
    const uAbs = Math.abs(((y + 0.5) / height) * 2 - 1);
    const rim = uAbs > 0.78 ? 1600 * ((uAbs - 0.78) / 0.22) ** 2 : 120;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      heights[i] = rim;
      albedo[i * 4] = rim > 500 ? 115 : 54;
      albedo[i * 4 + 1] = rim > 500 ? 108 : 92;
      albedo[i * 4 + 2] = rim > 500 ? 102 : 44;
      albedo[i * 4 + 3] = 0;
    }
  }
  return { ringKey: rk, rows: [0, height], width, height, albedo, heights };
}

export function getWorkbenchCanvas(): {
  canvas: HTMLCanvasElement;
  statsEl: HTMLPreElement;
  hudEl: HTMLDivElement;
  params: URLSearchParams;
} {
  const params = new URLSearchParams(location.search);
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  const statsEl = document.getElementById('stats') as HTMLPreElement;
  const hudEl = (document.getElementById('hud') ??
    document.getElementById('controls')) as HTMLDivElement;
  if (params.get('hud') === '0') {
    if (statsEl) statsEl.hidden = true;
    if (hudEl) hudEl.hidden = true;
  }
  return { canvas, statsEl, hudEl, params };
}

export async function startWorkbenchHost(opts: WorkbenchHostOptions): Promise<{
  readonly ring: RingSpec;
  readonly camera: CameraOrbitState;
  readonly renderer: Renderer;
  readonly view: FakeView;
  readonly handle: WorkbenchHandle;
}> {
  const { canvas, statsEl, params } = getWorkbenchCanvas();
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  let quality: Quality = params.get('quality') === 'high' ? 'high' : 'low';
  let timeFrac =
    Number.isFinite(Number(params.get('t'))) && params.has('t')
      ? Number(params.get('t'))
      : (opts.initialTimeFrac ?? 0.45);
  let playing = params.get('play') !== '0';

  const camera: CameraOrbitState = { ...opts.initialCamera };

  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, ObsRecord & { k: 'hist' }>();
  const obsErrors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: ring.gen,
      address: `wb:${opts.id}`,
      quality,
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 250,
    telemetry: false,
    observePage: true,
  });
  hub.addSink({
    name: `wb-${opts.id}`,
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latestHists.set(r.n, r);
        else if (r.k === 'error') obsErrors.push(r.msg);
      }
    },
  });

  const view = new FakeView();
  const skyPass = createSkyPass();
  const terrainPass =
    opts.enableTerrain === false
      ? null
      : new TerrainPass({
          initialQuality: quality,
          detail: true,
        });
  const atmosPass = opts.enableAtmosphere === false ? null : createAtmospherePass();

  const passes: PassEntry[] = [
    { id: 'sky', module: { default: () => skyPass } },
    ...(terrainPass ? [{ id: 'terrain', module: { default: () => terrainPass } }] : []),
    ...(atmosPass ? [{ id: 'atmosphere', module: { default: () => atmosPass } }] : []),
    ...opts.extraPasses,
  ];
  const flagSet = new Set<string>([
    'render-sky',
    ...(terrainPass ? ['render-terrain'] : []),
    ...(atmosPass ? ['render-atmosphere'] : []),
    ...opts.flags,
  ]);

  let fatal = '';
  const renderer = new Renderer({
    canvas,
    flags: flagSet,
    quality,
    readable: true,
    passes,
    view,
    input: null,
    onFatal: (reason) => {
      fatal = reason;
    },
  });
  renderer.uniforms.lightFill = skyLightFill;

  const updateView = () => {
    const timeS = timeForDayFraction(ring, camera.s, timeFrac);
    view.set(
      {
        ts0: 0,
        s: camera.s,
        u: camera.u,
        h: camera.h,
        yaw: camera.yaw,
        pitch: camera.pitch,
        fovRad: camera.fovRad,
        timeS,
      },
      true,
    );
  };

  // Pointer-drag look + WASD / Arrow fly navigation.
  const keys = new Set<string>();
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  const onPointerDown = (ev: PointerEvent) => {
    if (ev.target !== canvas) return;
    dragging = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    canvas.setPointerCapture(ev.pointerId);
  };
  const onPointerMove = (ev: PointerEvent) => {
    if (!dragging) return;
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    lastX = ev.clientX;
    lastY = ev.clientY;
    camera.yaw += dx * 0.004;
    camera.pitch = Math.max(
      -LOOK_PITCH_LIMIT_RAD,
      Math.min(LOOK_PITCH_LIMIT_RAD, camera.pitch - dy * 0.004),
    );
  };
  const onPointerUp = (ev: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    try {
      canvas.releasePointerCapture(ev.pointerId);
    } catch {}
  };
  const onWheel = (ev: WheelEvent) => {
    if (ev.target !== canvas) return;
    ev.preventDefault();
    const move = -Math.sign(ev.deltaY) * 4;
    camera.s += Math.cos(camera.yaw) * move;
    camera.u += Math.sin(camera.yaw) * move;
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    keys.add(ev.code);
  };
  const onKeyUp = (ev: KeyboardEvent) => {
    keys.delete(ev.code);
  };
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(1, Math.round(canvas.clientWidth));
    const cssH = Math.max(1, Math.round(canvas.clientHeight));
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      renderer.resize(cssW, cssH, dpr);
    }
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  let destroyed = false;
  let rafId = 0;

  const handle: WorkbenchHandle = {
    ready: false,
    error: '',
    setTimeFrac: (t) => {
      timeFrac = Number.isFinite(t) ? t : 0.45;
      updateView();
    },
    setQuality: (q) => {
      quality = q;
      renderer.setQuality(q);
    },
    setPlaying: (play) => {
      playing = play;
    },
    stats: () => ({
      id: opts.id,
      ready: handle.ready,
      error: fatal || obsErrors.join('; '),
      quality,
      timeFrac,
      camera: { ...camera },
      passes: [...renderer.stats.passes],
    }),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      renderer.destroy();
      hub.stop();
    },
  };
  (globalThis as { __wb?: WorkbenchHandle }).__wb = handle;

  resize();
  updateView();
  await renderer.start();
  renderer.setRing(ring);

  // Wait for async pass shaders (sky/terrain) to compile before preloading synthetic terrain tiles.
  const required = ['sky', ...(terrainPass ? ['terrain'] : [])];
  for (let attempt = 0; attempt < 100; attempt++) {
    if (required.every((id) => renderer.stats.passes.includes(id))) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  skyPass.uploadOverview(buildSyntheticOverview(ring));
  if (terrainPass) {
    preloadSyntheticTerrain(terrainPass, ring);
  }
  handle.ready = true;
  if (fatal) handle.error = fatal;

  let prevMs = performance.now();
  let elapsedS = 0;
  let frames = 0;

  const frameName = frameMetric('render');
  const passHistName = gpuPassMetric(opts.id);

  const tick = (nowMs: number) => {
    if (destroyed) return;
    const dtS = Math.min(0.1, Math.max(0, (nowMs - prevMs) * 0.001));
    prevMs = nowMs;
    if (playing) elapsedS += dtS;

    // Keyboard WASD movement along local +s/+u/+h.
    const moveSpeed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 60 : 18;
    const step = moveSpeed * dtS;
    const cosY = Math.cos(camera.yaw);
    const sinY = Math.sin(camera.yaw);
    if (keys.has('KeyW') || keys.has('ArrowUp')) {
      camera.s += cosY * step;
      camera.u += sinY * step;
    }
    if (keys.has('KeyS') || keys.has('ArrowDown')) {
      camera.s -= cosY * step;
      camera.u -= sinY * step;
    }
    if (keys.has('KeyD') || keys.has('ArrowRight')) {
      camera.s -= sinY * step;
      camera.u += cosY * step;
    }
    if (keys.has('KeyA') || keys.has('ArrowLeft')) {
      camera.s += sinY * step;
      camera.u -= cosY * step;
    }
    if (keys.has('Space')) camera.h += step;
    if (keys.has('KeyC')) camera.h -= step;

    opts.onTick?.({ dtS: playing ? dtS : 0, elapsedS, timeFrac, camera, quality });
    updateView();
    renderer.frame();
    frames++;

    if (frames % 10 === 0 && statsEl && !statsEl.hidden) {
      const fHist = latestHists.get(frameName);
      const gHist = latestHists.get(passHistName);
      const fMs = fHist ? `${fHist.p50.toFixed(2)} ms` : '…';
      const gMs = gHist ? `${gHist.p50.toFixed(3)} ms` : '…';
      const extra = opts.formatExtraStats?.({ quality, timeFrac, camera }) ?? '';
      statsEl.textContent = [
        `${opts.id} · ${quality} · t=${timeFrac.toFixed(3)}`,
        `cam: s=${camera.s.toFixed(1)}m u=${camera.u.toFixed(1)}m h=${camera.h.toFixed(1)}m`,
        `frame p50=${fMs} · gpu.${opts.id} p50=${gMs}`,
        ...(extra ? [extra] : []),
        ...(fatal || obsErrors.length > 0
          ? [`ERRORS: ${[fatal, ...obsErrors].filter(Boolean).join('; ')}`]
          : ['errors: 0 · drag=look · WASD=fly']),
      ].join('\n');
    }
    if (fatal || obsErrors.length > 0) {
      handle.error = [fatal, ...obsErrors].filter(Boolean).join('; ');
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  return { ring, camera, renderer, view, handle };
}

const CAVE_HALL_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct CaveHallUniforms {
  centerDelta: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> hall: CaveHallUniforms;

struct VIn {
  @location(0) pos: vec3<f32>,
  @location(1) normTone: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normTone: vec4<f32>,
};

@vertex
fn vs(in: VIn) -> VOut {
  var out: VOut;
  let relPos = in.pos + hall.centerDelta.xyz - frame.originToCamera.xyz;
  out.pos = frame.viewProj * vec4<f32>(relPos, 1.0);
  out.normTone = in.normTone;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normTone.xyz);
  let rock = vec3<f32>(0.018, 0.017, 0.016) * (0.7 + 0.3 * abs(n.y));
  return vec4<f32>(rock * in.normTone.w, 1.0);
}
`;

function pushQuad(
  verts: number[],
  idx: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
  n: [number, number, number],
  tone = 1.0,
): void {
  const base = verts.length / 7;
  for (const p of [a, b, c, d]) {
    verts.push(p[0], p[1], p[2], n[0], n[1], n[2], tone);
  }
  idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/** Procedural 3D cavern room (order 205) with sinkhole roof aperture for `caves-lighting.html`. */
export function createCaveHallPass(center = { absS: 64, u: 0, h: -20 }): RenderPass {
  let device: GPUDevice | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let vertexBuf: GPUBuffer | null = null;
  let indexBuf: GPUBuffer | null = null;
  let uniformBuf: GPUBuffer | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let boundFrameUniforms: GPUBuffer | null = null;
  let indexCount = 0;
  const deltaData = new Float32Array(4);
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const desc: GPURenderPassDescriptor = {
    label: 'workbench-cave-hall',
    colorAttachments: [colorAtt],
    depthStencilAttachment: depthAtt,
  };

  return {
    name: 'workbench-cave-hall',
    order: 205,
    async init(dev: GPUDevice) {
      const v: number[] = [];
      const i: number[] = [];
      // Hall extents in local (ds, du, dh) relative to cave center: ds in [-24..28], du in [-18..18], dh in [-4..12].
      const s0 = -24;
      const s1 = 28;
      const u0 = -18;
      const u1 = 18;
      const y0 = -4;
      const y1 = 12;
      // Floor
      pushQuad(v, i, [s0, u0, y0], [s1, u0, y0], [s1, u1, y0], [s0, u1, y0], [0, 0, 1], 0.9);
      // Four cavern walls
      pushQuad(v, i, [s1, u0, y0], [s1, u0, y1], [s1, u1, y1], [s1, u1, y0], [-1, 0, 0], 1.1);
      pushQuad(v, i, [s0, u1, y0], [s0, u1, y1], [s0, u0, y1], [s0, u0, y0], [1, 0, 0], 0.95);
      pushQuad(v, i, [s0, u0, y0], [s0, u0, y1], [s1, u0, y1], [s1, u0, y0], [0, 1, 0], 1.0);
      pushQuad(v, i, [s1, u1, y0], [s1, u1, y1], [s0, u1, y1], [s0, u1, y0], [0, -1, 0], 1.0);
      // Vaulted ceiling with an open skylight aperture over ds in [4..16], du in [-5..5]
      pushQuad(v, i, [s0, u0, y1], [4, u0, y1], [4, u1, y1], [s0, u1, y1], [0, 0, -1], 0.8);
      pushQuad(v, i, [16, u0, y1], [s1, u0, y1], [s1, u1, y1], [16, u1, y1], [0, 0, -1], 0.8);
      pushQuad(v, i, [4, u0, y1], [16, u0, y1], [16, -5, y1], [4, -5, y1], [0, 0, -1], 0.8);
      pushQuad(v, i, [4, 5, y1], [16, 5, y1], [16, u1, y1], [4, u1, y1], [0, 0, -1], 0.8);
      // Two foreground basalt pillars catching shaft + torch + headlamp grazing normals
      for (const [ps, pu, r] of [
        [2, -7.5, 2.0],
        [4, 7.5, 2.0],
      ] as const) {
        pushQuad(
          v,
          i,
          [ps - r, pu - r, y0],
          [ps - r, pu - r, y1],
          [ps + r, pu - r, y1],
          [ps + r, pu - r, y0],
          [0, -1, 0],
          1.2,
        );
        pushQuad(
          v,
          i,
          [ps + r, pu - r, y0],
          [ps + r, pu - r, y1],
          [ps + r, pu + r, y1],
          [ps + r, pu + r, y0],
          [1, 0, 0],
          1.2,
        );
        pushQuad(
          v,
          i,
          [ps + r, pu + r, y0],
          [ps + r, pu + r, y1],
          [ps - r, pu + r, y1],
          [ps - r, pu + r, y0],
          [0, 1, 0],
          1.2,
        );
        pushQuad(
          v,
          i,
          [ps - r, pu + r, y0],
          [ps - r, pu + r, y1],
          [ps - r, pu - r, y1],
          [ps - r, pu - r, y0],
          [-1, 0, 0],
          1.2,
        );
      }

      const vArr = new Float32Array(v);
      const iArr = new Uint16Array(i);
      indexCount = iArr.length;

      vertexBuf = dev.createBuffer({
        size: vArr.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(vertexBuf, 0, vArr);
      indexBuf = dev.createBuffer({
        size: iArr.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(indexBuf, 0, iArr);
      uniformBuf = dev.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      layout = dev.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        ],
      });
      const mod = dev.createShaderModule({ code: CAVE_HALL_WGSL });
      pipeline = await dev.createRenderPipelineAsync({
        layout: dev.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module: mod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 28,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      device = dev;
    },
    setRing() {},
    encode(ctx: FrameContext) {
      if (!device || !pipeline || !vertexBuf || !indexBuf || !uniformBuf || !layout) return;
      deltaData[0] = center.absS - ctx.origin.absS;
      deltaData[1] = center.u - ctx.origin.u;
      deltaData[2] = center.h - ctx.origin.h;
      deltaData[3] = 0;
      device.queue.writeBuffer(uniformBuf, 0, deltaData);

      if (!bindGroup || boundFrameUniforms !== ctx.frameUniforms) {
        bindGroup = device.createBindGroup({
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuf } },
          ],
        });
        boundFrameUniforms = ctx.frameUniforms;
      }

      const hifi = ctx as HifiFrameContext;
      const shared = hifi.sharedColorPass;
      const rp = shared
        ? shared.encoder
        : (() => {
            colorAtt.view = ctx.colorView;
            depthAtt.view = ctx.depthView;
            return ctx.encoder.beginRenderPass(desc);
          })();
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, bindGroup);
      rp.setVertexBuffer(0, vertexBuf);
      rp.setIndexBuffer(indexBuf, 'uint16');
      rp.drawIndexed(indexCount);
      if (!shared) {
        rp.end();
        colorAtt.view = undefined as unknown as GPUTextureView;
        depthAtt.view = undefined as unknown as GPUTextureView;
      }
    },
    destroy() {
      vertexBuf?.destroy();
      indexBuf?.destroy();
      uniformBuf?.destroy();
      vertexBuf = null;
      indexBuf = null;
      uniformBuf = null;
      bindGroup = null;
      boundFrameUniforms = null;
      pipeline = null;
      layout = null;
      device = null;
      colorAtt.view = undefined as unknown as GPUTextureView;
      depthAtt.view = undefined as unknown as GPUTextureView;
    },
  };
}
