// Interactive workbench controller for render-sky (packages/render/workbench/sky.html).
// Runs the real Renderer + SkyPass on the canvas with preset picker, light scheme toggle,
// time-of-day scrubber, logarithmic camera height slider (2 m to 100,000 km), haze slider,
// drag look, scroll zoom, and obs GPU/CPU telemetry histograms.
import {
  frameMetric,
  gpuPassMetric,
  OBS_ENDPOINT,
  type ObsRecord,
  type RingSpec,
} from '@arcward/core';
import { initObs, startHub } from '@arcward/obs';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { skyDayLengthS, skyLightFill } from './light-compat.ts';
import { createSkyPass, flag as skyFlag } from './pass.ts';
import { SKY_PRESETS, type SkyPresetId, skyPresetById, withLightKind } from './presets.ts';

const MIN_ALT_M = 2;
const MAX_ALT_M = 1e8; // 100,000 km
const LOG_ALT_SPAN = Math.log10(MAX_ALT_M / MIN_ALT_M);
const DEG = Math.PI / 180;

export interface SkySceneOptions {
  preset?: SkyPresetId;
  light?: 'squares' | 'orbital' | 'artificial';
  artificialKind?: 'axis-line' | 'track-sun';
  condition?: number;
  timeFrac?: number;
  heightM?: number;
  yaw?: number;
  pitch?: number;
  fovDeg?: number;
  haze?: number;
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
  if (m >= 1e9) return `${(m / 1e9).toFixed(m >= 1e10 ? 0 : 2)}M km`;
  if (m >= 1e6) return `${(m / 1e6).toFixed(m >= 1e7 ? 0 : 1)}k km`;
  if (m >= 1e3) return `${(m / 1e3).toFixed(m >= 1e4 ? 0 : 1)} km`;
  return `${m >= 10 ? m.toFixed(0) : m.toFixed(1)} m`;
}

/**
 * Maps normalised day fraction `0..1` (0 = local noon, 0.25 = dusk/eclipse edge,
 * 0.5 = midnight, 0.75 = dawn) to `timeS` for the current ring spec.
 */
export function timeSForFraction(spec: RingSpec, frac: number): number {
  const dayS = skyDayLengthS(spec);
  if (spec.light.kind === 'squares' || spec.light.kind === 'artificial') {
    // For squares and artificial (phase = 0), dayFraction = 0 is midnight and 0.5 is noon.
    // Shift by +0.5 so workbench frac = 0 is local noon, 0.25 dusk, 0.5 midnight, 0.75 dawn.
    return ((frac + 0.5) % 1) * dayS;
  }
  return (frac % 1) * dayS;
}

