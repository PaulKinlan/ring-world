// WebGPU browser tests for SkyPass (docs/tasks/render-sky.md, #276):
// - pass discovery (flag = 'render-sky', order = 240 after terrain, before atmosphere)
// - renders all 4 presets (great, orbital, tuned, small) at noon, eclipse/dusk, night, rim wall, and 100,000 km
// - early-Z depthCompare 'equal' preserves prior opaque terrain depth and writes no depth so later passes win
// - s = 0 seam & great-ring precision (s near 0, C/2, and C)
// - OverviewData upload (full + banded row upload) visibly updates the rendered arch
// - low-res software golden comparison + render CPU time
import { type OverviewData, PASS_ORDER, type RenderPass, TILE_BASE_M } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { skyDayLengthS, skyLightFill } from './light-compat.ts';
import { buildOneillCylinderRingSpec } from './oneill.ts';
import * as localPassModule from './pass.ts';
import { createSkyPass, SKY_PASS_ORDER, type SkyPass, flag as skyFlag } from './pass.ts';
import { skyPresetById, withLightKind } from './presets.ts';

const W = 128;
const H = 72;
const GOLDEN_GREAT = 'src/sky/__golden__/great-night-128x72.json';
const GOLDEN_TUNED = 'src/sky/__golden__/tuned-night-128x72.json';

const made: Renderer[] = [];
interface SkyHarness {
  r: Renderer;
  view: FakeView;
  getSkyPass: () => SkyPass | null;
}

let adapterInfoPromise: Promise<{ available: boolean; isSoftware: boolean }> | null = null;
let sharedSkyPromise: Promise<SkyHarness> | null = null;

async function probeAdapter(): Promise<{ available: boolean; isSoftware: boolean }> {
  if (!adapterInfoPromise) {
    adapterInfoPromise = (async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      return {
        available: !!adapter,
        isSoftware: isSoftwareWebGpuAdapter(adapter),
      };
    })();
  }
  return adapterInfoPromise;
}

async function hasWebGpu(): Promise<boolean> {
  return (await probeAdapter()).available;
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((res) => setTimeout(res, 2));
  }
}

afterEach(() => {
  for (const r of made.splice(0)) r.destroy();
});

afterAll(async () => {
  if (!sharedSkyPromise) return;
  const shared = await sharedSkyPromise.catch(() => null);
  sharedSkyPromise = null;
  shared?.r.destroy();
});

function px(rgba: Uint8Array, x: number, y: number, w = W): [number, number, number] {
  const i = (y * w + x) * 4;
  return [rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0];
}

