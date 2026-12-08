// Standalone HDR workbench driving ReflectionsPass (`packages/render/workbench/reflections.html`).
// Renders a calm or wind-rippled ringworld valley lake flanked by banded mountains, crimson
// shoreline treeline, wet foreground rocks (hero tier), glowing low star halo, and rising arch
// into sceneCopy / depth32float / waterDepth (r32float) / waterSurface (rgba8unorm) /
// normalRoughness / motion, runs ReflectionsPass at PASS_ORDER.reflections (275) measured via
// GpuTimer, composites the water using the real `REFLECTION_AT_WGSL` include
// (`reflection-sample.wgsl`), and presents filmic ACES output.
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  gpuPassMetric,
  LIGHT_BLOCK_FLOATS,
  OBS_ENDPOINT,
  type Quality,
  RENDER_TARGETS,
  writeFrameUniforms,
} from '@arcward/core';
import { Hist, type HistSummary, initObs, obs, startHub } from '@arcward/obs';
import { createGpu } from '../device/device.ts';
import { GpuTimer } from '../device/gpu-timer.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { CanvasOutput, type Output, TextureOutput } from '../frame/output.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from '../sky/atmosphere.ts';
import { skyPresetById } from '../sky/presets.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { DEPTH_RECONSTRUCT_WGSL } from '../wgsl/depth.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import { createReflectionsPass, REFLECTION_AT_WGSL } from './pass.ts';

export type ReflectionSceneId = 'ref-first-light' | 'into-the-star' | 'flat-mirror' | 'wet-shore';
export type ReflectionViewMode = 'ssr' | 'probe' | 'off' | 'split' | 'atlas';

interface WbScenePreset {
  readonly id: ReflectionSceneId;
  readonly label: string;
  readonly yaw: number;
  readonly pitch: number;
  readonly sunEl: number;
  readonly sunAz: number;
  readonly skyLight: number;
  readonly warmth: number;
  readonly waveAmp: number;
  readonly roughness: number;
  readonly camH: number;
  readonly modeIdx: number;
}

const SCENES: readonly WbScenePreset[] = [
  {
    id: 'ref-first-light',
    label: 'First light lake',
    yaw: 0,
    pitch: 0.04,
    sunEl: 0.16,
    sunAz: 2.35,
    skyLight: 1.0,
    warmth: 0.52,
    waveAmp: 0.008,
    roughness: 0.02,
    camH: 8,
    modeIdx: 0,
  },
  {
    id: 'into-the-star',
    label: 'Into the star',
    yaw: 0,
    pitch: 0.05,
    sunEl: 0.14,
    sunAz: 0.08,
    skyLight: 1.05,
    warmth: 0.68,
    waveAmp: 0.022,
    roughness: 0.05,
    camH: 8,
    modeIdx: 0,
  },
  {
    id: 'flat-mirror',
    label: 'Flat mirror check',
    yaw: 0,
    pitch: 0.02,
    sunEl: 0.45,
    sunAz: 1.4,
    skyLight: 1.0,
    warmth: 0.2,
    waveAmp: 0.0,
    roughness: 0.0,
    camH: 6,
    modeIdx: 1,
  },
  {
    id: 'wet-shore',
    label: 'Wet shore (hero)',
    yaw: 0,
    pitch: -0.06,
    sunEl: 0.2,
    sunAz: 0.35,
    skyLight: 0.95,
    warmth: 0.58,
    waveAmp: 0.016,
    roughness: 0.04,
    camH: 5,
    modeIdx: 2,
  },
];

