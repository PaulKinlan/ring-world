// Interactive workbench for render-atmosphere (packages/render/workbench/atmosphere.html).
// Runs SkyPass (order 100) + TerrainPass (order 200, streamed from synthetic workers +
// instant coarse tile preload) + AtmospherePass (order 300) together with @arcward/light
// so the terrain-to-sky aerial perspective join can be judged by eye across every preset.
import {
  frameMetric,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  gpuPassMetric,
  OBS_ENDPOINT,
  type ObsRecord,
  type OverviewData,
  PROTOCOL_VERSION,
  type Quality,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { dayLengthS, timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { JobPool } from '@arcward/transport';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass, flag as skyFlag } from '../sky/pass.ts';
import { SKY_PRESETS, type SkyPresetId, skyPresetById } from '../sky/presets.ts';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import { createSelectScratch, selectTilesInto } from '../terrain/select.ts';
import {
  generateSyntheticTile,
  syntheticHeightAt,
  syntheticMaterial,
} from '../terrain/synthetic.ts';
import { flag as atmosFlag, createAtmospherePass } from './pass.ts';

const MIN_ALT_M = 2;
const MAX_ALT_M = 50_000;
const LOG_ALT_SPAN = Math.log10(MAX_ALT_M / MIN_ALT_M);
const DEG = Math.PI / 180;

export interface AtmosSceneOptions {
  preset?: SkyPresetId;
  timeFrac?: number; // 0 = midnight, 0.225 = eclipse/dusk edge, 0.5 = noon
  heightM?: number;
  yaw?: number;
  pitch?: number;
  fovDeg?: number;
  haze?: number;
  enabled?: boolean;
  playing?: boolean;
  hud?: boolean;
}

function altSliderToMetres(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return MIN_ALT_M * 10 ** (c * LOG_ALT_SPAN);
}

function metresToAltSlider(m: number): number {
  const clamped = Math.min(MAX_ALT_M, Math.max(MIN_ALT_M, m));
  return Math.log10(clamped / MIN_ALT_M) / LOG_ALT_SPAN;
}

function formatDistance(m: number): string {
  if (m >= 1e3) return `${(m / 1e3).toFixed(m >= 1e4 ? 0 : 1)} km`;
  return `${m >= 10 ? m.toFixed(0) : m.toFixed(1)} m`;
}

/**
 * Generates an OverviewData map sampled from the same synthetic height/material field as
 * TerrainPass so the analytic sky cylinder behind distant terrain matches terrain albedo seamlessly.
 */
function buildMatchedOverview(ring: RingSpec, width = 1024, height = 32): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const halfW = 0.5 * ring.widthM;
  const ringKey = `${ring.gen}:${ring.seed.toString(16)}`;
  const stepM = Math.max(1000, ring.circumferenceM / width);

  for (let y = 0; y < height; y++) {
    const uNorm = ((y + 0.5) / height) * 2 - 1;
    const uM = uNorm * halfW;
    for (let x = 0; x < width; x++) {
      const sNorm = (x + 0.5) / width;
      const absSM = sNorm * ring.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      const localS = absSM - ts0 * TILE_BASE_M;
      const h = syntheticHeightAt(ring, ts0, localS, uM, stepM);
      const hS = syntheticHeightAt(ring, ts0, localS + 200, uM, stepM);
      const hU = syntheticHeightAt(ring, ts0, localS, uM + 200, stepM);
      const slope = Math.hypot(hS - h, hU - h) / 200;
      const matId = syntheticMaterial(h, slope);
      const mat = DEFAULT_TERRAIN_MATERIALS[matId] ?? DEFAULT_TERRAIN_MATERIALS[2];
      const rgb = mat?.baseColorRGB ?? [0.1, 0.28, 0.06];
      const idx = y * width + x;
      heights[idx] = h;
      albedo[idx * 4] = Math.round(Math.min(1, Math.max(0, rgb[0])) * 255);
      albedo[idx * 4 + 1] = Math.round(Math.min(1, Math.max(0, rgb[1])) * 255);
      albedo[idx * 4 + 2] = Math.round(Math.min(1, Math.max(0, rgb[2])) * 255);
      albedo[idx * 4 + 3] = matId === 0 ? 255 : 0;
    }
  }
  return { ringKey, width, height, rows: [0, height], albedo, heights };
}