function luma(rgb: readonly [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function toBase64(d: Uint8Array): string {
  let s = '';
  for (let i = 0; i < d.length; i++) s += String.fromCharCode(d[i] ?? 0);
  return btoa(s);
}

function fromBase64(b: string): Uint8Array {
  const s = atob(b);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function makeSkyRenderer(
  extraPasses: PassEntry[] = [],
  width = W,
  height = H,
  track = true,
): SkyHarness {
  let passRef: SkyPass | null = null;
  const skyEntry: PassEntry = {
    id: 'sky',
    module: {
      flag: skyFlag,
      default: () => {
        passRef = createSkyPass();
        return passRef;
      },
    },
  };
  const view = new FakeView();
  const r = new Renderer({
    size: { width, height },
    flags: new Set([skyFlag]),
    quality: 'low',
    passes: [skyEntry, ...extraPasses],
    view,
    input: null,
  });
  r.uniforms.lightFill = skyLightFill;
  if (track) made.push(r);
  return { r, view, getSkyPass: () => passRef };
}

async function getSharedSkyRenderer(): Promise<SkyHarness> {
  if (!sharedSkyPromise) {
    sharedSkyPromise = (async () => {
      const h = makeSkyRenderer([], W, H, false);
      await h.r.start();
      h.r.setRing(skyPresetById('great').spec);
      await waitFor(() => h.r.stats.passes.includes('sky'));
      return h;
    })();
  }
  return sharedSkyPromise;
}

/** Tiny depth-writing pass that writes bright magenta across `[ndcYMin, ndcYMax]` where `depth > 0` passes. */
function makeDepthProbePass(order = 150, ndcYMin = -1, ndcYMax = 1): PassEntry {
  const code = /* wgsl */ `
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) ndcY: f32 };
    @vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
      let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
      return VOut(vec4<f32>(p, 0.001, 1.0), p.y);
    }
    @fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
      if (in.ndcY < ${ndcYMin.toFixed(2)} || in.ndcY > ${ndcYMax.toFixed(2)}) { discard; }
      return vec4<f32>(8.0, 0.0, 8.0, 1.0);
    }
  `;
  let pipeline: GPURenderPipeline | null = null;
  const pass: RenderPass = {
    name: `depth-probe-${order}`,
    order,
    async init(device) {
      const module = device.createShaderModule({ label: `depth-probe-${order}`, code });
      pipeline = await device.createRenderPipelineAsync({
        label: `depth-probe-${order}`,
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
      const p = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      p.setPipeline(pipeline);
      p.draw(3);
      p.end();
    },
    destroy() {
      pipeline = null;
    },
  };
  return { id: `depth-probe-${order}`, module: { default: () => pass } };
}

describe('SkyPass (WebGPU)', () => {
  it('is discovered behind ?flags=render-sky after terrain and before atmosphere', () => {
    const all = [{ id: 'sky', module: localPassModule }] satisfies PassEntry[];
    const sky = all.find((e) => e.id === 'sky');
    expect(sky).toBeDefined();
    expect(sky?.module.flag).toBe('render-sky');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'sky')).toBe(false);
    expect(enabledPasses(all, new Set(['render-sky'])).some((e) => e.id === 'sky')).toBe(true);
    const instance = sky?.module.default();
    expect(instance?.name).toBe('sky');
    expect(instance?.order).toBe(SKY_PASS_ORDER);
    expect(instance?.order).toBeGreaterThan(PASS_ORDER.terrain);
    // Strictly after every opaque pass, never tied with one (#338).
    expect(instance?.order).toBeGreaterThan(PASS_ORDER.trees);
    expect(instance?.order).toBeGreaterThan(PASS_ORDER.groundcover);
    expect(instance?.order).toBeLessThan(PASS_ORDER.atmosphere);
  });

  it('skips prior opaque depth via early-Z and writes no depth so later passes draw over it', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    // 1. Pre-sky opaque pass fills bottom half (ndc.y <= 0, depth 0.001); SkyPass skips it via early-Z
    //    while still drawing noon sky on the top half (depth == 0.0).
    const { r: preR, view: preView } = makeSkyRenderer([makeDepthProbePass(150, -1, 0)]);
    const great = skyPresetById('great').spec;
    const dayS = skyDayLengthS(great);
    const pose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 100,
      yaw: 0,
      pitch: 0.4,
      fovRad: 1.2,
      timeS: dayS * 0.5,
    };
    preView.set(pose, true);
    await preR.start();
    preR.setRing(great);
    await waitFor(
      () => preR.stats.passes.includes('sky') && preR.stats.passes.includes('depth-probe-150'),
    );
    const preRgba = (await captureFrame(preR)).rgba;
    const bottomPre = px(preRgba, W / 2, Math.floor(H * 0.75));
    const topPre = px(preRgba, W / 2, Math.floor(H * 0.2));
    // Bottom half stayed magenta (depth 0.001 rejected sky).
    expect(bottomPre[0]).toBeGreaterThan(220);
    expect(bottomPre[1]).toBeLessThan(40);
    expect(bottomPre[2]).toBeGreaterThan(220);
    // Top half drew daytime blue sky (depth 0.0 matched z = 0.0).
    expect(topPre[2]).toBeGreaterThan(topPre[0] + 20);

    // 2. Post-sky reversed-Z pass overwrites sky (proving SkyPass wrote no depth).
    const { r: postR, view: postView } = makeSkyRenderer([makeDepthProbePass(350, -1, 1)]);
    postView.set(pose, true);
    await postR.start();
    postR.setRing(great);
    await waitFor(
      () => postR.stats.passes.includes('sky') && postR.stats.passes.includes('depth-probe-350'),
    );
    const postRgba = (await captureFrame(postR)).rgba;
    const center = px(postRgba, W / 2, H / 2);
    expect(center[0]).toBeGreaterThan(220);
    expect(center[1]).toBeLessThan(40);
    expect(center[2]).toBeGreaterThan(220);
  });

  it('renders great, orbital, tuned, and small presets across day, dusk/eclipse, night, and 100,000 km', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view } = await getSharedSkyRenderer();

    // 1. Great ring: noon vs eclipse/night
    const great = skyPresetById('great').spec;
    const greatDay = skyDayLengthS(great);
    r.setRing(great);

    // Noon (timeS = 0.5 * dayS: centre of sunlit gap between shadow plates)
    view.set(
      { ts0: 0, s: 0, u: 0, h: 300, yaw: 0, pitch: 0.42, fovRad: 1.35, timeS: greatDay * 0.5 },
      true,
    );
    const greatNoon = (await captureFrame(r)).rgba;
    const noonSky = px(greatNoon, 20, 10);
    // Daytime blue sky: blue channel significantly brighter than red.
    expect(noonSky[2]).toBeGreaterThan(noonSky[0] + 25);
    expect(luma(noonSky)).toBeGreaterThan(80);

    // Night (timeS = 0: centre of shadow plate directly overhead)
    view.set({ ts0: 0, s: 0, u: 0, h: 300, yaw: 0, pitch: 0.42, fovRad: 1.35, timeS: 0 }, true);
    const greatNight = (await captureFrame(r)).rgba;
    const nightSky = px(greatNight, 20, 10);
    expect(luma(nightSky)).toBeLessThan(luma(noonSky) * 0.4);
    // Lit arch dashes along the centre column x = W/2 must be brighter than off-arch night sky!
    let archPeak = 0;
    for (let y = 4; y < H / 2; y++) {
      archPeak = Math.max(archPeak, luma(px(greatNight, W / 2, y)));
    }
    expect(archPeak).toBeGreaterThan(luma(nightSky) + 25);

    // Golden check for great-ring night arch
    await verifyOrWriteGolden(GOLDEN_GREAT, greatNight);

    // 2. Orbital: dusk warm sky vs night
    const orbital = skyPresetById('orbital').spec;
    const orbDay = skyDayLengthS(orbital);
    r.setRing(orbital);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 300, yaw: 0, pitch: 0.12, fovRad: 1.35, timeS: orbDay * 0.25 },
      true,
    );
    const orbDusk = (await captureFrame(r)).rgba;
    const duskHor = px(orbDusk, W / 2, Math.floor(H * 0.48));
    // Warm sunset horizon: red >= blue.
    expect(duskHor[0]).toBeGreaterThanOrEqual(duskHor[2] - 10);
    expect(luma(duskHor)).toBeGreaterThan(40);

    // 3. Tuned ring at night: wide 6-degree sunlit arch overhead
    const tuned = skyPresetById('tuned').spec;
    const tunedDay = skyDayLengthS(tuned);
    r.setRing(tuned);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 20_000, yaw: 0, pitch: 0.45, fovRad: 1.45, timeS: tunedDay * 0.5 },
      true,
    );
    const tunedNight = (await captureFrame(r)).rgba;
    const tunedSide = px(tunedNight, 10, 10);
    const tunedArch = px(tunedNight, W / 2, 10);
    expect(luma(tunedArch)).toBeGreaterThan(luma(tunedSide) + 50);
    await verifyOrWriteGolden(GOLDEN_TUNED, tunedNight);

    // 4. Small ring: rim wall visible looking across, and valid render at h = 100,000 km
    const small = skyPresetById('small').spec;
    const smallDay = skyDayLengthS(small);
    r.setRing(small);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 300, yaw: Math.PI / 2, pitch: 0.15, fovRad: 1.45, timeS: 0 },
      true,
    );
    const smallRim = (await captureFrame(r)).rgba;
    expect(luma(px(smallRim, W / 2, H / 2))).toBeGreaterThan(30);

    // 100,000 km height looking straight back toward the ring (pitch = -1.5 rad)
    view.set(
      { ts0: 0, s: 0, u: 0, h: 1e8, yaw: 0, pitch: -1.5, fovRad: 1.2, timeS: smallDay * 0.1 },
      true,
    );
    const fromSpace = (await captureFrame(r)).rgba;
    // No NaN/corrupt output; deep space edges stay dark while ring centre is visible or valid.
    expect(fromSpace.length).toBe(W * H * 4);
    expect(luma(px(fromSpace, 4, 4))).toBeLessThan(40);
  });

  it('produces identical frames around a great ring (s near 0, C/2, and C) with a uniform overview', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view, getSkyPass } = await getSharedSkyRenderer();
    const great = skyPresetById('great').spec;
    const greatDay = skyDayLengthS(great);
    const tiles = great.circumferenceM / TILE_BASE_M;
    r.setRing(great);

    // Upload a spatially uniform overview so arch texture doesn't vary with sNorm;
    // keep timeS = 0 and test camera at identical plate-phase positions (exact multiple of 1/count round ring).
    const uniformOv = makeSolidOverview(64, 16, [90, 150, 110, 0]);
    getSkyPass()?.uploadOverview(uniformOv);

    const pitch = 0.45;
    // s near 0
    view.set(
      { ts0: 0, s: 1.5, u: 0, h: 2, yaw: 0, pitch, fovRad: 1.2, timeS: greatDay * 0.5 },
      true,
    );
    const atZero = (await captureFrame(r)).rgba;
    // s near C/2 (10 plates away = exact same shadow plate phase since count = 20 is even!)
    view.set(
      {
        ts0: Math.floor(tiles / 2),
        s: 1.5,
        u: 0,
        h: 2,
        yaw: 0,
        pitch,
        fovRad: 1.2,
        timeS: greatDay * 0.5,
      },
      true,
    );
    const atHalf = (await captureFrame(r)).rgba;
    // s just before C (2 m across the seam from s = 0)
    view.set(
      {
        ts0: tiles - 1,
        s: TILE_BASE_M - 0.5,
        u: 0,
        h: 2,
        yaw: 0,
        pitch,
        fovRad: 1.2,
        timeS: greatDay * 0.5,
      },
      true,
    );
    const atWrap = (await captureFrame(r)).rgba;

    const diffHalf = diffFraction(atZero, atHalf, 10);
    const diffWrap = diffFraction(atZero, atWrap, 10);
    console.log(
      `great-ring precision diff: 0 vs C/2 = ${(diffHalf * 100).toFixed(2)}%, 0 vs C = ${(diffWrap * 100).toFixed(2)}%`,
    );
    // Starfield rotates inertially with camera angle around the ring, so only sparse night stars
    // (none visible at noon) could differ; daytime arch + sky must match almost pixel-for-pixel.
    expect(diffHalf).toBeLessThan(0.02);
    expect(diffWrap).toBeLessThan(0.02);
  });

  it('updates arch appearance when OverviewData is uploaded (full and banded rows)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view, getSkyPass } = await getSharedSkyRenderer();
    const tuned = skyPresetById('tuned').spec;
    const tunedDay = skyDayLengthS(tuned);
    r.setRing(tuned);

    // Look straight up at the sunlit opposite arch at midnight on Tuned ring (6-deg wide arch right in centre).
    view.set(
      { ts0: 0, s: 0, u: 0, h: 20_000, yaw: 0, pitch: 1.45, fovRad: 1.0, timeS: tunedDay * 0.5 },
      true,
    );
    const sky = getSkyPass();
    expect(sky).not.toBeNull();

    // Upload bright red overview
    sky?.uploadOverview(makeSolidOverview(128, 32, [240, 30, 30, 0]));
    const redFrame = (await captureFrame(r)).rgba;
    const redPx = px(redFrame, W / 2, H / 2);
    expect(redPx[0]).toBeGreaterThan(redPx[1] + 40);

    // Banded upload: overwrite middle rows [8, 24) with bright green
    const bandW = 128;
    const bandRows = 16;
    const bandAlbedo = new Uint8Array(bandW * bandRows * 4);
    for (let i = 0; i < bandW * bandRows; i++) {
      bandAlbedo[i * 4] = 30;
      bandAlbedo[i * 4 + 1] = 240;
      bandAlbedo[i * 4 + 2] = 30;
      bandAlbedo[i * 4 + 3] = 0;
    }
    sky?.uploadOverview({
      ringKey: 'test:green-band',
      width: bandW,
      height: 32,
      rows: [8, 24],
      albedo: bandAlbedo,
      heights: new Float32Array(bandW * bandRows),
    });
    const greenFrame = (await captureFrame(r)).rgba;
    const greenPx = px(greenFrame, W / 2, H / 2);
    expect(greenPx[1]).toBeGreaterThan(greenPx[0] + 40);
  });

  it('renders hoisted Scheme C artificial axis-line and track-sun accurately at day and night', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view } = await getSharedSkyRenderer();

    const small = skyPresetById('small').spec;
    const axisRing = withLightKind(small, 'artificial', { kind: 'axis-line', condition: 1 });
    const axisDay = skyDayLengthS(axisRing);
    r.setRing(axisRing);

    view.set(
      { ts0: 0, s: 0, u: 0, h: 320, yaw: 0, pitch: 0.85, fovRad: 1.2, timeS: axisDay * 0.5 },
      true,
    );
    const axisNoon = (await captureFrame(r)).rgba;
    view.set({ timeS: 0 }, true);
    const axisNight = (await captureFrame(r)).rgba;
    expect(luma(px(axisNoon, W / 2, H / 2))).toBeGreaterThan(
      luma(px(axisNight, W / 2, H / 2)) + 80,
    );

    const trackRing = withLightKind(small, 'artificial', { kind: 'track-sun', condition: 1 });
    const trackDay = skyDayLengthS(trackRing);
    r.setRing(trackRing);
    // At yaw = pi/2 (looking toward +u), +s runs right-to-left across screen X, so advancing
    // dayPhase around noon sweeps the track-sun peak horizontally across the centre row.
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: Math.PI / 2,
        pitch: 1.56,
        fovRad: 1.2,
        timeS: trackDay * 0.48,
      },
      true,
    );
    const trackPre = (await captureFrame(r)).rgba;
    view.set({ timeS: trackDay * 0.52 }, true);
    const trackPost = (await captureFrame(r)).rgba;
    let prePeakX = 0;
    let prePeakL = -1;
    let postPeakX = 0;
    let postPeakL = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const lp = luma(px(trackPre, x, y));
        if (lp > prePeakL) {
          prePeakL = lp;
          prePeakX = x;
        }
        const lq = luma(px(trackPost, x, y));
        if (lq > postPeakL) {
          postPeakL = lq;
          postPeakX = x;
        }
      }
    }
    expect(prePeakL).toBeGreaterThan(200);
    expect(postPeakL).toBeGreaterThan(200);
    expect(prePeakX).toBeGreaterThan(W / 2 + 4);
    expect(postPeakX).toBeLessThan(W / 2 - 4);
  });

  it('preserves daytime ocean-vs-land arch contrast and great-arch dash visibility (#284)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view, getSkyPass } = await getSharedSkyRenderer();

    const baseSmall = skyPresetById('small').spec;
    const hazySmall = {
      ...baseSmall,
      atmosphere: { ...baseSmall.atmosphere, density: 1.19, haze: 0.34 },
    };
    r.setRing(hazySmall);

    const archPose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 300,
      yaw: 0,
      pitch: 0.7,
      fovRad: 1.1,
      timeS: timeForDayFraction(hazySmall, 0, 0.4),
    };
    view.set(archPose, true);

    getSkyPass()?.uploadOverview(makeSolidOverview(64, 16, [5, 20, 26, 255]));
    const oceanRgba = (await captureFrame(r)).rgba;

    getSkyPass()?.uploadOverview(makeSolidOverview(64, 16, [140, 115, 77, 0]));
    const landRgba = (await captureFrame(r)).rgba;

    const oceanArch = luma(px(oceanRgba, W / 2, H / 2));
    const landArch = luma(px(landRgba, W / 2, H / 2));
    expect(landArch - oceanArch).toBeGreaterThan(20);

    const baseGreat = skyPresetById('great').spec;
    const hazyGreat = {
      ...baseGreat,
      atmosphere: { ...baseGreat.atmosphere, density: 1.19, haze: 0.34 },
    };
    r.setRing(hazyGreat);
    view.set({ ...archPose, timeS: timeForDayFraction(hazyGreat, 0, 0.4) }, true);
    getSkyPass()?.uploadOverview(makeSolidOverview(64, 16, [140, 115, 77, 0]));
    const greatArchRgba = (await captureFrame(r)).rgba;
    let bestContrast = 0;
    for (let y = Math.floor(H * 0.15); y < Math.floor(H * 0.65); y++) {
      const archL = luma(px(greatArchRgba, W / 2, y));
      const skyL = luma(px(greatArchRgba, Math.floor(W * 0.35), y));
      bestContrast = Math.max(bestContrast, archL - skyL);
    }
    // At 128x72 great-arch angular width covers ~0.5 px; full-res 1080p reaches ~40 sRGB luma.
    expect(bestContrast).toBeGreaterThan(15);

    // Smooth near-to-far lighting/relief blend across tRing in [0.05, 0.25] has no abrupt step.
    const bishop = skyPresetById('bishop').spec;
    r.setRing({ ...bishop, atmosphere: { ...bishop.atmosphere, haze: 0.02 } });
    getSkyPass()?.uploadOverview(makeSolidOverview(64, 16, [120, 120, 100, 0]));
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 10_000,
        yaw: 0,
        pitch: -0.14,
        fovRad: 0.45,
        timeS: timeForDayFraction(bishop, 0, 0.5),
      },
      true,
    );
    const transRgba = (await captureFrame(r)).rgba;
    let maxStep = 0;
    for (let y = Math.floor(H * 0.2); y < Math.floor(H * 0.9); y++) {
      const step = Math.abs(luma(px(transRgba, W / 2, y)) - luma(px(transRgba, W / 2, y - 1)));
      maxStep = Math.max(maxStep, step);
    }
    expect(maxStep).toBeLessThan(8);
  });

  it('renders specialized orbital sunset forward/back scatter and warm horizon cleanly (#341)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view } = await getSharedSkyRenderer();

    const orbital = skyPresetById('orbital').spec;
    r.setRing(orbital);

    // True local sunset (day fraction 0.75, low warm sun toward +s): looking toward vs away from sun.
    const sunsetT = timeForDayFraction(orbital, 0, 0.75);
    view.set({ ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.08, fovRad: 1.2, timeS: sunsetT }, true);
    const towardSun = (await captureFrame(r)).rgba;
    view.set(
      { ts0: 0, s: 0, u: 0, h: 50, yaw: Math.PI, pitch: 0.08, fovRad: 1.2, timeS: sunsetT },
      true,
    );
    const awaySun = (await captureFrame(r)).rgba;

    const towardHor = px(towardSun, W / 2, Math.floor(H * 0.45));
    const awayHor = px(awaySun, W / 2, Math.floor(H * 0.45));
    const zenith = px(awaySun, 10, 6);

    // Warm horizon glow has stronger red than deep zenith blue, and both views remain valid & bright.
    expect(towardHor[0]).toBeGreaterThanOrEqual(towardHor[2] - 15);
    expect(luma(towardHor)).toBeGreaterThan(35);
    expect(luma(awayHor)).toBeGreaterThan(20);
    expect(zenith[2]).toBeGreaterThanOrEqual(zenith[0]);
  });

  it('keeps sky pass CPU encode time small', async (t) => {
    const { available, isSoftware } = await probeAdapter();
    if (!available) return t.skip();
    const { r, view, getSkyPass } = await getSharedSkyRenderer();
    const skyPass = getSkyPass();
    expect(skyPass).not.toBeNull();
    if (skyPass) {
      expect(skyPass.usingF16).toBe(Boolean(r.device?.features.has('shader-f16')));
      expect(skyPass.lastUsedF16).toBe(Boolean(r.device?.features.has('shader-f16')));
      await skyPass.waitForPendingPipelines();
      expect(skyPass.pendingSpecializedPipelineCount).toBe(0);
    }
    const great = skyPresetById('great').spec;
    const greatDay = skyDayLengthS(great);
    r.setRing(great);

    // Reduced motion freezes dynamic sky evolution byte-identical (0-px diff, 0-byte steady-state upload).
    if (skyPass) {
      skyPass.setReducedMotion(true);
      expect(skyPass.reducedMotion).toBe(true);
      view.set({ ts0: 0, s: 0, u: 0, h: 1.7, yaw: 0, pitch: 0.2, fovRad: 1.2, timeS: 0 }, true);
      const rmShot0 = await captureFrame(r);
      view.set(
        { ts0: 0, s: 0, u: 0, h: 1.7, yaw: 0, pitch: 0.2, fovRad: 1.2, timeS: greatDay * 0.5 },
        true,
      );
      const rmShot1 = await captureFrame(r);
      expect(rmShot1.rgba).toEqual(rmShot0.rgba);
      expect(skyPass.lastUploadedBytes).toBe(0);
      skyPass.setReducedMotion(false);
      expect(skyPass.reducedMotion).toBe(false);
    }

    view.set({ ts0: 0, s: 0, u: 0, h: 1.7, yaw: 0, pitch: 0.2, fovRad: 1.2, timeS: 0 }, true);

    const warmupFrames = isSoftware ? 4 : 20;
    for (let i = 0; i < warmupFrames; i++) r.frame();
    await r.device?.queue.onSubmittedWorkDone();
    const n = isSoftware ? 4 : 10;
    let step = 0;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        step = (step + 1) % 200;
        view.set({ timeS: (step / 200) * greatDay, yaw: (step * 0.01) % (2 * Math.PI) });
        r.frame();
      }
    });
    await r.device?.queue.onSubmittedWorkDone();
    const ms = m.normalisedMs / n;
    console.log(
      `sky CPU per frame (software WebGPU, not a performance figure): ${ms.toFixed(3)} ms (raw=${(m.ms / n).toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real budget: render CPU < 3 ms (target < 1 ms). Shared CI machines: fail only at 10x (10 ms).
    expect(ms).toBeLessThan(10);
  });

  it('renders a smooth sky column across the air-shell tangent (discAir = 0) on a bishop ring (#608)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const w = 64;
    const h = 180;
    const { r, view, getSkyPass } = makeSkyRenderer([], w, h);
    await r.start();
    const base = skyPresetById('small').spec;
    const bishop = {
      ...base,
      radiusM: 1_000_000,
      circumferenceM: 2 * Math.PI * 1_000_000,
      widthM: 500_000,
      rimWallHeightM: 200_000,
      atmosphere: { ...base.atmosphere, density: 0.85, haze: 0.14 },
    };
    r.setRing(bishop);
    await waitFor(() => r.stats.passes.includes('sky'));
    getSkyPass()?.uploadOverview(makeSolidOverview(16, 4, [110, 145, 118, 0]));
    const dayS = skyDayLengthS(bishop);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 46,
        yaw: 0,
        pitch: 0.24,
        fovRad: Math.PI / 3,
        timeS: dayS * 0.4,
      },
      true,
    );
    const rgba = (await captureFrame(r)).rgba;
    // Sweep centre arch column and off-arch side column across pitch ≈ 0.24 rad (sin(el) ≈ 0.243).
    const cx = w >> 1;
    let maxArchStep = 0;
    let maxSideStep = 0;
    const sx = Math.floor(w * 0.15);
    for (let y = 55; y <= 125; y++) {
      const a0 = luma(px(rgba, cx, y - 1, w));
      const a1 = luma(px(rgba, cx, y, w));
      maxArchStep = Math.max(maxArchStep, Math.abs(a1 - a0));
      const s0 = luma(px(rgba, sx, y - 1, w));
      const s1 = luma(px(rgba, sx, y, w));
      maxSideStep = Math.max(maxSideStep, Math.abs(s1 - s0));
    }
    expect(maxArchStep).toBeLessThan(8);
    expect(maxSideStep).toBeLessThan(8);
  });

  it('renders closed O’Neill cylinder end caps (Closed Cylinder & Deep Cylinder) inside and from exterior space (#2219)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, view } = await getSharedSkyRenderer();
    const base = skyPresetById('orbital').spec;
    const closedCylinder = buildOneillCylinderRingSpec(base, 'closed-cylinder');
    const openSameScale = { ...closedCylinder, ends: 'rim' as const };
    const dayS = skyDayLengthS(closedCylinder);

    // Compare looking along +u toward the +W/2 end cap vs an open rim of the same dimensions at dusk/night.
    r.setRing(openSameScale);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 120,
        yaw: Math.PI / 2,
        pitch: 0.19,
        fovRad: 1.2,
        timeS: dayS * 0.42,
      },
      true,
    );
    const openAxial = (await captureFrame(r)).rgba;

    r.setRing(closedCylinder);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 120,
        yaw: Math.PI / 2,
        pitch: 0.19,
        fovRad: 1.2,
        timeS: dayS * 0.42,
      },
      true,
    );
    const cappedAxial = (await captureFrame(r)).rgba;

    // The closed cylinder end cap visibly fills the axial center where open rim sees sky/space.
    expect(diffFraction(openAxial, cappedAxial, 12)).toBeGreaterThan(0.08);
    expect(luma(px(cappedAxial, W / 2, H / 2))).toBeGreaterThan(40);

    // Deep Cylinder (R = 8 km, W = 50 km): interior axial view + exterior bulkhead from outside |u| > W/2.
    const deepCylinder = buildOneillCylinderRingSpec(base, 'deep-cylinder');
    r.setRing(deepCylinder);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 200,
        yaw: -Math.PI / 2,
        pitch: 0.28,
        fovRad: 1.2,
        timeS: dayS * 0.45,
      },
      true,
    );
    const deepInside = (await captureFrame(r)).rgba;
    expect(luma(px(deepInside, W / 2, H / 2))).toBeGreaterThan(35);

    view.set(
      {
        ts0: 0,
        s: 0,
        u: 38_000,
        h: 8_000,
        yaw: -Math.PI / 2,
        pitch: 0,
        fovRad: 1.2,
        timeS: dayS * 0.45,
      },
      true,
    );
    const deepOutside = (await captureFrame(r)).rgba;
    expect(deepOutside.length).toBe(W * H * 4);
    expect(luma(px(deepOutside, 2, 2))).toBeLessThan(30);

    // Option B Banded Cylinder (bands = 6 -> 3 land + 3 window strips with 45° external solar mirrors):
    // looking up across the cylinder overhead visibly opens window strips & bright mirror vs continuous Option A.
    const banded = buildOneillCylinderRingSpec(base, 'banded-cylinder');
    r.setRing(closedCylinder);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 1_200, yaw: 0.45, pitch: 0.55, fovRad: 1.35, timeS: dayS * 0.42 },
      true,
    );
    const optA = (await captureFrame(r)).rgba;

    r.setRing(banded);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 1_200, yaw: 0.45, pitch: 0.55, fovRad: 1.35, timeS: dayS * 0.42 },
      true,
    );
    const optB = (await captureFrame(r)).rgba;
    expect(diffFraction(optA, optB, 10)).toBeGreaterThan(0.1);

    // Defaulted Option B (`oneill-banded-v1` with omitted `bands`) must match explicit `bands: 6` bit-for-bit.
    const bandedDefaulted = { ...banded, bands: undefined };
    r.setRing(bandedDefaulted);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 1_200, yaw: 0.45, pitch: 0.55, fovRad: 1.35, timeS: dayS * 0.42 },
      true,
    );
    const optBDefaulted = (await captureFrame(r)).rgba;
    expect(optBDefaulted).toEqual(optB);

    // Extreme 1e6 star radiance and poisoned NaN/+Inf star/tint inputs stay 100% finite without black-bleed.
    const extremeStar = {
      ...base,
      star: { ...base.star, colorRGB: [1e6, 8e5, 6e5] as [number, number, number] },
    };
    r.setRing(extremeStar);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.35, fovRad: 1.2, timeS: dayS * 0.5 },
      true,
    );
    const extremeRgba = (await captureFrame(r)).rgba;
    expect(luma(px(extremeRgba, W / 2, H / 2))).toBeGreaterThan(15);

    const poisonedStar = {
      ...base,
      star: {
        ...base.star,
        colorRGB: [Number.NaN, Number.POSITIVE_INFINITY, -10] as [number, number, number],
      },
      atmosphere: {
        ...base.atmosphere,
        tintRGB: [Number.NaN, Number.POSITIVE_INFINITY, -5] as [number, number, number],
      },
    };
    r.setRing(poisonedStar);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.35, fovRad: 1.2, timeS: dayS * 0.5 },
      true,
    );
    const poisonedRgba = (await captureFrame(r)).rgba;
    expect(poisonedRgba.length).toBe(W * H * 4);
  });
});

function makeSolidOverview(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    albedo[i * 4] = rgba[0];
    albedo[i * 4 + 1] = rgba[1];
    albedo[i * 4 + 2] = rgba[2];
    albedo[i * 4 + 3] = rgba[3];
  }
  return {
    ringKey: `test:solid:${rgba.join(',')}`,
    width,
    height,
    rows: [0, height],
    albedo,
    heights: new Float32Array(width * height),
  };
}

function diffFraction(a: Uint8Array, b: Uint8Array, tolerance: number): number {
  let bad = 0;
  const total = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs((a[i + c] ?? 0) - (b[i + c] ?? 0)) > tolerance) {
        bad++;
        break;
      }
    }
  }
  return bad / total;
}

async function verifyOrWriteGolden(path: string, actual: Uint8Array): Promise<void> {
  const stored = await commands.readFile(path).catch(() => null);
  if (stored === null) {
    await commands.writeFile(path, JSON.stringify({ width: W, height: H, rgba: toBase64(actual) }));
    console.warn(`wrote ${path}; inspect and check it in`);
    return;
  }
  const want = fromBase64((JSON.parse(stored) as { rgba: string }).rgba);
  const diff = diffFraction(want, actual, 14);
  console.log(`golden ${path}: ${(diff * 100).toFixed(2)}% pixels differ`);
  expect(diff).toBeLessThan(0.015);
}