const GBUF_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  SKY_ATMOS_WGSL,
  /* wgsl */ `
struct WbSceneParams {
  // x: camH, y: verticalTau, z: skyLight, w: warmth
  env: vec4<f32>,
  // x: waveAmp, y: timeS, z: modeIdx (0=lake, 1=mirror, 2=wet), w: archBrightness
  ctrl: vec4<f32>,
  // xyz: atmosphere tint, w: halfWidthOverR
  ringTint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wp: WbSceneParams;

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

struct GOut {
  @location(0) sceneCopy: vec4<f32>,
  @location(1) waterDepth: f32,
  @location(2) waterSurface: vec4<f32>,
  @location(3) normalRough: vec4<f32>,
  @location(4) motion: vec2<f32>,
  @builtin(frag_depth) depth: f32,
};

fn h2(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453);
}

fn noise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(h2(i), h2(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(h2(i + vec2<f32>(0.0, 1.0)), h2(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

fn fbm(p: vec2<f32>) -> f32 {
  return noise2(p) * 0.55 + noise2(p * 2.13 + vec2<f32>(3.1, 1.7)) * 0.28 + noise2(p * 4.7 - vec2<f32>(1.2, 5.4)) * 0.17;
}

fn evalSkyArch(dir: vec3<f32>) -> vec3<f32> {
  let sunDir = normalize(frame.sunDir.xyz);
  let starCol = frame.sunColor.rgb;
  let tint = wp.ringTint.rgb;
  let elev = max(dir.z, 0.012);
  let atm = skyNearAtmosphere(wp.env.y * min(1.0 / elev, 48.0), tint, starCol, wp.env.z, wp.env.w, dot(dir, sunDir));
  let mu = max(dot(dir, sunDir), 0.0);
  var beyond = vec3<f32>(0.002, 0.003, 0.006);
  beyond += starCol * pow(mu, 180.0) * wp.env.z * 5.0 + starCol * pow(mu, 16.0) * wp.env.z * 0.28;
  if (dot(dir, sunDir) > cos(0.014)) {
    beyond += starCol * wp.env.z * 22.0;
  }
  let a = dir.x * dir.x + dir.z * dir.z;
  let halfW = wp.ringTint.w;
  if (a > 1e-10 && dir.z > 0.002) {
    let s = (2.0 * dir.z) / a;
    let uHit = s * dir.y;
    if (abs(uHit) <= halfW) {
      let theta = atan2(s * dir.x, 1.0 - s * dir.z);
      let uf = uHit / max(halfW, 1e-5);
      let pat = fbm(vec2<f32>(theta * 14.0, uf * 3.5));
      let surf = mix(vec3<f32>(0.06, 0.20, 0.38), vec3<f32>(0.38, 0.34, 0.24), smoothstep(0.4, 0.62, pat));
      let clouds = smoothstep(0.54, 0.78, noise2(vec2<f32>(theta * 22.0 + 4.1, uf * 5.0 - 1.7))) * 0.68;
      let alb = mix(surf, vec3<f32>(0.88, 0.90, 0.94), clouds);
      let farAtm = skyFarAtmosphere(min(wp.env.y / max(dir.z, 0.04), 16.0), tint, starCol, 0.9 * wp.env.z);
      beyond = (alb * starCol * wp.env.z * 1.15 * farAtm.transmittance + farAtm.inScatter) * wp.ctrl.w;
    }
  }
  return atm.inScatter + atm.transmittance * beyond;
}

@fragment
fn fs(in: VOut) -> GOut {
  var o: GOut;
  let ray = viewRayFromFragPos(in.pos.xy, frame.viewport.zw, frame.invViewProj);
  let sunDir = normalize(frame.sunDir.xyz);
  let starCol = frame.sunColor.rgb;
  let camH = wp.env.x;
  let skyCol = evalSkyArch(ray);
  var col = skyCol;
  var depth = 0.0;
  var nrm = vec3<f32>(0.0, 0.0, 1.0);
  var rough = 1.0;
  var wet = 0.0;
  var waterDepth = 0.0;
  var waterMask = 0.0;
  var waveN = vec3<f32>(0.0, 0.0, 1.0);

  if (wp.ctrl.z > 0.5 && wp.ctrl.z < 1.5) {
    // Diagnostic flat mirror scene: crisp colored monolith towers at known distance x = 420 m.
    if (ray.x > 0.1) {
      let tWall = 420.0 / ray.x;
      let hitP = ray * tWall;
      let hAbove = hitP.z + camH;
      if (hAbove > 0.0 && hAbove < 110.0) {
        let lane = abs((hitP.y + 240.0) % 120.0 - 60.0);
        if (lane < 26.0) {
          let band = floor((hitP.y + 300.0) / 120.0);
          var tintC = vec3<f32>(0.92, 0.24, 0.18);
          if (i32(abs(band)) % 3 == 1) { tintC = vec3<f32>(0.18, 0.85, 0.42); }
          else if (i32(abs(band)) % 3 == 2) { tintC = vec3<f32>(0.96, 0.78, 0.18); }
          let stripe = 0.65 + 0.35 * step(0.5, fract(hAbove * 0.06));
          col = tintC * stripe * (1.2 + 0.4 * step(85.0, hAbove));
          let fwdZ = dot(hitP, normalize(unprojectReversedZ(vec2<f32>(0.0), 1.0, frame.invViewProj)));
          depth = REVERSED_Z_NEAR_M / max(fwdZ, REVERSED_Z_NEAR_M);
        }
      }
    }
    if (ray.z < -0.0005 && depth == 0.0) {
      let tW = -camH / ray.z;
      let clipW = frame.viewProj * vec4<f32>(ray * tW, 1.0);
      waterDepth = select(0.0, clipW.z / clipW.w, clipW.w > 1e-5);
      waterMask = 1.0;
      col = vec3<f32>(0.02, 0.05, 0.08);
    }
  } else {
    // Ringworld lake ringed by a far banded ridge at x ~ 900 m (leaving central gap for the arch)
    // and crimson autumn treeline hugging the far shoreline.
    if (ray.x > 0.08) {
      let tShore = 920.0 / ray.x;
      let hitY = ray.y * tShore;
      let hAbove = ray.z * tShore + camH;
      let valleyNotch = smoothstep(45.0, 260.0, abs(hitY));
      let ridgeH = 26.0 + valleyNotch * (195.0 * fbm(vec2<f32>(hitY * 0.0028 + 1.4, 2.1)) + 55.0)
        + 42.0 * fbm(vec2<f32>(hitY * 0.009, 5.7));
      if (hAbove > 0.0 && hAbove < ridgeH) {
        let strata = sin(hAbove * 0.14 + fbm(vec2<f32>(hitY * 0.008, hAbove * 0.015)) * 3.5);
        var rock = mix(vec3<f32>(0.19, 0.16, 0.21), vec3<f32>(0.48, 0.26, 0.15), smoothstep(-0.2, 0.65, strata));
        rock = mix(rock, vec3<f32>(0.64, 0.56, 0.48), smoothstep(0.7, 0.95, strata) * 0.65);
        let treeLine = 32.0 + 18.0 * noise2(vec2<f32>(hitY * 0.045, 0.8));
        let isForest = 1.0 - smoothstep(treeLine - 5.0, treeLine + 4.0, hAbove);
        let canopy = mix(vec3<f32>(0.36, 0.04, 0.05), vec3<f32>(0.68, 0.16, 0.07), noise2(vec2<f32>(hitY * 0.11, hAbove * 0.18)));
        let alb = mix(rock, canopy, isForest);
        let slopeN = normalize(vec3<f32>(-0.75, sin(hitY * 0.012) * 0.35, 0.56));
        let ndl = max(dot(slopeN, sunDir), 0.0);
        let lit = alb * (starCol * ndl * 2.1 + vec3<f32>(0.24, 0.34, 0.52) * wp.env.z * 0.65);
        let haze = 1.0 - exp(-tShore * 0.00028);
        col = mix(lit, skyCol * 0.85, haze * 0.45);
        let camFwd = normalize(unprojectReversedZ(vec2<f32>(0.0), 1.0, frame.invViewProj));
        depth = REVERSED_Z_NEAR_M / max(dot(ray * tShore, camFwd), REVERSED_Z_NEAR_M);
        nrm = slopeN;
      }
    }
    if (ray.z < -0.0004 && depth == 0.0) {
      let tW = -camH / ray.z;
      let pW = ray.xy * tW;
      // Wet glossy foreground coastal ledge in wet-shore mode.
      let shoreEdge = 26.0 + 9.0 * sin(pW.y * 0.11) + 5.0 * noise2(pW * 0.15);
      if (wp.ctrl.z > 1.5 && pW.x < shoreEdge && pW.x > 0.0) {
        let camFwd = normalize(unprojectReversedZ(vec2<f32>(0.0), 1.0, frame.invViewProj));
        depth = REVERSED_Z_NEAR_M / max(dot(ray * tW, camFwd), REVERSED_Z_NEAR_M);
        let bump = noise2(pW * 1.3) - 0.5;
        nrm = normalize(vec3<f32>(bump * 0.08, (noise2(pW * 1.3 + 4.1) - 0.5) * 0.08, 1.0));
        col = mix(vec3<f32>(0.07, 0.065, 0.06), vec3<f32>(0.14, 0.12, 0.10), noise2(pW * 0.45)) * wp.env.z;
        rough = 0.08;
        wet = 0.92;
      } else {
        let clipW = frame.viewProj * vec4<f32>(ray * tW, 1.0);
        waterDepth = select(0.0, clipW.z / clipW.w, clipW.w > 1e-5);
        waterMask = 1.0;
        let t = wp.ctrl.y;
        let distFade = 1.0 - smoothstep(180.0, 900.0, tW);
        let gx = (noise2(pW * 0.16 + vec2<f32>(t * 0.22, t * 0.11)) - 0.5) * 0.65
          + (noise2(pW * 0.52 - vec2<f32>(t * 0.41, -t * 0.27)) - 0.5) * 0.35;
        let gy = (noise2(pW * 0.18 + vec2<f32>(7.2 - t * 0.19, t * 0.16)) - 0.5) * 0.65
          + (noise2(pW * 0.58 + vec2<f32>(t * 0.33, t * 0.31)) - 0.5) * 0.35;
        let amp = wp.ctrl.x * (0.25 + 0.75 * distFade);
        waveN = normalize(vec3<f32>(gx * amp, gy * amp, 1.0));
        col = vec3<f32>(0.012, 0.055, 0.068) * wp.env.z;
      }
    }
  }

  o.sceneCopy = vec4<f32>(col, 1.0);
  // Matches #349 split prepass layout: r32float reversed-Z waterDepth + rgba8unorm waterSurface
  // (.rg = octahedral normal, .b = roughness/foam mask, .a = encoded water kind/flags).
  o.waterDepth = waterDepth;
  o.waterSurface = vec4<f32>(octEncode(waveN), 0.0, waterMask);
  o.normalRough = vec4<f32>(octEncode(nrm), rough, wet);
  o.motion = vec2<f32>(0.0, 0.0);
  o.depth = depth;
  return o;
}
`,
);

