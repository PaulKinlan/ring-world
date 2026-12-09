// Standalone HDR workbench driving PostPass (`packages/render/workbench/post.html`).
// Generates physically inspired linear HDR scenes (five reference moods plus an EV ramp with
// specular fireflies), runs either the full M1.5 PostPass or M1's plain ToneMap fallback, times
// the post stage via GpuTimer, plots the live 64-bin luminance histogram and exposure sparkline,
// and exposes `globalThis.__wb` for `tools/bench/gpu-checks/render-post.ts`.
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  gpuPassMetric,
  LIGHT_BLOCK_FLOATS,
  OBS_ENDPOINT,
  type Quality,
  type Rgb,
  type RingSpec,
  writeFrameUniforms,
} from '@arcward/core';
import { Hist, type HistSummary, initObs, obs, startHub } from '@arcward/obs';
import { createGpu } from '../device/device.ts';
import { GpuTimer } from '../device/gpu-timer.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { CanvasOutput, type Output, TextureOutput } from '../frame/output.ts';
import { ToneMap } from '../frame/tonemap.ts';
import { skyPresetById } from '../sky/presets.ts';
import { DEFAULT_FIREFLY_STRENGTH } from './bloom.ts';
import { EXPOSURE_STATE_BYTES, HISTOGRAM_BINS, HISTOGRAM_BUFFER_BYTES } from './exposure.ts';
import { createPostPass } from './pass.ts';
import { DEFAULT_POST_DIALS, GRADE_PRESETS, type GradePresetId } from './tonemap.ts';

export type HdrSceneId =
  | 'first-light'
  | 'into-the-star'
  | 'high-day'
  | 'long-dusk'
  | 'from-the-ridge'
  | 'hdr-ramp';

interface ScenePreset {
  readonly id: HdrSceneId;
  readonly label: string;
  readonly sunElRad: number;
  readonly sunAzRad: number;
  readonly defaultYaw: number;
  readonly defaultPitch: number;
  readonly skyScale: number;
  readonly sunRadiance: number;
  readonly groundRadiance: number;
  readonly archRadiance: number;
  readonly haze: number;
  readonly modeIndex: number;
}

const SCENE_PRESETS: readonly ScenePreset[] = [
  {
    id: 'first-light',
    label: 'First light',
    sunElRad: 0.13,
    sunAzRad: Math.PI,
    defaultYaw: 0,
    defaultPitch: 0.12,
    skyScale: 1.4,
    sunRadiance: 650,
    groundRadiance: 0.55,
    archRadiance: 2.1,
    haze: 0.48,
    modeIndex: 0,
  },
  {
    id: 'into-the-star',
    label: 'Into the star',
    sunElRad: 0.11,
    sunAzRad: 0,
    defaultYaw: 0,
    defaultPitch: 0.1,
    skyScale: 1.8,
    sunRadiance: 850,
    groundRadiance: 0.32,
    archRadiance: 1.5,
    haze: 0.62,
    modeIndex: 0,
  },
  {
    id: 'high-day',
    label: 'High day',
    sunElRad: 0.92,
    sunAzRad: 0.6,
    defaultYaw: 0,
    defaultPitch: 0.08,
    skyScale: 4.8,
    sunRadiance: 1200,
    groundRadiance: 2.4,
    archRadiance: 3.4,
    haze: 0.24,
    modeIndex: 0,
  },
  {
    id: 'long-dusk',
    label: 'Long dusk',
    sunElRad: 0.025,
    sunAzRad: 0.35,
    defaultYaw: 0,
    defaultPitch: 0.16,
    skyScale: 0.36,
    sunRadiance: 260,
    groundRadiance: 0.09,
    archRadiance: 1.9,
    haze: 0.72,
    modeIndex: 0,
  },
  {
    id: 'from-the-ridge',
    label: 'From the ridge',
    sunElRad: 0.22,
    sunAzRad: 1.15,
    defaultYaw: 0,
    defaultPitch: -0.06,
    skyScale: 2.3,
    sunRadiance: 780,
    groundRadiance: 0.95,
    archRadiance: 2.8,
    haze: 0.42,
    modeIndex: 0,
  },
  {
    id: 'hdr-ramp',
    label: 'HDR ramp',
    sunElRad: 0.2,
    sunAzRad: 0,
    defaultYaw: 0,
    defaultPitch: 0.1,
    skyScale: 1.0,
    sunRadiance: 600,
    groundRadiance: 0.5,
    archRadiance: 1.0,
    haze: 0.0,
    modeIndex: 1,
  },
];

interface StarOption {
  readonly id: string;
  readonly label: string;
  readonly colorRGB: Rgb;
  readonly luminositySun: number;
  readonly angularRadiusRad: number;
}

