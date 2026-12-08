// Standalone WebGPU workbench for `CraftPass` (`?flags=craft`, docs/tasks/render-craft.md, #331).
// Used by `tools/bench/gpu-checks/render-craft.ts` for Apple Metal 3 perf, occlusion, and
// <= 3 Hz boost flash-check measurements.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  frameMetric,
  gpuPassMetric,
  OBS_ENDPOINT,
  type ObsRecord,
  type Quality,
  type RenderPass,
} from '@arcward/core';
import { initObs, startHub } from '@arcward/obs';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import createCraftPass, { type CraftPass, type CraftPassStats } from './pass.ts';

export type CraftWorkbenchPreset =
  | 'unmounted'
  | 'suit-boost'
  | 'flycycle-water'
  | 'flycycle-land'
  | 'ship-mach'
  | 'ship-vacuum';

export interface CraftWorkbenchScene {
  preset?: CraftWorkbenchPreset;
  quality?: Quality;
  coalesced?: boolean;
  reducedMotion?: boolean;
  boostActive?: boolean;
  rollRad?: number;
  hud?: boolean;
}

const PRESET_TELEMETRY: Record<CraftWorkbenchPreset, CraftTelemetry> = {
  unmounted: {
    tier: 'none',
    mounted: false,
    speedMps: 5,
    velS: 5,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
  },
  'suit-boost': {
    tier: 'suit',
    mounted: false,
    speedMps: 36,
    velS: 34,
    velU: 0,
    velH: 12,
    altAglM: 18,
    energy: 0.72,
    boostActive: true,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0.04,
    reducedMotion: false,
  },
  'flycycle-water': {
    tier: 'flycycle',
    mounted: true,
    speedMps: 58,
    velS: 58,
    velU: 0,
    velH: 0,
    altAglM: 1.6,
    energy: 0.88,
    boostActive: true,
    overWater: true,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0.14,
    reducedMotion: false,
  },
  'flycycle-land': {
    tier: 'flycycle',
    mounted: true,
    speedMps: 52,
    velS: 52,
    velU: 0,
    velH: 0,
    altAglM: 1.8,
    energy: 0.82,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: -0.12,
    reducedMotion: false,
  },
  'ship-mach': {
    tier: 'ship',
    mounted: true,
    speedMps: 860,
    velS: 820,
    velU: 0,
    velH: 260,
    altAglM: 4200,
    energy: 0.64,
    boostActive: true,
    overWater: false,
    grounded: false,
    airDensity: 0.92,
    effectiveG: 0.95,
    rollRad: 0.16,
    reducedMotion: false,
  },
  'ship-vacuum': {
    tier: 'ship',
    mounted: true,
    speedMps: 1400,
    velS: 1200,
    velU: 0,
    velH: 720,
    altAglM: 85_000,
    energy: 0.45,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 0,
    effectiveG: 0.2,
    rollRad: -0.08,
    reducedMotion: false,
  },
};

const BACKDROP_WGSL = /* wgsl */ `
struct BackdropParams {
  // x: overWater (0/1), y: spaceFrac (0/1), z: invWidth, w: invHeight
  mode: vec4<f32>,
};
@group(0) @binding(0) var<uniform> bp: BackdropParams;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = clamp(pos.xy * bp.mode.zw, vec2<f32>(0.0), vec2<f32>(1.0));
  let horizon = 0.52;
  let skyCol = mix(
    vec3<f32>(0.52, 0.72, 0.95),
    vec3<f32>(0.10, 0.24, 0.54),
    clamp((horizon - uv.y) * 2.0, 0.0, 1.0),
  );
  let spaceCol = vec3<f32>(0.015, 0.022, 0.045);
  let upper = mix(skyCol, spaceCol, bp.mode.y);
  let groundCol = mix(vec3<f32>(0.34, 0.28, 0.19), vec3<f32>(0.05, 0.19, 0.30), bp.mode.x);
  let lower = mix(groundCol, vec3<f32>(0.04, 0.08, 0.14), bp.mode.y * 0.8);
  let col = select(lower, upper, uv.y < horizon);
  return vec4<f32>(col, 1.0);
}
`;

class WorkbenchBackdropPass implements RenderPass {
  readonly name = 'workbench-backdrop';
  readonly order = 310;
  coalesceTarget = true;
  overWater = 1;
  spaceFrac = 0;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #depthPipeline: GPURenderPipeline | null = null;
  #params: GPUBuffer | null = null;
  #bg: GPUBindGroup | null = null;
  readonly #data = new Float32Array(4);