const PRESENT_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  /* wgsl */ `
struct PresentParams {
  // x: viewMode (0=ssr, 1=probe, 2=off, 3=split, 4=atlas), y: splitX, z: roughness, w: exposure
  mode: vec4<f32>,
  // x: atlasMip, yzw: unused
  extra: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> pr: PresentParams;
@group(0) @binding(2) var colorTex: texture_2d<f32>;
@group(0) @binding(3) var waterSurface: texture_2d<f32>;
@group(0) @binding(4) var reflectionTex: texture_2d<f32>;
@group(0) @binding(5) var reflectionProbe: texture_2d<f32>;
@group(0) @binding(6) var reflectionSampler: sampler;
`,
  REFLECTION_AT_WGSL,
  /* wgsl */ `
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

fn aces(x: vec3<f32>) -> vec3<f32> {
  let m1 = mat3x3<f32>(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777,
  );
  let m2 = mat3x3<f32>(
    1.60475, -0.10208, -0.00327,
    -0.53108, 1.10813, -0.07276,
    -0.07367, -0.00605, 1.07602,
  );
  let v = m1 * max(x, vec3<f32>(0.0));
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(m2 * (a / b), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let mode = i32(pr.mode.x + 0.5);
  var hdr: vec3<f32>;
  if (mode == 4) {
    hdr = textureSampleLevel(reflectionProbe, reflectionSampler, in.uv, pr.extra.x).rgb;
  } else {
    let base = textureSampleLevel(colorTex, reflectionSampler, in.uv, 0.0).rgb;
    let ws = textureLoad(waterSurface, vec2<i32>(in.pos.xy), 0);
    hdr = base;
    let showRefl = mode == 0 || mode == 1 || (mode == 3 && in.uv.x >= pr.mode.y);
    if (ws.a > 0.01 && showRefl) {
      let ray = viewRayFromFragPos(in.pos.xy, frame.viewport.zw, frame.invViewProj);
      let nrm = octDecode(ws.rg);
      var reflDir = reflect(ray, nrm);
      reflDir.z = max(reflDir.z, 0.004);
      reflDir = normalize(reflDir);
      let ndv = max(dot(nrm, -ray), 0.0);
      let fres = 0.04 + 0.96 * pow(1.0 - ndv, 4.0);
      let refl = reflectionAt(in.uv, reflDir, pr.mode.z);
      hdr = mix(base, refl, clamp(fres, 0.18, 0.98));
    }
    if (mode == 3 && abs(in.uv.x - pr.mode.y) < frame.viewport.z * 1.5) {
      return vec4<f32>(1.0, 0.95, 0.8, 1.0);
    }
  }
  let mapped = pow(aces(hdr * pr.mode.w * 1.1), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(mapped, 1.0);
}
`,
);