const STAR_OPTIONS: readonly StarOption[] = [
  {
    id: 'yellow',
    label: 'Yellow (G)',
    colorRGB: [1.0, 0.882, 0.828],
    luminositySun: 1.0,
    angularRadiusRad: 0.012,
  },
  {
    id: 'orange',
    label: 'Orange (K)',
    colorRGB: [1.0, 0.732, 0.503],
    luminositySun: 0.3,
    angularRadiusRad: 0.015,
  },
  {
    id: 'red',
    label: 'Red (M)',
    colorRGB: [1.0, 0.522, 0.195],
    luminositySun: 0.03,
    angularRadiusRad: 0.019,
  },
  {
    id: 'white',
    label: 'White (F/A)',
    colorRGB: [0.829, 0.842, 1.0],
    luminositySun: 6.0,
    angularRadiusRad: 0.009,
  },
  {
    id: 'binary',
    label: 'Binary (G+K)',
    colorRGB: [1.0, 0.901, 0.876],
    luminositySun: 1.5,
    angularRadiusRad: 0.012,
  },
];

const HDR_TEST_SCENE_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct SceneParams {
  // x: skyScale, y: sunRadiance, z: groundRadiance, w: archRadiance
  radiance: vec4<f32>,
  // x: haze, y: modeIndex (0 = landscape, 1 = EV ramp), z: starEnabled (0/1), w: timeS
  flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sp: SceneParams;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}

fn hash2(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453123);
}