  async init(device: GPUDevice): Promise<void> {
    this.#device = device;
    const layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    const mod = device.createShaderModule({ label: 'craft-wb.backdrop', code: BACKDROP_WGSL });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    this.#pipeline = await device.createRenderPipelineAsync({
      label: 'craft-wb.backdrop',
      layout: pl,
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    });
    this.#depthPipeline = await device.createRenderPipelineAsync({
      label: 'craft-wb.backdrop-depth',
      layout: pl,
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
    });
    this.#params = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#bg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: { buffer: this.#params } }],
    });
  }

  setRing(): void {}

  encode(ctx: Parameters<RenderPass['encode']>[0]): void {
    if (!this.#device || !this.#pipeline || !this.#depthPipeline || !this.#params || !this.#bg) {
      return;
    }
    this.#data[0] = this.overWater;
    this.#data[1] = this.spaceFrac;
    this.#data[2] = ctx.width > 0 ? 1 / ctx.width : 1 / 1920;
    this.#data[3] = ctx.height > 0 ? 1 / ctx.height : 1 / 1080;
    this.#device.queue.writeBuffer(this.#params, 0, this.#data);
    if (this.coalesceTarget) {
      // Depthless colorView pass: ColorPassCoalescer keeps this open for CraftPass (#331).
      const rp = ctx.encoder.beginRenderPass({
        label: 'craft-wb.backdrop',
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0.1, g: 0.15, b: 0.25, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.setPipeline(this.#pipeline);
      rp.setBindGroup(0, this.#bg);
      rp.draw(3);
      rp.end();
    } else {
      // Depth-attached pass: forces CraftPass onto its standalone loadOp:'load' fallback pass.
      const rp = ctx.encoder.beginRenderPass({
        label: 'craft-wb.backdrop-depth',
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0.1, g: 0.15, b: 0.25, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.setPipeline(this.#depthPipeline);
      rp.setBindGroup(0, this.#bg);
      rp.draw(3);
      rp.end();
    }
  }

  destroy(): void {
    this.#params?.destroy();
    this.#params = null;
    this.#bg = null;
    this.#pipeline = null;
    this.#depthPipeline = null;
    this.#device = null;
  }
}

async function main(): Promise<void> {
  const canvas = document.querySelector('canvas');
  const statsEl = document.getElementById('stats');
  const hudEl = document.getElementById('hud');
  const selPreset = document.getElementById('sel-preset') as HTMLSelectElement | null;
  const selTier = document.getElementById('sel-tier') as HTMLSelectElement | null;
  const btnCoalesce = document.getElementById('btn-coalesce') as HTMLButtonElement | null;
  const btnReduced = document.getElementById('btn-reduced') as HTMLButtonElement | null;
  if (!canvas || !statsEl) return;

  const qs = new URLSearchParams(location.search);
  let preset = (qs.get('preset') as CraftWorkbenchPreset | null) ?? 'flycycle-water';
  if (!(preset in PRESET_TELEMETRY)) preset = 'flycycle-water';
  let quality: Quality = qs.get('tier') === 'low' ? 'low' : 'high';
  let coalesced = qs.get('coalesced') !== '0';
  let reducedMotion = qs.get('reducedMotion') === '1';
  let boostOverride: boolean | undefined;
  let rollOverride: number | undefined;
  const hideHud = qs.get('hud') === '0';
  if (hideHud) {
    statsEl.hidden = true;
    if (hudEl) hudEl.hidden = true;
  }

  const ring = debugRing();
  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, ObsRecord & { k: 'hist' }>();
  const obsErrors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: ring.gen,
      address: `craft:${preset}`,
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
    name: 'craft-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latestHists.set(r.n, r);
        else if (r.k === 'error') obsErrors.push(r.msg);
      }
    },
  });

  const backdrop = new WorkbenchBackdropPass();
  const craftPass = createCraftPass() as CraftPass;
  const view = new FakeView();
  let fatal = '';
  let ready = false;
  let adapterLabel = 'unknown';

  const renderer = new Renderer({
    canvas,
    view,
    flags: new Set([CRAFT_FLAG]),
    passes: [
      { id: 'backdrop', module: { default: () => backdrop } },
      { id: 'craft', module: { default: () => craftPass, flag: CRAFT_FLAG } },
    ],
    quality,
    readable: true,
    onDevice: (gpu) => {
      adapterLabel = `${gpu.info.vendor || 'gpu'} · ${gpu.info.architecture || gpu.info.device || 'webgpu'}`;
    },
    onFatal: (reason) => {
      fatal = reason;
    },
  });

  const applyTelemetry = (): void => {
    const base = PRESET_TELEMETRY[preset];
    backdrop.coalesceTarget = coalesced;
    backdrop.overWater = base.overWater ? 1 : 0;
    backdrop.spaceFrac = preset === 'ship-vacuum' ? 1 : preset === 'ship-mach' ? 0.35 : 0;
    craftPass.setCraftState({
      ...base,
      boostActive: boostOverride !== undefined ? boostOverride : base.boostActive,
      rollRad: rollOverride !== undefined ? rollOverride : base.rollRad,
      reducedMotion,
    });
  };

  let simTimeS = 0;
  let frameCount = 0;

  const syncCanvasSize = (): void => {
    const w = Math.max(1, Math.round(window.innerWidth));
    const h = Math.max(1, Math.round(window.innerHeight));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      renderer.resize(w, h, 1);
    }
  };
  syncCanvasSize();
  window.addEventListener('resize', syncCanvasSize);

  renderer.setRing(ring);
  applyTelemetry();

  try {
    await renderer.start();
    ready = true;
  } catch (err) {
    fatal = err instanceof Error ? err.message : String(err);
    obsErrors.push(fatal);
  }

  if (selPreset) {
    selPreset.value = preset;
    selPreset.addEventListener('change', () => {
      preset = selPreset.value as CraftWorkbenchPreset;
      boostOverride = undefined;
      rollOverride = undefined;
      applyTelemetry();
    });
  }
  if (selTier) {
    selTier.value = quality;
    selTier.addEventListener('change', () => {
      quality = selTier.value === 'low' ? 'low' : 'high';
      renderer.setQuality(quality);
    });
  }
  if (btnCoalesce) {
    btnCoalesce.addEventListener('click', () => {
      coalesced = !coalesced;
      btnCoalesce.textContent = `Coalesced: ${coalesced ? 'ON' : 'OFF'}`;
      applyTelemetry();
    });
  }
  if (btnReduced) {
    btnReduced.addEventListener('click', () => {
      reducedMotion = !reducedMotion;
      btnReduced.textContent = `Reduced motion: ${reducedMotion ? 'ON' : 'OFF'}`;
      applyTelemetry();
    });
  }

  const readHist = (name: string) => {
    const h = latestHists.get(name);
    return h
      ? { count: h.count, p50: h.p50, p95: h.p95, p99: h.p99, max: h.max }
      : { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  };

  (globalThis as Record<string, unknown>).__craftWorkbench = {
    setScene(opts: CraftWorkbenchScene): void {
      if (opts.preset && opts.preset in PRESET_TELEMETRY) preset = opts.preset;
      if (opts.quality === 'low' || opts.quality === 'high') {
        quality = opts.quality;
        renderer.setQuality(quality);
      }
      if (opts.coalesced !== undefined) coalesced = Boolean(opts.coalesced);
      if (opts.reducedMotion !== undefined) reducedMotion = Boolean(opts.reducedMotion);
      boostOverride = opts.boostActive;
      rollOverride = opts.rollRad;
      if (opts.hud !== undefined) {
        statsEl.hidden = !opts.hud;
        if (hudEl) hudEl.hidden = !opts.hud;
      }
      applyTelemetry();
    },
    stepFrames(n: number): void {
      for (let i = 0; i < n; i++) {
        simTimeS += 1 / 60;
        view.set(
          {
            ts0: 0,
            s: simTimeS * 20,
            u: 0,
            h: 12,
            yaw: 0,
            pitch: 0,
            fovRad: 1.1,
            timeS: simTimeS,
          },
          true,
        );
        renderer.frame();
        frameCount++;
      }
    },
    resetHistograms(): void {
      latestHists.clear();
      frameCount = 0;
    },
    stats(): {
      ready: boolean;
      fatal: string;
      adapter: string;
      frames: number;
      errors: string[];
      craft: CraftPassStats;
      hists: Record<string, { count: number; p50: number; p95: number; p99: number; max: number }>;
    } {
      return {
        ready,
        fatal,
        adapter: adapterLabel,
        frames: frameCount,
        errors: obsErrors.slice(),
        craft: craftPass.stats,
        hists: {
          [gpuPassMetric('craft')]: readHist(gpuPassMetric('craft')),
          [gpuPassMetric('workbench-backdrop')]: readHist(gpuPassMetric('workbench-backdrop')),
          [frameMetric('render')]: readHist(frameMetric('render')),
        },
      };
    },
  };

  const loop = (): void => {
    if (ready) {
      simTimeS += 1 / 60;
      view.set(
        { ts0: 0, s: simTimeS * 20, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.1, timeS: simTimeS },
        true,
      );
      renderer.frame();
      frameCount++;
      if (!statsEl.hidden && frameCount % 10 === 0) {
        const g = readHist(gpuPassMetric('craft'));
        const st = craftPass.stats;
        statsEl.textContent = [
          `render-craft · ${adapterLabel} · ${quality} · ${preset}`,
          `active=${st.active} coalesced=${st.coalesced} verts=${st.drawnFrameVerts} trails=${st.drawnTrails}`,
          `boost=${st.boostRamp.toFixed(2)} mach=${st.machGlow.toFixed(2)} skim=${st.skimIntensity.toFixed(2)}`,
          `gpu.craft p50=${g.p50.toFixed(3)} ms p95=${g.p95.toFixed(3)} ms (n=${g.count})`,
        ].join('\n');
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

void main();