export async function mountReflectionsWorkbench(): Promise<void> {
  const qs = new URLSearchParams(location.search);
  const canvas = document.getElementById('refl-canvas') as HTMLCanvasElement;
  const hud = document.getElementById('hud') as HTMLElement;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dock = document.getElementById('dock') as HTMLElement;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;
  const errEl = document.getElementById('err') as HTMLElement;

  let hudVisible = qs.get('hud') !== '0';
  const syncHud = () => {
    hud.style.display = hudVisible ? '' : 'none';
    statsEl.style.display = hudVisible ? '' : 'none';
    dock.style.display = hudVisible ? '' : 'none';
    toggleBtn.textContent = hudVisible ? 'Hide UI (H)' : 'Show UI (H)';
  };
  syncHud();
  toggleBtn.addEventListener('click', () => {
    hudVisible = !hudVisible;
    syncHud();
  });
  window.addEventListener('keydown', (e) => {
    const target = e.target as Element | null;
    if (target?.closest('button, input, select, textarea, [contenteditable]')) return;
    if (e.key === 'h' || e.key === 'H') {
      hudVisible = !hudVisible;
      syncHud();
    }
  });

  const ring = skyPresetById('tuned').spec;
  const state = {
    ready: false,
    fatal: '',
    sceneId: (qs.get('scene') as ReflectionSceneId) || 'ref-first-light',
    viewMode: (qs.get('mode') as ReflectionViewMode) || 'ssr',
    quality: 'high' as Quality,
    yaw: 0,
    pitch: 0.04,
    waveAmp: 0.008,
    roughness: 0.02,
    archBrightness: 1.15,
    exposure: 1.05,
    splitX: 0.5,
    atlasMip: 0,
    temporal: true,
    still: qs.get('still') === '1',
    frames: 0,
    fps: 0,
    adapter: '',
    errors: [] as string[],
  };

  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, HistSummary>();
  const windowHists = new Map<string, Hist>();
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
  trackHist(gpuPassMetric('gbuf'));
  trackHist(gpuPassMetric('reflections'));
  trackHist(gpuPassMetric('present'));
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
      gen: ring.gen,
      address: 'seed:reflections-workbench',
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
    name: 'reflections-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latestHists.set(r.n, r);
        else if (r.k === 'error') state.errors.push(r.msg);
      }
    },
  });

  const wbHandle: Record<string, unknown> = {
    stats() {
      return {
        ready: state.ready,
        fatal: state.fatal,
        fps: state.fps,
        frames: state.frames,
        adapter: state.adapter,
        probeRebuilds: 0,
        errors: state.errors.slice(),
        hists: snapshotHists(),
      };
    },
  };
  Object.assign(globalThis, { __wb: wbHandle });

  let gpu: Awaited<ReturnType<typeof createGpu>>;
  try {
    gpu = await createGpu();
  } catch (e) {
    state.fatal = e instanceof Error ? e.message : String(e);
    errEl.style.display = 'block';
    errEl.textContent = state.fatal;
    return;
  }
  const { device } = gpu;
  state.adapter =
    `${gpu.info.vendor ?? ''} ${gpu.info.architecture ?? ''} ${gpu.info.description ?? ''}`.trim();
  device.addEventListener('uncapturederror', (e) => {
    state.errors.push(e.error.message);
  });

  const preferred = navigator.gpu.getPreferredCanvasFormat();
  let output: Output;
  try {
    output = new CanvasOutput(canvas, device, preferred, true);
  } catch {
    output = new TextureOutput(device, window.innerWidth || 1280, window.innerHeight || 720);
  }

  const reflPass = createReflectionsPass();
  await reflPass.init(device, ring);
  const timer = new GpuTimer(device, gpu.timestamps);
  timer.setSegments(['gbuf', 'reflections', 'present']);

  const frameBuf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const sceneBuf = device.createBuffer({
    size: 48,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const presentBuf = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const gbufMod = device.createShaderModule({ label: 'wb.refl.gbuf', code: GBUF_WGSL });
  const gbufPipe = device.createRenderPipeline({
    label: 'wb.refl.gbuf',
    layout: 'auto',
    vertex: { module: gbufMod, entryPoint: 'vs' },
    fragment: {
      module: gbufMod,
      entryPoint: 'fs',
      targets: [
        { format: RENDER_TARGETS.sceneCopy.format },
        { format: RENDER_TARGETS.waterDepth.format },
        { format: RENDER_TARGETS.waterSurface.format },
        { format: RENDER_TARGETS.normalRoughness.format },
        { format: RENDER_TARGETS.motion.format },
      ],
    },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });
  const gbufBg = device.createBindGroup({
    layout: gbufPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: frameBuf } },
      { binding: 1, resource: { buffer: sceneBuf } },
    ],
  });
  const presentMod = device.createShaderModule({ label: 'wb.refl.present', code: PRESENT_WGSL });
  const presentPipe = device.createRenderPipeline({
    label: 'wb.refl.present',
    layout: 'auto',
    vertex: { module: presentMod, entryPoint: 'vs' },
    fragment: { module: presentMod, entryPoint: 'fs', targets: [{ format: output.format }] },
  });
  const presentSampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  let width = 0;
  let height = 0;
  let sceneTex: GPUTexture | null = null;
  let sceneCopyTex: GPUTexture | null = null;
  let wdTex: GPUTexture | null = null;
  let wsTex: GPUTexture | null = null;
  let nrTex: GPUTexture | null = null;
  let motionTex: GPUTexture | null = null;
  let depthTex: GPUTexture | null = null;
  let sceneView: GPUTextureView | null = null;
  let sceneCopyView: GPUTextureView | null = null;
  let wdView: GPUTextureView | null = null;
  let wsView: GPUTextureView | null = null;
  let nrView: GPUTextureView | null = null;
  let motionView: GPUTextureView | null = null;
  let depthView: GPUTextureView | null = null;

  const ensureTargets = () => {
    const w = Math.max(1, Math.round(window.innerWidth));
    const h = Math.max(1, Math.round(window.innerHeight));
    if (sceneTex && w === width && h === height) return;
    width = w;
    height = h;
    output.resize(w, h);
    sceneTex?.destroy();
    sceneCopyTex?.destroy();
    wdTex?.destroy();
    wsTex?.destroy();
    nrTex?.destroy();
    motionTex?.destroy();
    depthTex?.destroy();
    const mk = (format: GPUTextureFormat, extra = 0) =>
      device.createTexture({
        size: { width: w, height: h },
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | extra,
      });
    sceneTex = mk(RENDER_TARGETS.sceneCopy.format, GPUTextureUsage.COPY_SRC);
    sceneCopyTex = mk(RENDER_TARGETS.sceneCopy.format, GPUTextureUsage.COPY_DST);
    wdTex = mk(RENDER_TARGETS.waterDepth.format);
    wsTex = mk(RENDER_TARGETS.waterSurface.format);
    nrTex = mk(RENDER_TARGETS.normalRoughness.format);
    motionTex = mk(RENDER_TARGETS.motion.format);
    depthTex = mk('depth32float');
    sceneView = sceneTex.createView();
    sceneCopyView = sceneCopyTex.createView();
    wdView = wdTex.createView();
    wsView = wsTex.createView();
    nrView = nrTex.createView();
    motionView = motionTex.createView();
    depthView = depthTex.createView();
    presentBgs.clear();
  };

  const sceneById = (id: ReflectionSceneId): WbScenePreset =>
    SCENES.find((s) => s.id === id) ?? (SCENES[0] as WbScenePreset);

  const loadPreset = (id: ReflectionSceneId) => {
    const p = sceneById(id);
    state.sceneId = p.id;
    state.yaw = p.yaw;
    state.pitch = p.pitch;
    state.waveAmp = p.waveAmp;
    state.roughness = p.roughness;
    reflPass.resetHistory();
  };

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
    state.pitch = Math.max(-0.7, Math.min(0.9, state.pitch - (e.clientY - lastY) * 0.004));
    lastX = e.clientX;
    lastY = e.clientY;
    reflPass.resetHistory();
  });
  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  const bindButtons = (
    id: string,
    items: readonly { id: string; label: string }[],
    get: () => string,
    set: (v: string) => void,
  ) => {
    const el = document.getElementById(id);
    if (!el) return () => {};
    const pairs: { id: string; btn: HTMLButtonElement }[] = [];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        set(item.id);
        refresh();
      });
      el.appendChild(btn);
      pairs.push({ id: item.id, btn });
    }
    const refresh = () => {
      const cur = get();
      for (const p of pairs) p.btn.setAttribute('aria-pressed', String(p.id === cur));
    };
    refresh();
    return refresh;
  };

  const refreshScenes = bindButtons(
    'scenes',
    SCENES,
    () => state.sceneId,
    (v) => {
      loadPreset(v as ReflectionSceneId);
      syncSliders();
    },
  );
  const refreshModes = bindButtons(
    'modes',
    [
      { id: 'ssr', label: 'SSR + Probe' },
      { id: 'probe', label: 'Probe only' },
      { id: 'off', label: 'Off' },
      { id: 'split', label: 'Split' },
      { id: 'atlas', label: 'Probe atlas' },
    ],
    () => state.viewMode,
    (v) => {
      state.viewMode = v as ReflectionViewMode;
      reflPass.resetHistory();
    },
  );
  const refreshQuality = bindButtons(
    'quality',
    [
      { id: 'low', label: 'Laptop (½ res)' },
      { id: 'high', label: 'Hero (full + wet)' },
    ],
    () => state.quality,
    (v) => {
      state.quality = v as Quality;
      reflPass.resetHistory();
    },
  );

  const sliders = [
    {
      id: 'wave',
      fmt: (v: number) => v.toFixed(3),
      get: () => state.waveAmp,
      set: (v: number) => {
        state.waveAmp = v;
      },
    },
    {
      id: 'rough',
      fmt: (v: number) => v.toFixed(2),
      get: () => state.roughness,
      set: (v: number) => {
        state.roughness = v;
      },
    },
    {
      id: 'arch',
      fmt: (v: number) => `${v.toFixed(2)}×`,
      get: () => state.archBrightness,
      set: (v: number) => {
        state.archBrightness = v;
      },
    },
    {
      id: 'split',
      fmt: (v: number) => `${Math.round(v * 100)}%`,
      get: () => state.splitX,
      set: (v: number) => {
        state.splitX = v;
      },
    },
    {
      id: 'mip',
      fmt: (v: number) => v.toFixed(1),
      get: () => state.atlasMip,
      set: (v: number) => {
        state.atlasMip = v;
      },
    },
  ];
  for (const s of sliders) {
    const input = document.getElementById(s.id) as HTMLInputElement | null;
    const out = document.getElementById(`${s.id}-val`);
    input?.addEventListener('input', () => {
      const v = Number(input.value);
      s.set(v);
      if (out) out.textContent = s.fmt(v);
    });
  }
  const syncSliders = () => {
    for (const s of sliders) {
      const input = document.getElementById(s.id) as HTMLInputElement | null;
      const out = document.getElementById(`${s.id}-val`);
      const v = s.get();
      if (input) input.value = String(v);
      if (out) out.textContent = s.fmt(v);
    }
  };
  syncSliders();

  const view = emptyViewState();
  const vp = mat4();
  const invVp = mat4();
  const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
  const sceneData = new Float32Array(12);
  const presentData = new Float32Array(8);
  const lightZero = new Float32Array(LIGHT_BLOCK_FLOATS);
  const startMs = performance.now();
  let fpsCount = 0;
  let fpsStamp = startMs;
  const presentBgs = new Map<GPUTextureView, GPUBindGroup>();

  const modeToInt = (m: ReflectionViewMode): number =>
    m === 'ssr' ? 0 : m === 'probe' ? 1 : m === 'off' ? 2 : m === 'split' ? 3 : 4;

  const renderFrame = (nowMs: number) => {
    ensureTargets();
    if (
      !sceneTex ||
      !sceneCopyTex ||
      !sceneView ||
      !sceneCopyView ||
      !wdView ||
      !wsView ||
      !nrView ||
      !motionView ||
      !depthView
    ) {
      return;
    }
    obs.frame();
    const sc = sceneById(state.sceneId);
    const ce = Math.cos(sc.sunEl);
    const sunDir: [number, number, number] = [
      ce * Math.cos(sc.sunAz),
      ce * Math.sin(sc.sunAz),
      Math.sin(sc.sunEl),
    ];
    view.yaw = state.yaw;
    view.pitch = state.pitch;
    view.fovRad = (62 * Math.PI) / 180;
    viewProjection(view.yaw, view.pitch, view.fovRad, width / height, vp);
    invert(vp, invVp);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, sc.camH],
        ring: [ring.radiusM, ring.widthM, ring.rimWallHeightM, ring.gravityG],
        cameraRing: [0, 0, sc.camH, 0],
        sunDir: [sunDir[0], sunDir[1], sunDir[2], 1],
        sunColor: [
          ring.star.colorRGB[0],
          ring.star.colorRGB[1],
          ring.star.colorRGB[2],
          ring.star.angularRadiusRad,
        ],
        light: lightZero,
        viewport: [width, height, 1 / width, 1 / height],
        time: [(nowMs - startMs) * 0.001, 0.25, state.frames % 16777216, 1],
      },
      frameData,
    );
    device.queue.writeBuffer(frameBuf, 0, frameData);

    sceneData[0] = sc.camH;
    sceneData[1] = skyVerticalTau(ring);
    sceneData[2] = sc.skyLight;
    sceneData[3] = sc.warmth;
    sceneData[4] = state.waveAmp;
    sceneData[5] = state.still ? 0 : (nowMs - startMs) * 0.001;
    sceneData[6] = sc.modeIdx;
    sceneData[7] = state.archBrightness;
    sceneData[8] = ring.atmosphere.tintRGB[0];
    sceneData[9] = ring.atmosphere.tintRGB[1];
    sceneData[10] = ring.atmosphere.tintRGB[2];
    sceneData[11] = (ring.widthM * 0.5) / ring.radiusM;
    device.queue.writeBuffer(sceneBuf, 0, sceneData);

    presentData[0] = modeToInt(state.viewMode);
    presentData[1] = state.splitX;
    presentData[2] = state.roughness;
    presentData[3] = state.exposure;
    presentData[4] = state.atlasMip;
    device.queue.writeBuffer(presentBuf, 0, presentData);

    reflPass.setTuning({
      waterRoughness: state.roughness,
      probeOnly: state.viewMode === 'probe',
      temporalAlpha: state.temporal && !state.still ? 0.82 : 0,
      enableWetOpaque: state.viewMode !== 'off' && sc.modeIdx === 2,
    });

    const encoder = device.createCommandEncoder({ label: 'wb.refl' });
    const passEncoder = timer.begin(encoder);

    timer.beginSegment(0);
    const gp = passEncoder.beginRenderPass({
      label: 'wb.refl.gbuf',
      colorAttachments: [
        {
          view: sceneView,
          loadOp: 'clear',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: 'store',
        },
        { view: wdView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: 'store' },
        { view: wsView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: 'store' },
        { view: nrView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 1, a: 0 }, storeOp: 'store' },
        {
          view: motionView,
          loadOp: 'clear',
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    gp.setPipeline(gbufPipe);
    gp.setBindGroup(0, gbufBg);
    gp.draw(3);
    gp.end();
    encoder.copyTextureToTexture(
      { texture: sceneTex },
      { texture: sceneCopyTex },
      { width, height },
    );

    timer.beginSegment(1);
    reflPass.encodeReflections({
      encoder: passEncoder,
      frameUniforms: frameBuf,
      sceneCopyView,
      depthView,
      waterSurfaceView: wsView,
      waterDepthView: wdView,
      normalRoughnessView: sc.modeIdx === 2 ? nrView : null,
      motionView,
      colorViewForWetAdd: sc.modeIdx === 2 && state.viewMode !== 'off' ? sceneView : null,
      colorFormat: 'rgba16float',
      sceneWidth: width,
      sceneHeight: height,
      quality: state.quality,
      camUM: 0,
      camHM: sc.camH,
      waterHeightCamRelM: -sc.camH,
      sunDir,
      skyLight: sc.skyLight,
      warmth: sc.warmth,
      archBrightness: state.archBrightness,
      frameIndex: state.still ? 0 : state.frames,
    });

    const reflView = reflPass.reflectionView;
    const probeView = reflPass.probeView;
    if (reflView && probeView) {
      let pbg = presentBgs.get(reflView);
      if (!pbg) {
        if (presentBgs.size > 4) presentBgs.clear();
        pbg = device.createBindGroup({
          layout: presentPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameBuf } },
            { binding: 1, resource: { buffer: presentBuf } },
            { binding: 2, resource: sceneView },
            { binding: 3, resource: wsView },
            { binding: 4, resource: reflView },
            { binding: 5, resource: probeView },
            { binding: 6, resource: presentSampler },
          ],
        });
        presentBgs.set(reflView, pbg);
      }
      timer.beginSegment(2);
      const outView = output.current().createView();
      const pp = passEncoder.beginRenderPass({
        label: 'wb.refl.present',
        colorAttachments: [
          {
            view: outView,
            loadOp: 'clear',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            storeOp: 'store',
          },
        ],
      });
      pp.setPipeline(presentPipe);
      pp.setBindGroup(0, pbg);
      pp.draw(3);
      pp.end();
    }
    timer.endSegment();
    timer.resolve(encoder);
    device.queue.submit([encoder.finish()]);
    timer.afterSubmit();
    state.frames++;
    state.ready = true;

    fpsCount++;
    if (nowMs - fpsStamp >= 500) {
      state.fps = (fpsCount * 1000) / Math.max(1, nowMs - fpsStamp);
      fpsCount = 0;
      fpsStamp = nowMs;
      if (hudVisible) {
        const rh = latestHists.get(gpuPassMetric('reflections'));
        const rStr = rh ? `${rh.p50.toFixed(3)} ms p50` : 'n/a';
        hud.textContent = `${sc.label} · ${state.viewMode.toUpperCase()} · ${state.quality === 'low' ? 'laptop ½ res' : 'hero full res'}`;
        statsEl.textContent =
          `${state.fps.toFixed(0)} fps · ${width}×${height}\n` +
          `gpu.reflections: ${rStr}\n` +
          `probe rebuilds: ${reflPass.probeRebuildCount}`;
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
        probeRebuilds: reflPass.probeRebuildCount,
        errors: state.errors.slice(),
        hists: snapshotHists(),
      };
    },
    clearHists() {
      latestHists.clear();
      for (const hist of windowHists.values()) hist.reset();
    },
    setScene(opts: Record<string, unknown>) {
      if (typeof opts.scene === 'string') {
        loadPreset(opts.scene as ReflectionSceneId);
        refreshScenes();
      }
      if (typeof opts.mode === 'string') {
        state.viewMode = opts.mode as ReflectionViewMode;
        refreshModes();
      }
      if (opts.quality === 'low' || opts.quality === 'high') {
        state.quality = opts.quality;
        presentBgs.clear();
        refreshQuality();
      }
      if (typeof opts.waveAmp === 'number') state.waveAmp = opts.waveAmp;
      if (typeof opts.roughness === 'number') state.roughness = opts.roughness;
      if (typeof opts.splitX === 'number') state.splitX = opts.splitX;
      if (typeof opts.atlasMip === 'number') state.atlasMip = opts.atlasMip;
      if (typeof opts.hud === 'boolean') {
        hudVisible = opts.hud;
        syncHud();
      }
      if (typeof opts.still === 'boolean') state.still = opts.still;
      if (opts.dirtyProbe === true) reflPass.markProbeDirty();
      reflPass.resetHistory();
      syncSliders();
    },
  });

  requestAnimationFrame(renderFrame);
}