fn valueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash2(i), hash2(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(hash2(i + vec2<f32>(0.0, 1.0)), hash2(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

fn renderRamp(uv: vec2<f32>, px: vec2<i32>) -> vec3<f32> {
  // Top strip: 16 EV steps from -5 to +10 EV.
  if (uv.y < 0.28) {
    let stepIdx = floor(uv.x * 16.0);
    let ev = -5.0 + stepIdx;
    return vec3<f32>(exp2(ev));
  }
  // Upper-middle: smooth continuous greyscale gradient across -4..+6 EV.
  if (uv.y < 0.46) {
    return vec3<f32>(exp2(mix(-4.0, 6.0, uv.x)));
  }
  // Lower-middle: chromatic HDR swatches + glowing disc for bloom smoothness check.
  if (uv.y < 0.74) {
    let colIdx = i32(floor(uv.x * 6.0));
    var base = vec3<f32>(0.5);
    if (colIdx == 0) { base = vec3<f32>(0.62, 0.14, 0.09); }
    else if (colIdx == 1) { base = vec3<f32>(0.36, 0.42, 0.12); }
    else if (colIdx == 2) { base = vec3<f32>(0.14, 0.34, 0.65); }
    else if (colIdx == 3) { base = vec3<f32>(0.95, 0.68, 0.28); }
    else if (colIdx == 4) { base = vec3<f32>(0.55, 0.24, 0.42); }
    else { base = vec3<f32>(0.85, 0.88, 0.94); }
    let t = (uv.y - 0.46) / 0.28;
    var c = base * exp2(mix(2.5, -2.5, t));
    let dDisc = length((uv - vec2<f32>(0.82, 0.6)) * vec2<f32>(1.777, 1.0));
    if (dDisc < 0.025) {
      c = frame.sunColor.rgb * 180.0;
    }
    return c;
  }
  // Bottom strip: dark midground seeded with isolated 1-pixel specular fireflies (900 radiance).
  var bg = vec3<f32>(0.08, 0.10, 0.14);
  if ((px.x % 48 == 24) && (px.y % 48 == 24)) {
    bg = vec3<f32>(900.0, 820.0, 700.0);
  }
  return bg;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (sp.flags.y > 0.5) {
    return vec4<f32>(renderRamp(in.uv, vec2<i32>(in.pos.xy)), 1.0);
  }

  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let wp = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let d = normalize(wp.xyz / wp.w);
  let sunDir = normalize(frame.sunDir.xyz);
  let starCol = frame.sunColor.rgb;
  let elev = d.z; // Arcward local +z is up.
  let az = atan2(d.y, d.x);

  // Sky gradient tinted by star warmth near the star and Rayleigh blue overhead.
  let horizonT = pow(1.0 - clamp(max(elev, 0.0), 0.0, 1.0), 3.6);
  let zenithCol = vec3<f32>(0.11, 0.28, 0.68) * sp.radiance.x;
  let horizonCol = mix(vec3<f32>(0.62, 0.72, 0.88), starCol * vec3<f32>(1.35, 0.88, 0.56), 0.45 + 0.4 * sp.flags.x) * sp.radiance.x;
  var col = mix(zenithCol, horizonCol, horizonT);

  // Subtle sunlit clouds.
  if (elev > 0.01) {
    let cloudUv = d.xy / max(elev + 0.12, 0.12) * 1.4 + vec2<f32>(sp.flags.w * 0.01, 0.0);
    let n = valueNoise(cloudUv) * 0.6 + valueNoise(cloudUv * 2.4 + 3.1) * 0.4;
    let cMask = smoothstep(0.56, 0.82, n) * smoothstep(0.01, 0.18, elev);
    let mu = max(dot(d, sunDir), 0.0);
    let cloudLit = mix(zenithCol * 0.45, starCol * sp.radiance.x * (1.8 + pow(mu, 6.0) * 5.0), smoothstep(0.55, 0.85, n));
    col = mix(col, cloudLit, cMask * 0.78);
  }

  // Rising ringworld arch ribbon sweeping across the +x/-x meridian.
  if (elev > 0.0) {
    let archHalfW = mix(0.055, 0.022, clamp(elev, 0.0, 1.0));
    let bandDist = abs(d.y);
    let archMask = 1.0 - smoothstep(archHalfW * 0.8, archHalfW, bandDist);
    let archDetail = 0.72 + 0.28 * valueNoise(vec2<f32>(elev * 14.0, d.y * 42.0));
    let archCol = mix(vec3<f32>(0.42, 0.56, 0.68), starCol * 1.1, 0.45) * sp.radiance.w * archDetail;
    let hazeFade = smoothstep(0.01, 0.26, elev);
    col = mix(col, archCol, archMask * hazeFade * 0.88);
  }

  // Soft Mie glow & blinding star disc.
  let cosMu = dot(d, sunDir);
  let mu = max(cosMu, 0.0);
  let haloWide = select(0.0, pow(max(mu, 1e-6), 18.0), mu > 1e-6);
  let haloCore = select(0.0, pow(max(mu, 1e-6), 220.0), mu > 1e-6);
  col += starCol * haloWide * sp.radiance.x * (0.6 + sp.flags.x * 1.6);
  col += starCol * haloCore * sp.radiance.x * 4.5;
  let ang = acos(clamp(cosMu, -1.0, 1.0));
  if (sp.flags.z > 0.5 && ang < frame.sunColor.w) {
    let limb = sqrt(max(1.0 - (ang / frame.sunColor.w) * (ang / frame.sunColor.w), 0.0));
    col = starCol * sp.radiance.y * (0.65 + 0.35 * limb);
  }

  // Layered landscape + curved valley lake below the horizon.
  let ridge1 = 0.015 + 0.045 * valueNoise(vec2<f32>(az * 5.0 + 1.2, 2.0)) + 0.018 * valueNoise(vec2<f32>(az * 13.0, 5.0));
  if (elev < ridge1) {
    let dist = clamp(0.08 / max(ridge1 - elev, 0.008), 0.2, 12.0);
    let gx = d.x / max(-elev + 0.02, 0.02);
    let gy = d.y / max(-elev + 0.02, 0.02);
    let p = vec2<f32>(gx, gy);
    let n1 = valueNoise(p * 0.35 + vec2<f32>(1.7, 4.2));
    let n2 = valueNoise(p * 1.15 - vec2<f32>(2.4, 0.9));
    let nearGrass = mix(vec3<f32>(0.18, 0.27, 0.08), vec3<f32>(0.42, 0.34, 0.11), smoothstep(0.32, 0.72, n1));
    let canopy = mix(nearGrass, vec3<f32>(0.38, 0.11, 0.06), smoothstep(0.54, 0.78, n2));
    var ground = canopy * starCol * sp.radiance.z * (0.55 + 0.95 * max(sunDir.z, 0.15));
    let shoreWave = (valueNoise(vec2<f32>(gx * 0.22, 1.3)) - 0.5) * 0.16;
    let basin = abs(d.y + 0.03 + shoreWave) / mix(0.06, 0.26, clamp((-elev - 0.015) / 0.22, 0.0, 1.0));
    let lakeFade = (1.0 - smoothstep(0.72, 1.0, basin)) * (1.0 - smoothstep(-0.04, -0.012, elev)) * smoothstep(-0.26, -0.19, elev);
    if (lakeFade > 0.001) {
      let reflDir = normalize(vec3<f32>(d.x, d.y + (n2 - 0.5) * 0.015, max(-d.z, 0.02)));
      let reflMu = max(dot(reflDir, sunDir), 0.0);
      let glitter = select(0.0, pow(max(reflMu, 1e-6), 180.0), reflMu > 1e-6) * sp.radiance.y * 0.08;
      let waterCol = mix(vec3<f32>(0.02, 0.09, 0.11) * sp.radiance.z, horizonCol * 0.78 + starCol * glitter, 0.62);
      ground = mix(ground, waterCol, lakeFade);
    }
    let aerial = clamp(1.0 - exp(-dist * (0.14 + sp.flags.x * 0.28)), 0.0, 0.92);
    col = mix(ground, horizonCol * 0.88, aerial);
  }

  return vec4<f32>(max(col, vec3<f32>(0.0)), 1.0);
}
`;

export interface ExposureSamplePoint {
  readonly tS: number;
  readonly yaw: number;
  readonly adapted: number;
  readonly target: number;
}

export async function mountPostWorkbench(): Promise<void> {
  const qs = new URLSearchParams(location.search);
  const canvas = document.getElementById('post-canvas') as HTMLCanvasElement;
  const histCanvas = document.getElementById('hist-canvas') as HTMLCanvasElement | null;
  const hud = document.getElementById('hud') as HTMLElement;
  const rightPanel = document.getElementById('right-panel') as HTMLElement | null;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dock = document.getElementById('dock') as HTMLElement;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;
  const errEl = document.getElementById('err') as HTMLElement;

  let hudVisible = qs.get('hud') !== '0';
  const syncHudVisibility = () => {
    hud.style.display = hudVisible ? '' : 'none';
    if (rightPanel) rightPanel.style.display = hudVisible ? '' : 'none';
    statsEl.style.display = hudVisible ? '' : 'none';
    dock.style.display = hudVisible ? '' : 'none';
    toggleBtn.textContent = hudVisible ? 'Hide UI (H)' : 'Show UI (H)';
  };
  syncHudVisibility();
  toggleBtn.addEventListener('click', () => {
    hudVisible = !hudVisible;
    syncHudVisibility();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H') {
      hudVisible = !hudVisible;
      syncHudVisibility();
    }
  });

  const state = {
    ready: false,
    fatal: '',
    sceneId: (qs.get('scene') as HdrSceneId) || 'first-light',
    starId: 'yellow',
    gradeId: 'arcward-default' as GradePresetId,
    mode: 'post' as 'post' | 'm1-fallback',
    quality: 'high' as Quality,
    yaw: 0,
    pitch: 0.12,
    fovDeg: 68,
    starEnabled: true,
    autoExposure: true,
    manualExposure: 1.0,
    exposureComp: 0.0,
    bloom: DEFAULT_POST_DIALS.bloom,
    firefly: DEFAULT_FIREFLY_STRENGTH,
    wbStrength: DEFAULT_POST_DIALS.whiteBalanceStrength,
    lift: 0.0,
    gamma: 1.0,
    gain: 1.0,
    saturation: DEFAULT_POST_DIALS.saturation,
    vignette: DEFAULT_POST_DIALS.vignette,
    grain: DEFAULT_POST_DIALS.grain,
    still: qs.get('still') === '1',
    frames: 0,
    fps: 0,
    adapter: '',
    errors: [] as string[],
    exposure: { adapted: 1, prev: 1, target: 1, log2Lum: -2.47 },
    sweepActive: false,
    sweepStartMs: 0,
    trace: [] as ExposureSamplePoint[],
  };

  const sceneById = (id: HdrSceneId): ScenePreset =>
    SCENE_PRESETS.find((s) => s.id === id) ?? (SCENE_PRESETS[0] as ScenePreset);
  const starById = (id: string): StarOption =>
    STAR_OPTIONS.find((s) => s.id === id) ?? (STAR_OPTIONS[0] as StarOption);

  const buildRing = (): RingSpec => {
    const base = skyPresetById('tuned').spec;
    const star = starById(state.starId);
    return {
      ...base,
      star: {
        starClass: star.id,
        luminositySun: star.luminositySun,
        colorRGB: star.colorRGB,
        angularRadiusRad: star.angularRadiusRad,
      },
    };
  };

  const fail = (msg: string) => {
    state.fatal = msg;
    errEl.style.display = 'block';
    errEl.textContent = msg;
  };

  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, HistSummary>();
  const windowHists = new Map<string, Hist>();
  // Mirror per-sample additions before the recorder's 1 s flush resets obs histograms so
  // multi-second benchmark windows preserve full sample counts and tail spikes.
  const trackHist = (name: string): void => {
    const src = obs.hist(name);
    const dst = new Hist(name);
    const origAdd = src.add.bind(src);
    src.add = (ms: number) => {
      origAdd(ms);
      dst.add(ms);
    };
    windowHists.set(name, dst);
  };
  trackHist(gpuPassMetric('scene'));
  trackHist(gpuPassMetric('post'));
  const snapshotHists = (): Record<string, HistSummary> => {
    const merged: Record<string, HistSummary> = Object.fromEntries(latestHists);
    for (const [name, hist] of windowHists) {
      if (hist.count > 0) merged[name] = hist.summary();
    }
    return merged;
  };
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: buildRing().gen,
      address: 'seed:post-workbench',
      quality: 'high',
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 1000,
    telemetry: false,
    observePage: false,
  });
  hub.addSink({
    name: 'post-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latestHists.set(r.n, r);
        else if (r.k === 'error') state.errors.push(r.msg);
      }
    },
  });

  // Expose automation hook early so fatal startup errors surface immediately instead of timing out.
  const wbHandle: Record<string, unknown> = {
    stats() {
      return {
        ready: state.ready,
        fatal: state.fatal,
        fps: state.fps,
        frames: state.frames,
        adapter: state.adapter,
        quality: state.quality,
        width: 0,
        height: 0,
        mode: state.mode,
        yaw: state.yaw,
        exposure: state.exposure,
        errors: state.errors.slice(),
        hists: snapshotHists(),
        trace: state.trace.slice(),
      };
    },
  };
  Object.assign(globalThis, { __wb: wbHandle });

  let gpu: Awaited<ReturnType<typeof createGpu>>;
  try {
    gpu = await createGpu();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return;
  }
  const { device } = gpu;
  state.adapter =
    `${gpu.info.vendor ?? ''} ${gpu.info.architecture ?? ''} ${gpu.info.description ?? ''}`.trim();
  device.addEventListener('uncapturederror', (e) => {
    state.errors.push(e.error.message);
  });

  const preferredFormat = navigator.gpu.getPreferredCanvasFormat();
  let output: Output;
  try {
    output = new CanvasOutput(canvas, device, preferredFormat, true);
  } catch {
    output = new TextureOutput(device, window.innerWidth || 1280, window.innerHeight || 720);
  }

  const postPass = createPostPass();
  await postPass.init(device, buildRing());
  const frameBuf = device.createBuffer({
    label: 'wb.post.frame',
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const m1Fallback = new ToneMap(device, output.format, frameBuf);
  const sceneParamsBuf = device.createBuffer({
    label: 'wb.post.sceneParams',
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const sceneMod = device.createShaderModule({ label: 'wb.post.scene', code: HDR_TEST_SCENE_WGSL });
  const scenePipe = device.createRenderPipeline({
    label: 'wb.post.scene',
    layout: 'auto',
    vertex: { module: sceneMod, entryPoint: 'vs' },
    fragment: { module: sceneMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list' },
  });
  const sceneBg = device.createBindGroup({
    layout: scenePipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: frameBuf } },
      { binding: 1, resource: { buffer: sceneParamsBuf } },
    ],
  });

  const timer = new GpuTimer(device, gpu.timestamps);
  timer.setSegments(['scene', 'post']);

  const expReadBuf = device.createBuffer({
    size: EXPOSURE_STATE_BYTES,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const histReadBuf = device.createBuffer({
    size: HISTOGRAM_BUFFER_BYTES,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  let readbackPending = false;
  const lastBins = new Uint32Array(HISTOGRAM_BINS);
  const expHistory: number[] = [];

  let hdrTex: GPUTexture | null = null;
  let hdrView: GPUTextureView | null = null;
  let width = 0;
  let height = 0;
  const ensureSize = () => {
    const w = Math.max(1, Math.round(window.innerWidth));
    const h = Math.max(1, Math.round(window.innerHeight));
    if (hdrTex && w === width && h === height) return;
    width = w;
    height = h;
    output.resize(w, h);
    hdrTex?.destroy();
    hdrTex = device.createTexture({
      label: 'wb.post.hdr',
      size: { width: w, height: h },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    hdrView = hdrTex.createView();
  };

  const applyDials = () => {
    const grade = GRADE_PRESETS[state.gradeId];
    postPass.setDials({
      autoExposure: state.autoExposure,
      manualExposure: state.manualExposure,
      exposureCompensation: state.exposureComp,
      bloom: state.bloom,
      whiteBalanceStrength: state.wbStrength,
      shadowTint: grade.shadowTint,
      highlightTint: grade.highlightTint,
      lift: [grade.lift[0] + state.lift, grade.lift[1] + state.lift, grade.lift[2] + state.lift],
      gamma: [
        grade.gamma[0] * state.gamma,
        grade.gamma[1] * state.gamma,
        grade.gamma[2] * state.gamma,
      ],
      gain: [grade.gain[0] * state.gain, grade.gain[1] * state.gain, grade.gain[2] * state.gain],
      saturation: state.saturation,
      vignette: state.vignette,
      grain: state.still ? 0 : state.grain,
    });
    postPass.setBloomTuning(state.firefly);
  };
  applyDials();

  // Pointer drag pan for interactive inspection.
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
    state.yaw -= (e.clientX - lastX) * 0.005;
    state.pitch = Math.max(-0.9, Math.min(1.2, state.pitch - (e.clientY - lastY) * 0.004));
    lastX = e.clientX;
    lastY = e.clientY;
  });
  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // Build dock buttons & bind range inputs.
  const bindButtons = (
    containerId: string,
    items: readonly { id: string; label: string }[],
    getCurrent: () => string,
    onSelect: (id: string) => void,
  ) => {
    const el = document.getElementById(containerId);
    if (!el) return () => {};
    const btns: { id: string; btn: HTMLButtonElement }[] = [];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        onSelect(item.id);
        refresh();
      });
      el.appendChild(btn);
      btns.push({ id: item.id, btn });
    }
    const refresh = () => {
      const cur = getCurrent();
      for (const b of btns) b.btn.setAttribute('aria-pressed', String(b.id === cur));
    };
    refresh();
    return refresh;
  };

  const refreshScenes = bindButtons(
    'scenes',
    SCENE_PRESETS,
    () => state.sceneId,
    (id) => {
      state.sceneId = id as HdrSceneId;
      const sc = sceneById(state.sceneId);
      state.yaw = sc.defaultYaw;
      state.pitch = sc.defaultPitch;
    },
  );
  const refreshStars = bindButtons(
    'stars',
    STAR_OPTIONS,
    () => state.starId,
    (id) => {
      state.starId = id;
      postPass.setRing(buildRing());
      applyDials();
    },
  );
  const applyGradeState = (id: GradePresetId) => {
    state.gradeId = id;
    const g = GRADE_PRESETS[id];
    state.saturation = g.saturation;
    state.vignette = g.vignette;
    state.lift = 0;
    state.gamma = 1;
    state.gain = 1;
  };
  const refreshGrades = bindButtons(
    'grades',
    Object.values(GRADE_PRESETS),
    () => state.gradeId,
    (id) => {
      applyGradeState(id as GradePresetId);
      applyDials();
      syncSliders();
    },
  );
  const refreshModes = bindButtons(
    'modes',
    [
      { id: 'post', label: 'M1.5 Post' },
      { id: 'm1-fallback', label: 'M1 Plain' },
    ],
    () => state.mode,
    (id) => {
      state.mode = id as 'post' | 'm1-fallback';
    },
  );
  const refreshQuality = bindButtons(
    'quality',
    [
      { id: 'low', label: 'Laptop' },
      { id: 'high', label: 'Hero' },
    ],
    () => state.quality,
    (id) => {
      state.quality = id as Quality;
    },
  );

  const sliderBindings: Array<{
    id: string;
    fmt: (v: number) => string;
    get: () => number;
    set: (v: number) => void;
  }> = [
    {
      id: 'ev-comp',
      fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV`,
      get: () => state.exposureComp,
      set: (v) => {
        state.exposureComp = v;
      },
    },
    {
      id: 'bloom',
      fmt: (v) => `${v.toFixed(2)}×`,
      get: () => state.bloom,
      set: (v) => {
        state.bloom = v;
      },
    },
    {
      id: 'firefly',
      fmt: (v) => v.toFixed(2),
      get: () => state.firefly,
      set: (v) => {
        state.firefly = v;
      },
    },
    {
      id: 'wb',
      fmt: (v) => `${Math.round(v * 100)}%`,
      get: () => state.wbStrength,
      set: (v) => {
        state.wbStrength = v;
      },
    },
    {
      id: 'lift',
      fmt: (v) => v.toFixed(3),
      get: () => state.lift,
      set: (v) => {
        state.lift = v;
      },
    },
    {
      id: 'gamma',
      fmt: (v) => v.toFixed(2),
      get: () => state.gamma,
      set: (v) => {
        state.gamma = v;
      },
    },
    {
      id: 'gain',
      fmt: (v) => v.toFixed(2),
      get: () => state.gain,
      set: (v) => {
        state.gain = v;
      },
    },
    {
      id: 'sat',
      fmt: (v) => v.toFixed(2),
      get: () => state.saturation,
      set: (v) => {
        state.saturation = v;
      },
    },
    {
      id: 'vig',
      fmt: (v) => v.toFixed(2),
      get: () => state.vignette,
      set: (v) => {
        state.vignette = v;
      },
    },
    {
      id: 'grain',
      fmt: (v) => `${v.toFixed(2)}×`,
      get: () => state.grain,
      set: (v) => {
        state.grain = v;
      },
    },
  ];
  for (const b of sliderBindings) {
    const input = document.getElementById(b.id) as HTMLInputElement | null;
    const out = document.getElementById(`${b.id}-val`);
    input?.addEventListener('input', () => {
      const v = Number(input.value);
      b.set(v);
      if (out) out.textContent = b.fmt(v);
      applyDials();
    });
  }
  const syncSliders = () => {
    for (const b of sliderBindings) {
      const input = document.getElementById(b.id) as HTMLInputElement | null;
      const out = document.getElementById(`${b.id}-val`);
      const v = b.get();
      if (input) input.value = String(v);
      if (out) out.textContent = b.fmt(v);
    }
    const autoBtn = document.getElementById('auto-exp');
    autoBtn?.setAttribute('aria-pressed', String(state.autoExposure));
  };
  document.getElementById('auto-exp')?.addEventListener('click', () => {
    state.autoExposure = !state.autoExposure;
    applyDials();
    syncSliders();
  });
  document.getElementById('reset-exp')?.addEventListener('click', () => {
    postPass.resetExposure();
  });
  syncSliders();

  const drawHistogram = () => {
    if (!histCanvas || !hudVisible) return;
    const ctx2d = histCanvas.getContext('2d');
    if (!ctx2d) return;
    const cw = histCanvas.width;
    const ch = histCanvas.height;
    ctx2d.clearRect(0, 0, cw, ch);
    ctx2d.fillStyle = 'rgba(8, 12, 20, 0.72)';
    ctx2d.fillRect(0, 0, cw, ch);
    let maxBin = 1;
    for (let i = 0; i < HISTOGRAM_BINS; i++) {
      const c = lastBins[i] ?? 0;
      if (c > maxBin) maxBin = c;
    }
    const barW = cw / HISTOGRAM_BINS;
    ctx2d.fillStyle = 'rgba(124, 180, 255, 0.78)';
    for (let i = 0; i < HISTOGRAM_BINS; i++) {
      const hFrac = (lastBins[i] ?? 0) / maxBin;
      const bh = hFrac * (ch - 14);
      ctx2d.fillRect(i * barW, ch - bh, Math.max(1, barW - 0.5), bh);
    }
    if (expHistory.length > 1) {
      ctx2d.strokeStyle = '#ffd166';
      ctx2d.lineWidth = 1.5;
      ctx2d.beginPath();
      for (let i = 0; i < expHistory.length; i++) {
        const x = (i / Math.max(1, expHistory.length - 1)) * cw;
        const ev = Math.log2(Math.max(expHistory[i] ?? 1, 1e-4));
        const y = ch - Math.max(0.05, Math.min(0.95, (ev + 6) / 12)) * ch;
        if (i === 0) ctx2d.moveTo(x, y);
        else ctx2d.lineTo(x, y);
      }
      ctx2d.stroke();
    }
  };

  const view = emptyViewState();
  const vp = mat4();
  const invVp = mat4();
  const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
  const sceneData = new Float32Array(8);
  const lightZero = new Float32Array(LIGHT_BLOCK_FLOATS);
  const startMs = performance.now();
  let fpsCount = 0;
  let fpsStamp = startMs;

  const renderFrame = (nowMs: number) => {
    ensureSize();
    if (!hdrView) return;
    obs.frame();
    const sc = sceneById(state.sceneId);
    const star = starById(state.starId);
    if (state.sweepActive) {
      const elapsedS = (nowMs - state.sweepStartMs) * 0.001;
      // Smooth sweep: away from star (pi) -> straight into star (0) -> back away (pi) over 6 s.
      state.yaw = Math.PI * 0.5 * (1 + Math.cos((elapsedS * Math.PI) / 3));
      state.pitch = sc.sunElRad;
    }

    const ce = Math.cos(sc.sunElRad);
    const sunDir: [number, number, number] = [
      ce * Math.cos(sc.sunAzRad),
      ce * Math.sin(sc.sunAzRad),
      Math.sin(sc.sunElRad),
    ];
    view.yaw = state.yaw;
    view.pitch = state.pitch;
    view.fovRad = (state.fovDeg * Math.PI) / 180;
    viewProjection(view.yaw, view.pitch, view.fovRad, width / height, vp);
    invert(vp, invVp);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 2],
        ring: [1e8, 2e7, 3.5e5, 1],
        cameraRing: [0, 0, 2, 0],
        sunDir: [sunDir[0], sunDir[1], sunDir[2], state.starEnabled ? 1 : 0],
        sunColor: [star.colorRGB[0], star.colorRGB[1], star.colorRGB[2], star.angularRadiusRad],
        light: lightZero,
        viewport: [width, height, 1 / width, 1 / height],
        time: [(nowMs - startMs) * 0.001, 0.25, state.frames % 16777216, 1.0],
      },
      frameData,
    );
    device.queue.writeBuffer(frameBuf, 0, frameData);

    sceneData[0] = sc.skyScale;
    sceneData[1] = sc.sunRadiance;
    sceneData[2] = sc.groundRadiance;
    sceneData[3] = sc.archRadiance;
    sceneData[4] = sc.haze;
    sceneData[5] = sc.modeIndex;
    sceneData[6] = state.starEnabled ? 1 : 0;
    sceneData[7] = state.still ? 0 : (nowMs - startMs) * 0.001;
    device.queue.writeBuffer(sceneParamsBuf, 0, sceneData);

    const outTex = output.current();
    const outView = outTex.createView();
    const encoder = device.createCommandEncoder({ label: 'wb.post' });
    const passEncoder = timer.begin(encoder);

    timer.beginSegment(0);
    const sp = passEncoder.beginRenderPass({
      label: 'wb.hdr-scene',
      colorAttachments: [
        {
          view: hdrView,
          loadOp: 'clear',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: 'store',
        },
      ],
    });
    sp.setPipeline(scenePipe);
    sp.setBindGroup(0, sceneBg);
    sp.draw(3);
    sp.end();

    timer.beginSegment(1);
    if (state.mode === 'post') {
      postPass.encodePost({
        encoder: passEncoder,
        frameUniforms: frameBuf,
        sourceView: hdrView,
        sourceWidth: width,
        sourceHeight: height,
        outputView: outView,
        outputTexture: outTex,
        outputFormat: output.format,
        quality: state.quality,
        frameIndex: state.still ? 0 : state.frames,
      });
    } else {
      m1Fallback.encode(passEncoder, hdrView, outView);
    }
    timer.endSegment();
    timer.resolve(encoder);

    const expBuf = postPass.exposureStateBuffer;
    const histBuf = postPass.histogramBuffer;
    const captureDiag = !readbackPending && state.mode === 'post' && expBuf && histBuf;
    if (captureDiag) {
      encoder.copyBufferToBuffer(expBuf, 0, expReadBuf, 0, EXPOSURE_STATE_BYTES);
      encoder.copyBufferToBuffer(histBuf, 0, histReadBuf, 0, HISTOGRAM_BUFFER_BYTES);
    }

    device.queue.submit([encoder.finish()]);
    timer.afterSubmit();
    state.frames++;
    state.ready = true;

    if (captureDiag) {
      readbackPending = true;
      const sampleYaw = state.yaw;
      const sampleT = (nowMs - state.sweepStartMs) * 0.001;
      const recording = state.sweepActive;
      Promise.all([expReadBuf.mapAsync(GPUMapMode.READ), histReadBuf.mapAsync(GPUMapMode.READ)])
        .then(() => {
          const ef = new Float32Array(expReadBuf.getMappedRange());
          state.exposure = {
            adapted: ef[0] ?? 1,
            prev: ef[1] ?? 1,
            target: ef[2] ?? 1,
            log2Lum: ef[3] ?? 0,
          };
          const hb = new Uint32Array(histReadBuf.getMappedRange());
          lastBins.set(hb);
          expHistory.push(state.exposure.adapted);
          if (expHistory.length > 120) expHistory.shift();
          if (recording) {
            state.trace.push({
              tS: sampleT,
              yaw: sampleYaw,
              adapted: state.exposure.adapted,
              target: state.exposure.target,
            });
          }
        })
        .catch(() => {})
        .finally(() => {
          if (expReadBuf.mapState === 'mapped') expReadBuf.unmap();
          if (histReadBuf.mapState === 'mapped') histReadBuf.unmap();
          readbackPending = false;
        });
    }

    fpsCount++;
    if (nowMs - fpsStamp >= 500) {
      state.fps = (fpsCount * 1000) / Math.max(1, nowMs - fpsStamp);
      fpsCount = 0;
      fpsStamp = nowMs;
      if (hudVisible) {
        const postGpu = latestHists.get(gpuPassMetric('post'));
        const postStr = postGpu ? `${postGpu.p50.toFixed(3)} ms p50` : 'n/a';
        hud.textContent = `${sc.label} · ${star.label} · ${state.mode === 'post' ? GRADE_PRESETS[state.gradeId].label : 'M1 plain'}`;
        statsEl.textContent =
          `${state.fps.toFixed(0)} fps · ${width}×${height} (${state.quality})\n` +
          `gpu.post: ${postStr}\n` +
          `exp: ${state.exposure.adapted.toFixed(3)}× (tgt ${state.exposure.target.toFixed(3)}×)\n` +
          `EV:  ${state.exposure.log2Lum.toFixed(2)}  yaw: ${((state.yaw * 180) / Math.PI).toFixed(0)}°`;
        drawHistogram();
      }
    }
    requestAnimationFrame(renderFrame);
  };

  Object.assign(wbHandle, {
    stats() {
      return {
        ready: state.ready,
        fatal: state.fatal,
        fps: state.fps,
        frames: state.frames,
        adapter: state.adapter,
        quality: state.quality,
        width,
        height,
        mode: state.mode,
        yaw: state.yaw,
        exposure: state.exposure,
        errors: state.errors.slice(),
        hists: snapshotHists(),
        trace: state.trace.slice(),
      };
    },
    clearHists() {
      latestHists.clear();
      for (const hist of windowHists.values()) hist.reset();
    },
    setScene(opts: Record<string, unknown>) {
      if (typeof opts.scene === 'string') {
        state.sceneId = opts.scene as HdrSceneId;
        const sc = sceneById(state.sceneId);
        state.yaw = sc.defaultYaw;
        state.pitch = sc.defaultPitch;
        refreshScenes();
      }
      if (typeof opts.star === 'string') {
        state.starId = opts.star;
        postPass.setRing(buildRing());
        refreshStars();
      }
      if (typeof opts.grade === 'string' && opts.grade in GRADE_PRESETS) {
        applyGradeState(opts.grade as GradePresetId);
        refreshGrades();
      }
      if (typeof opts.still === 'boolean') state.still = opts.still;
      if (opts.mode === 'post' || opts.mode === 'm1-fallback') {
        state.mode = opts.mode;
        refreshModes();
      }
      if (opts.quality === 'low' || opts.quality === 'high') {
        state.quality = opts.quality;
        refreshQuality();
      }
      if (typeof opts.yaw === 'number') state.yaw = opts.yaw;
      if (typeof opts.pitch === 'number') state.pitch = opts.pitch;
      if (typeof opts.starEnabled === 'boolean') state.starEnabled = opts.starEnabled;
      if (typeof opts.autoExposure === 'boolean') state.autoExposure = opts.autoExposure;
      if (typeof opts.manualExposure === 'number') state.manualExposure = opts.manualExposure;
      if (typeof opts.bloom === 'number') state.bloom = opts.bloom;
      if (typeof opts.grain === 'number') state.grain = opts.grain;
      if (typeof opts.hud === 'boolean') {
        hudVisible = opts.hud;
        syncHudVisibility();
      }
      if (opts.resetExposure === true) postPass.resetExposure();
      applyDials();
      syncSliders();
    },
    startStarSweep() {
      state.sceneId = 'into-the-star';
      const sc = sceneById('into-the-star');
      state.yaw = Math.PI;
      state.pitch = sc.sunElRad;
      state.autoExposure = true;
      state.mode = 'post';
      state.trace = [];
      state.sweepStartMs = performance.now();
      state.sweepActive = true;
      postPass.resetExposure();
      applyDials();
    },
    stopStarSweep() {
      state.sweepActive = false;
    },
  });

  requestAnimationFrame(renderFrame);
}