export async function mountSkyWorkbench(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) ? v : d;
  };

  const canvas = document.getElementById('sky-canvas') as HTMLCanvasElement;
  const hudEl = document.getElementById('hud') as HTMLElement;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dockEl = document.getElementById('dock') as HTMLElement;
  const errEl = document.getElementById('err') as HTMLElement;
  const presetsEl = document.getElementById('presets') as HTMLElement;
  const schemesEl = document.getElementById('schemes') as HTMLElement;
  const viewsEl = document.getElementById('views') as HTMLElement;
  const timeInput = document.getElementById('time') as HTMLInputElement;
  const timeVal = document.getElementById('time-val') as HTMLElement;
  const playBtn = document.getElementById('play') as HTMLButtonElement;
  const altInput = document.getElementById('alt') as HTMLInputElement;
  const altVal = document.getElementById('alt-val') as HTMLElement;
  const hazeInput = document.getElementById('haze') as HTMLInputElement;
  const hazeVal = document.getElementById('haze-val') as HTMLElement;
  const artControlsEl = document.getElementById('art-controls') as HTMLElement | null;
  const artKindsEl = document.getElementById('art-kinds') as HTMLElement | null;
  const artCondInput = document.getElementById('art-cond') as HTMLInputElement | null;
  const artCondVal = document.getElementById('art-cond-val') as HTMLElement | null;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;

  const initialPresetId = (q.get('preset') as SkyPresetId | null) ?? 'great';
  const startPreset = SKY_PRESETS.some((p) => p.id === initialPresetId)
    ? skyPresetById(initialPresetId)
    : skyPresetById('great');

  const state = {
    presetId: startPreset.id,
    spec: startPreset.spec,
    yaw: num('yaw', 0),
    pitch: num('pitch', startPreset.defaultPitch),
    fovDeg: num('fov', startPreset.defaultFovDeg),
    timeFrac: num('t', 0),
    heightM: num('h', 320),
    haze: num('haze', startPreset.spec.atmosphere.haze),
    artificialKind: (q.get('art') === 'track-sun' ? 'track-sun' : 'axis-line') as
      | 'axis-line'
      | 'track-sun',
    artificialCond: Math.min(1, Math.max(0, num('cond', 1))),
    playing: q.get('still') !== '1' && !q.has('t'),
    panRadPerSec: 0,
    hudVisible: q.get('hud') !== '0',
  };

  // --- obs telemetry hub (local sink for live histograms, no network spam) ---
  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, ObsRecord & { k: 'hist' }>();
  const errors: string[] = [];
  let adapterDesc = '';
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: state.spec.gen,
      address: 'seed:sky-workbench',
      quality: 'high',
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 10000,
    telemetry: false,
    observePage: false,
  });
  hub.addSink({
    name: 'sky-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latestHists.set(r.n, r);
        else if (r.k === 'error') errors.push(r.msg);
        else if (r.k === 'event' && r.n === 'gpu' && r.d) {
          adapterDesc = String(r.d.description || r.d.vendor || r.d.architecture || '');
        }
      }
    },
  });

  // --- Renderer + SkyPass ---
  const view = new FakeView();
  let ready = false;
  let fatalReason = '';
  const renderer = new Renderer({
    canvas,
    flags: new Set([skyFlag]),
    quality: 'high',
    passes: [{ id: 'sky', module: { flag: skyFlag, default: createSkyPass } }],
    readable: true,
    view,
    input: null,
    onFatal: (reason) => {
      fatalReason = reason;
      errEl.textContent = `WebGPU fatal: ${reason}`;
      errEl.style.display = 'block';
    },
  });
  renderer.uniforms.lightFill = skyLightFill;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.resize(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight), dpr);
  };

  const applySpec = (nextSpec: RingSpec) => {
    state.spec = {
      ...nextSpec,
      atmosphere: { ...nextSpec.atmosphere, haze: state.haze },
    };
    renderer.setRing(state.spec);
  };

  const syncView = () => {
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: state.heightM,
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
        timeS: timeSForFraction(state.spec, state.timeFrac),
      },
      true,
    );
  };

  const applyHudVisibility = () => {
    const disp = state.hudVisible ? '' : 'none';
    hudEl.style.display = disp;
    statsEl.style.display = disp;
    dockEl.style.display = disp;
    toggleBtn.style.display = q.get('hud') === '0' && !state.hudVisible ? 'none' : '';
    toggleBtn.textContent = state.hudVisible ? 'Hide UI (H)' : 'Show UI (H)';
  };

  const renderControls = () => {
    presetsEl.replaceChildren();
    for (const p of SKY_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = p.label;
      btn.setAttribute('aria-pressed', p.id === state.presetId ? 'true' : 'false');
      btn.addEventListener('click', () => {
        state.presetId = p.id;
        state.pitch = p.defaultPitch;
        state.yaw = 0;
        state.fovDeg = p.defaultFovDeg;
        state.haze = p.spec.atmosphere.haze;
        hazeInput.value = String(state.haze);
        applySpec(p.spec);
        renderControls();
      });
      presetsEl.appendChild(btn);
    }

    const schemeDefs: readonly { kind: 'squares' | 'orbital' | 'artificial'; label: string }[] = [
      { kind: 'squares', label: 'Shadow plates' },
      { kind: 'orbital', label: 'Orbiting star' },
      { kind: 'artificial', label: 'Artificial' },
    ];
    schemesEl.replaceChildren();
    for (const s of schemeDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = s.label;
      const disabled = s.kind === 'squares' && state.spec.radiusM < 1e10;
      btn.disabled = disabled;
      btn.setAttribute('aria-pressed', state.spec.light.kind === s.kind ? 'true' : 'false');
      btn.addEventListener('click', () => {
        applySpec(
          withLightKind(
            state.spec,
            s.kind,
            s.kind === 'artificial'
              ? { kind: state.artificialKind, condition: state.artificialCond }
              : undefined,
          ),
        );
        renderControls();
      });
      schemesEl.appendChild(btn);
    }

    if (artControlsEl && artKindsEl) {
      const light = state.spec.light;
      const isArt = light.kind === 'artificial';
      artControlsEl.hidden = !isArt;
      if (artCondInput) artCondInput.disabled = !isArt;
      artKindsEl.replaceChildren();
      if (light.kind === 'artificial') {
        const curArt = light.artificial;
        const artDefs: readonly { kind: 'axis-line' | 'track-sun'; label: string }[] = [
          { kind: 'axis-line', label: 'Axis line' },
          { kind: 'track-sun', label: 'Track sun' },
        ];
        for (const ad of artDefs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = ad.label;
          btn.setAttribute('aria-pressed', curArt.kind === ad.kind ? 'true' : 'false');
          btn.addEventListener('click', () => {
            state.artificialKind = ad.kind;
            applySpec(
              withLightKind(state.spec, 'artificial', {
                kind: state.artificialKind,
                condition: state.artificialCond,
              }),
            );
            renderControls();
          });
          artKindsEl.appendChild(btn);
        }
      }
    }

    const quickViews: readonly { label: string; apply: () => void }[] = [
      {
        label: 'Along arch',
        apply: () => {
          const p = skyPresetById(state.presetId);
          state.yaw = 0;
          state.pitch = p.defaultPitch;
          state.fovDeg = p.defaultFovDeg;
          state.heightM = 320;
        },
      },
      {
        label: 'Straight up',
        apply: () => {
          state.yaw = 0;
          state.pitch = 1.52;
          state.fovDeg = 55;
        },
      },
      {
        label: 'Across to rim',
        apply: () => {
          state.yaw = Math.PI / 2;
          state.pitch = 0.14;
          state.fovDeg = 85;
          state.heightM = 320;
        },
      },
      {
        label: 'Night arch',
        apply: () => {
          const p = skyPresetById(state.presetId);
          state.yaw = 0;
          state.pitch = p.defaultPitch;
          state.fovDeg = p.defaultFovDeg;
          state.timeFrac = 0.5;
          state.playing = false;
        },
      },
      {
        label: '100,000 km',
        apply: () => {
          state.heightM = 1e8;
          state.yaw = 0;
          state.pitch = state.spec.radiusM < 5e7 ? -1.42 : 0.25;
          state.fovDeg = 70;
        },
      },
    ];
    viewsEl.replaceChildren();
    for (const v of quickViews) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = v.label;
      btn.addEventListener('click', () => {
        v.apply();
        syncSliders();
      });
      viewsEl.appendChild(btn);
    }
    syncSliders();
  };

  const syncSliders = () => {
    timeInput.value = state.timeFrac.toFixed(4);
    timeVal.textContent = `${Math.round(state.timeFrac * 100)}%`;
    playBtn.textContent = state.playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
    altInput.value = metresToAltSlider(state.heightM).toFixed(4);
    altVal.textContent = formatDistance(state.heightM);
    hazeInput.value = state.haze.toFixed(2);
    hazeVal.textContent = state.haze.toFixed(2);
    if (artCondInput && artCondVal) {
      artCondInput.value = state.artificialCond.toFixed(2);
      artCondVal.textContent = `${Math.round(state.artificialCond * 100)}%`;
    }
  };

  // --- Pointer drag & zoom ---
  let drag: { x: number; y: number; yaw: number; pitch: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, yaw: state.yaw, pitch: state.pitch };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const scale = (state.fovDeg * DEG) / Math.max(1, canvas.clientHeight);
    state.yaw = drag.yaw - (e.clientX - drag.x) * scale;
    state.pitch = Math.max(-1.55, Math.min(1.55, drag.pitch + (e.clientY - drag.y) * scale));
  });
  const endDrag = () => {
    drag = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      state.fovDeg = Math.max(2, Math.min(110, state.fovDeg * Math.exp(e.deltaY * 0.001)));
    },
    { passive: false },
  );

  // --- Slider & button wiring ---
  timeInput.addEventListener('input', () => {
    state.timeFrac = Number(timeInput.value);
    state.playing = false;
    syncSliders();
  });
  playBtn.addEventListener('click', () => {
    state.playing = !state.playing;
    syncSliders();
  });
  altInput.addEventListener('input', () => {
    state.heightM = altSliderToMetres(Number(altInput.value));
    altVal.textContent = formatDistance(state.heightM);
  });
  hazeInput.addEventListener('input', () => {
    state.haze = Number(hazeInput.value);
    hazeVal.textContent = state.haze.toFixed(2);
    applySpec(state.spec);
  });
  artCondInput?.addEventListener('input', () => {
    state.artificialCond = Math.min(1, Math.max(0, Number(artCondInput.value)));
    if (artCondVal) artCondVal.textContent = `${Math.round(state.artificialCond * 100)}%`;
    if (state.spec.light.kind === 'artificial') {
      applySpec(
        withLightKind(state.spec, 'artificial', {
          kind: state.artificialKind,
          condition: state.artificialCond,
        }),
      );
    }
  });
  toggleBtn.addEventListener('click', () => {
    state.hudVisible = !state.hudVisible;
    applyHudVisibility();
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H') {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      state.hudVisible = !state.hudVisible;
      applyHudVisibility();
    }
  });

  renderControls();
  applyHudVisibility();

  // --- Frame loop & live HUD ---
  let lastMs = performance.now();
  let fps = 0;
  let fpsFrames = 0;
  let fpsStamp = lastMs;

  const updateHud = () => {
    const p = skyPresetById(state.presetId);
    const archDeg = (state.spec.widthM / (2 * state.spec.radiusM)) * (180 / Math.PI);
    const phase =
      state.timeFrac < 0.18 || state.timeFrac > 0.82
        ? 'day'
        : state.timeFrac < 0.32
          ? 'dusk'
          : state.timeFrac < 0.68
            ? 'night'
            : 'dawn';
    const lightLabel =
      state.spec.light.kind === 'artificial'
        ? `artificial · ${state.spec.light.artificial.kind} (${Math.round(state.spec.light.artificial.condition * 100)}%)`
        : state.spec.light.kind;
    hudEl.innerHTML =
      `<strong>${p.label}</strong> · ${lightLabel} · ${phase}<br>` +
      `alt ${formatDistance(state.heightM)} · arch ${archDeg < 1 ? archDeg.toFixed(2) : archDeg.toFixed(1)}° overhead · pitch ${(state.pitch / DEG).toFixed(0)}° · fov ${state.fovDeg.toFixed(0)}°`;

    const gpuSky = latestHists.get(gpuPassMetric('sky'));
    const cpuFrame = latestHists.get(frameMetric('render'));
    const lines = [
      `${fps} fps  ${canvas.width}x${canvas.height}  passes: ${renderer.stats.passes.join(', ') || '-'}`,
      gpuSky
        ? `gpu.sky      p50 ${gpuSky.p50.toFixed(2)}  p95 ${gpuSky.p95.toFixed(2)}  max ${gpuSky.max.toFixed(2)} ms`
        : 'gpu.sky      (waiting for 5 s histogram window / timestamp-query)',
      cpuFrame
        ? `render.frame p50 ${cpuFrame.p50.toFixed(2)}  p95 ${cpuFrame.p95.toFixed(2)} ms`
        : `render.cpu   ${renderer.stats.lastCpuMs.toFixed(2)} ms`,
    ];
    statsEl.textContent = lines.join('\n');
  };

  // Install automation hook BEFORE awaiting renderer.start() so startup failures report
  // fatalReason immediately instead of timing out tools/bench/gpu-checks/render-sky.ts.
  Object.assign(globalThis, {
    __wb: {
      stats: () => ({
        ready,
        fatal: fatalReason,
        fps,
        frames: renderer.stats.frames,
        passes: [...renderer.stats.passes],
        adapter: adapterDesc,
        errors: [...errors],
        hists: Object.fromEntries(latestHists),
      }),
      setScene: (opts: SkySceneOptions) => {
        if (opts.artificialKind !== undefined) state.artificialKind = opts.artificialKind;
        if (opts.condition !== undefined) {
          state.artificialCond = Math.min(1, Math.max(0, opts.condition));
        }
        const artOpts = { kind: state.artificialKind, condition: state.artificialCond };
        if (opts.preset !== undefined) {
          const p = skyPresetById(opts.preset);
          state.presetId = p.id;
          state.haze = opts.haze ?? p.spec.atmosphere.haze;
          applySpec(
            opts.light
              ? withLightKind(p.spec, opts.light, opts.light === 'artificial' ? artOpts : undefined)
              : p.spec,
          );
        } else if (opts.light !== undefined) {
          applySpec(
            withLightKind(
              state.spec,
              opts.light,
              opts.light === 'artificial' ? artOpts : undefined,
            ),
          );
        } else if (
          (opts.artificialKind !== undefined || opts.condition !== undefined) &&
          state.spec.light.kind === 'artificial'
        ) {
          applySpec(withLightKind(state.spec, 'artificial', artOpts));
        }
        if (opts.haze !== undefined) {
          state.haze = opts.haze;
          applySpec(state.spec);
        }
        if (opts.timeFrac !== undefined) state.timeFrac = opts.timeFrac;
        if (opts.heightM !== undefined) state.heightM = opts.heightM;
        if (opts.yaw !== undefined) state.yaw = opts.yaw;
        if (opts.pitch !== undefined) state.pitch = opts.pitch;
        if (opts.fovDeg !== undefined) state.fovDeg = opts.fovDeg;
        if (opts.playing !== undefined) state.playing = opts.playing;
        if (opts.hud !== undefined) {
          state.hudVisible = opts.hud;
          applyHudVisibility();
        }
        renderControls();
        syncView();
        renderer.frame();
        updateHud();
      },
      startPan: (radPerSec: number) => {
        state.panRadPerSec = radPerSec;
      },
      stopPan: () => {
        state.panRadPerSec = 0;
      },
    },
  });

  try {
    await renderer.start();
    new ResizeObserver(resize).observe(canvas);
    resize();
    applySpec(state.spec);
    if (
      q.get('light') === 'orbital' ||
      q.get('light') === 'artificial' ||
      q.get('light') === 'squares'
    ) {
      const l = q.get('light') as 'squares' | 'orbital' | 'artificial';
      applySpec(
        withLightKind(
          state.spec,
          l,
          l === 'artificial'
            ? { kind: state.artificialKind, condition: state.artificialCond }
            : undefined,
        ),
      );
      renderControls();
    }
    syncView();
    // Wait briefly until sky pass finishes async pipeline creation.
    const waitEnd = performance.now() + 10_000;
    while (!renderer.stats.passes.includes('sky') && performance.now() < waitEnd) {
      await new Promise((res) => setTimeout(res, 10));
    }
    ready = renderer.stats.passes.includes('sky');
    if (!ready && !fatalReason) {
      fatalReason = 'sky pass did not initialise within 10 s';
    }
  } catch (e) {
    fatalReason = e instanceof Error ? e.message : String(e);
    errEl.textContent = `WebGPU unavailable: ${fatalReason}`;
    errEl.style.display = 'block';
    return;
  }

  const loop = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - lastMs) / 1000));
    lastMs = now;
    if (state.playing) {
      state.timeFrac = (state.timeFrac + dt / 40) % 1;
      timeInput.value = state.timeFrac.toFixed(4);
      timeVal.textContent = `${Math.round(state.timeFrac * 100)}%`;
    }
    if (state.panRadPerSec !== 0) {
      state.yaw = (state.yaw + state.panRadPerSec * dt) % (2 * Math.PI);
    }
    syncView();
    renderer.frame(now);
    fpsFrames++;
    if (now - fpsStamp >= 500) {
      fps = Math.round((fpsFrames * 1000) / (now - fpsStamp));
      fpsFrames = 0;
      fpsStamp = now;
      updateHud();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