export async function mountAtmosphereWorkbench(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) ? v : d;
  };

  const canvas = document.getElementById('atmos-canvas') as HTMLCanvasElement;
  const hudEl = document.getElementById('hud') as HTMLElement;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dockEl = document.getElementById('dock') as HTMLElement;
  const errEl = document.getElementById('err') as HTMLElement;
  const presetsEl = document.getElementById('presets') as HTMLElement;
  const viewsEl = document.getElementById('views') as HTMLElement;
  const atmosToggle = document.getElementById('atmos-on') as HTMLInputElement;
  const timeInput = document.getElementById('time') as HTMLInputElement;
  const timeVal = document.getElementById('time-val') as HTMLElement;
  const playBtn = document.getElementById('play') as HTMLButtonElement;
  const altInput = document.getElementById('alt') as HTMLInputElement;
  const altVal = document.getElementById('alt-val') as HTMLElement;
  const hazeInput = document.getElementById('haze') as HTMLInputElement;
  const hazeVal = document.getElementById('haze-val') as HTMLElement;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;

  const initialPresetId = (q.get('preset') as SkyPresetId | null) ?? 'orbital';
  const startPreset = SKY_PRESETS.some((p) => p.id === initialPresetId)
    ? skyPresetById(initialPresetId)
    : skyPresetById('orbital');

  const quality: Quality = q.get('quality') === 'high' ? 'high' : 'low';

  const state = {
    presetId: startPreset.id,
    spec: startPreset.spec,
    yaw: num('yaw', 0),
    pitch: num('pitch', 0.02),
    fovDeg: num('fov', 68),
    heightM: num('h', 450),
    timeFrac: num('t', 0.5), // 0.5 = noon in @arcward/light
    playing: q.get('still') !== '1' && q.get('play') === '1',
    enabled: q.get('atmos') !== '0',
    hud: q.get('hud') !== '0',
    panRate: 0,
    ready: false,
    fatal: '',
    adapter: '',
    fps: 0,
  };

  initObs({ thread: 'main', dev: true });
  const latest = new Map<string, ObsRecord & { k: 'hist' }>();
  const errors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: state.spec.gen,
      address: `preset:${state.presetId}`,
      quality,
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 5000,
    telemetry: q.get('telemetry') === '1',
    observePage: true,
  });
  hub.addSink({
    name: 'atmos-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latest.set(r.n, r);
        else if (r.k === 'error') errors.push(r.msg);
        else if (r.k === 'event' && r.n === 'gpu' && r.d) {
          state.adapter = String(r.d.description || r.d.vendor || '');
          hub.setContext({ gpu: state.adapter || '?' });
        }
      }
    },
  });

  // --- synthetic terrain worker pool (2 workers) ---
  const workers: Worker[] = [];
  const jobPorts: MessagePort[] = [];
  for (let i = 0; i < 2; i++) {
    const w = new Worker(new URL('../terrain/synthetic.worker.ts', import.meta.url), {
      type: 'module',
    });
    const jobCh = new MessageChannel();
    const obsCh = new MessageChannel();
    hub.addPort(obsCh.port1);
    w.postMessage(
      {
        v: PROTOCOL_VERSION,
        type: 'init',
        index: i,
        flags: [skyFlag, terrainFlag, atmosFlag],
        jobs: jobCh.port2,
        obs: obsCh.port2,
      },
      [jobCh.port2, obsCh.port2],
    );
    workers.push(w);
    jobPorts.push(jobCh.port1);
  }
  const pool = new JobPool<GenJob, GenResult>(jobPorts, { maxInFlightPerWorker: 2 });
  const initialBroadcast: GenBroadcast = {
    v: PROTOCOL_VERSION,
    type: 'setRing',
    spec: state.spec,
  };
  pool.broadcast(initialBroadcast);

  const view = new FakeView();
  const skyPass = createSkyPass();
  const terrainPass = new TerrainPass({ pool, initialQuality: quality });
  const atmosPass = createAtmospherePass();
  atmosPass.setEnabled(state.enabled);

  const renderer = new Renderer({
    canvas,
    flags: new Set([skyFlag, terrainFlag, atmosFlag]),
    quality,
    view,
    readable: q.get('readable') === '1',
    passes: [
      { id: 'sky', module: { default: () => skyPass, flag: skyFlag } },
      { id: 'terrain', module: { default: () => terrainPass, flag: terrainFlag } },
      { id: 'atmosphere', module: { default: () => atmosPass, flag: atmosFlag } },
    ],
    onFatal(reason) {
      state.fatal = reason;
      errEl.textContent = reason;
      errEl.hidden = false;
    },
  });
  renderer.uniforms.lightFill = skyLightFill;
  renderer.setRing(state.spec);

  const scratch = createSelectScratch(512);
  const preloadVisibleTiles = () => {
    const w = Math.max(1, canvas.width || window.innerWidth);
    const h = Math.max(1, canvas.height || window.innerHeight);
    const groundH = syntheticHeightAt(state.spec, 0, 0, 0);
    const camH = Math.max(groundH + 2, state.heightM);
    selectTilesInto(
      {
        ring: state.spec,
        cam: { ts0: 0, s: 0, u: 0, h: camH },
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
        aspect: w / h,
        viewportHeight: h,
        quality,
        refH: groundH,
        frustumCull: true,
      },
      scratch,
    );
    const ringKey = `${state.spec.gen}:${state.spec.seed.toString(16)}`;
    // Preload coarse & horizon tiles synchronously so boundary screenshots never wait on streaming.
    for (let i = 0; i < scratch.count; i++) {
      const key = scratch.tiles[i]?.key;
      if (key && key.level >= 5) {
        terrainPass.preloadTile(generateSyntheticTile(state.spec, ringKey, key));
      }
    }
  };

  const syncView = (jump = true) => {
    const groundH = syntheticHeightAt(state.spec, 0, 0, 0);
    const camH = Math.max(groundH + 2, state.heightM);
    const timeS = timeForDayFraction(state.spec, 0, state.timeFrac);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: camH,
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
        timeS,
      },
      jump,
    );
  };

  const hideAllChrome = q.get('hud') === '0';
  const syncHudVisibility = () => {
    hudEl.hidden = !state.hud;
    statsEl.hidden = !state.hud;
    dockEl.hidden = !state.hud;
    toggleBtn.hidden = hideAllChrome && !state.hud;
    toggleBtn.textContent = state.hud ? 'Hide UI (H)' : 'Show UI (H)';
  };

  const syncControls = () => {
    atmosToggle.checked = state.enabled;
    timeInput.value = String(Math.round(state.timeFrac * 1000));
    const hrs = Math.floor(state.timeFrac * 24) % 24;
    const mins = Math.floor((state.timeFrac * 24 - hrs) * 60);
    const phaseLabel =
      state.spec.light.kind === 'squares'
        ? state.timeFrac > 0.3 && state.timeFrac < 0.7
          ? 'day'
          : state.timeFrac < 0.18 || state.timeFrac > 0.82
            ? 'plate night'
            : 'eclipse edge'
        : state.timeFrac > 0.3 && state.timeFrac < 0.7
          ? 'day'
          : state.timeFrac < 0.2 || state.timeFrac > 0.8
            ? 'night'
            : 'dusk / dawn';
    timeVal.textContent = `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')} · ${phaseLabel}`;
    playBtn.textContent = state.playing ? 'Pause' : 'Play';
    altInput.value = String(Math.round(metresToAltSlider(state.heightM) * 1000));
    altVal.textContent = formatDistance(state.heightM);
    hazeInput.value = String(Math.round(state.spec.atmosphere.haze * 100));
    hazeVal.textContent = state.spec.atmosphere.haze.toFixed(2);
    hudEl.innerHTML =
      `<strong>${skyPresetById(state.presetId).label}</strong> · ` +
      `Atmos: <strong>${state.enabled ? 'ON' : 'OFF'}</strong> · ` +
      `haze ${state.spec.atmosphere.haze.toFixed(2)} · ` +
      `alt ${formatDistance(state.heightM)}`;
    for (const b of presetsEl.querySelectorAll<HTMLButtonElement>('button')) {
      b.dataset.active = b.dataset.id === state.presetId ? '1' : '0';
    }
    syncHudVisibility();
  };

  const applyRing = (spec: RingSpec) => {
    state.spec = spec;
    const broadcast: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(broadcast);
    renderer.setRing(spec);
    skyPass.uploadOverview(buildMatchedOverview(spec));
    preloadVisibleTiles();
    syncView(true);
    syncControls();
  };

  const applyScene = (opts: AtmosSceneOptions) => {
    let ringChanged = false;
    if (opts.preset && SKY_PRESETS.some((p) => p.id === opts.preset)) {
      if (opts.preset !== state.presetId) {
        state.presetId = opts.preset;
        state.spec = skyPresetById(opts.preset).spec;
        ringChanged = true;
      }
    }
    if (typeof opts.haze === 'number' && Number.isFinite(opts.haze)) {
      const clamped = Math.max(0, Math.min(2, opts.haze));
      if (clamped !== state.spec.atmosphere.haze) {
        state.spec = {
          ...state.spec,
          atmosphere: { ...state.spec.atmosphere, haze: clamped },
        };
        ringChanged = true;
      }
    }
    if (typeof opts.timeFrac === 'number' && Number.isFinite(opts.timeFrac)) {
      state.timeFrac = ((opts.timeFrac % 1) + 1) % 1;
    }
    if (typeof opts.heightM === 'number' && Number.isFinite(opts.heightM)) {
      state.heightM = Math.max(MIN_ALT_M, Math.min(MAX_ALT_M, opts.heightM));
    }
    if (typeof opts.yaw === 'number' && Number.isFinite(opts.yaw)) state.yaw = opts.yaw;
    if (typeof opts.pitch === 'number' && Number.isFinite(opts.pitch)) state.pitch = opts.pitch;
    if (typeof opts.fovDeg === 'number' && Number.isFinite(opts.fovDeg)) {
      state.fovDeg = Math.max(25, Math.min(115, opts.fovDeg));
    }
    if (typeof opts.enabled === 'boolean') {
      state.enabled = opts.enabled;
      atmosPass.setEnabled(state.enabled);
    }
    if (typeof opts.playing === 'boolean') state.playing = opts.playing;
    if (typeof opts.hud === 'boolean') state.hud = opts.hud;

    if (ringChanged) applyRing(state.spec);
    else {
      preloadVisibleTiles();
      syncView(true);
      syncControls();
    }
  };

  // Expose __wb BEFORE awaiting renderer.start() so startup failures report fatal immediately.
  const wbHandle = {
    stats() {
      const hists: Record<
        string,
        { count: number; p50: number; p95: number; p99: number; max: number }
      > = {};
      for (const [k, h] of latest) {
        hists[k] = { count: h.count, p50: h.p50, p95: h.p95, p99: h.p99, max: h.max };
      }
      return {
        ready: state.ready,
        fatal: state.fatal,
        fps: state.fps,
        frames: renderer.stats.frames,
        passes: renderer.stats.passes,
        adapter: state.adapter,
        errors: [...errors],
        hists,
        atmos: atmosPass.stats,
        terrain: terrainPass.stats,
      };
    },
    setScene(opts: AtmosSceneOptions) {
      applyScene(opts);
      renderer.frame();
    },
    startPan(radPerSec: number) {
      state.panRate = radPerSec;
    },
    stopPan() {
      state.panRate = 0;
    },
  };
  (globalThis as unknown as { __wb: typeof wbHandle }).__wb = wbHandle;

  // Populate preset & quick-view buttons.
  for (const p of SKY_PRESETS.filter((x) => x.id !== 'bishop')) {
    const btn = document.createElement('button');
    btn.textContent = p.label;
    btn.dataset.id = p.id;
    btn.onclick = () => applyScene({ preset: p.id });
    presetsEl.append(btn);
  }
  const QUICK_VIEWS: readonly { label: string; opts: AtmosSceneOptions }[] = [
    { label: 'Horizon 450 m', opts: { heightM: 450, pitch: 0.02, fovDeg: 68, timeFrac: 0.5 } },
    { label: 'Ridge 1.8 km', opts: { heightM: 1800, pitch: -0.02, fovDeg: 62, timeFrac: 0.5 } },
    { label: 'High 12 km', opts: { heightM: 12000, pitch: -0.08, fovDeg: 65, timeFrac: 0.5 } },
    {
      label: 'Eclipse Edge',
      opts: { preset: 'great', heightM: 500, pitch: 0.03, fovDeg: 68, timeFrac: 0.228 },
    },
    {
      label: 'Orbital Dusk',
      opts: { preset: 'orbital', heightM: 500, pitch: 0.03, timeFrac: 0.25 },
    },
  ];
  for (const qv of QUICK_VIEWS) {
    const btn = document.createElement('button');
    btn.textContent = qv.label;
    btn.onclick = () => applyScene(qv.opts);
    viewsEl.append(btn);
  }

  atmosToggle.onchange = () => applyScene({ enabled: atmosToggle.checked });
  timeInput.oninput = () => applyScene({ timeFrac: Number(timeInput.value) / 1000 });
  playBtn.onclick = () => applyScene({ playing: !state.playing });
  altInput.oninput = () =>
    applyScene({ heightM: altSliderToMetres(Number(altInput.value) / 1000) });
  hazeInput.oninput = () => applyScene({ haze: Number(hazeInput.value) / 100 });
  toggleBtn.onclick = () => applyScene({ hud: !state.hud });

  // Pointer drag look & wheel FOV zoom.
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    state.yaw += dx * 0.004;
    state.pitch = Math.max(-1.45, Math.min(1.45, state.pitch - dy * 0.004));
    syncView(true);
  });
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      applyScene({ fovDeg: state.fovDeg + Math.sign(e.deltaY) * 4 });
    },
    { passive: false },
  );
  window.addEventListener('keydown', (e) => {
    if (e.key === 'a' || e.key === 'A') applyScene({ enabled: !state.enabled });
    else if (e.key === 'h' || e.key === 'H') applyScene({ hud: !state.hud });
  });

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.resize(window.innerWidth, window.innerHeight, dpr);
  };
  window.addEventListener('resize', resize);

  try {
    await renderer.start();
    resize();
    // Wait briefly for passes to finish async init.
    const tEnd = performance.now() + 5000;
    while (renderer.stats.passes.length < 3 && performance.now() < tEnd) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!renderer.stats.passes.includes('atmosphere')) {
      throw new Error(
        `atmosphere pass failed to initialize (passes: ${renderer.stats.passes.join(', ')})`,
      );
    }
    skyPass.uploadOverview(buildMatchedOverview(state.spec));
    preloadVisibleTiles();
    syncView(true);
    syncControls();
    state.ready = true;
  } catch (err) {
    state.fatal = err instanceof Error ? err.message : String(err);
    errEl.textContent = state.fatal;
    errEl.hidden = false;
    return;
  }

  let prevMs = performance.now();
  let fpsCount = 0;
  let fpsStart = prevMs;
  const loop = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - prevMs) / 1000));
    prevMs = now;
    if (state.playing) {
      const dayLen = Math.max(60, dayLengthS(state.spec));
      state.timeFrac = (state.timeFrac + (dt * 1200) / dayLen) % 1;
      syncView(false);
    }
    if (state.panRate !== 0) {
      state.yaw += state.panRate * dt;
      syncView(true);
    }
    renderer.frame(now);
    fpsCount++;
    if (now - fpsStart >= 500) {
      state.fps = (fpsCount * 1000) / (now - fpsStart);
      fpsCount = 0;
      fpsStart = now;
      if (state.hud) {
        const gAtmos = latest.get(gpuPassMetric('atmosphere'));
        const gTerr = latest.get(gpuPassMetric('terrain'));
        const gSky = latest.get(gpuPassMetric('sky'));
        const fCpu = latest.get(frameMetric('render'));
        const ts = terrainPass.stats;
        const as = atmosPass.stats;
        statsEl.textContent =
          `fps          ${state.fps.toFixed(1)}\n` +
          `gpu.atmos    ${gAtmos ? `${gAtmos.p50.toFixed(3)} ms` : 'n/a'}\n` +
          `gpu.terrain  ${gTerr ? `${gTerr.p50.toFixed(3)} ms` : 'n/a'}\n` +
          `gpu.sky      ${gSky ? `${gSky.p50.toFixed(3)} ms` : 'n/a'}\n` +
          `render.frame ${fCpu ? `${fCpu.p50.toFixed(3)} ms` : 'n/a'}\n` +
          `lut rebuilds ${as.lutRebuilds}\n` +
          `tiles        ${ts.drawnTiles}/${ts.selectedTiles}`;
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  window.addEventListener('beforeunload', () => {
    renderer.destroy();
    pool.close();
    for (const w of workers) w.terminate();
  });
}

void mountAtmosphereWorkbench();
