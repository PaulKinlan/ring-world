// Workbench for WorldScreensPass (`?flags=world-screens`, #4898): three screens at arm's length,
// 15 m and 80 m (and a fourth at 900 m with `?screens=4`, past its cull distance), each showing a
// canvas page of text at several sizes with a clock that ticks once a second (a versioned
// update). The camera sways a little so shimmer shows if there is any. The crosshair ray is
// tested with `hitScreen` and the hit is printed with the pass counters.
import { type RingSpec, type TileKey, wrapTs } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { createWorldScreensPass, type WorldScreensPass } from './pass.ts';
import { WORLD_SCREENS_FLAG, type WorldScreenInput, worldScreenRayFromView } from './screens.ts';

const TEX_BINDING = 0x04;
const TEX_COPY_DST = 0x02;
const TEX_RENDER = 0x10;
const PAGE_W = 512;
const PAGE_H = 384;

export interface WorldScreensWorkbenchQuery {
  readonly screens: 3 | 4;
  readonly move: boolean;
  readonly quality: 'low' | 'high';
  readonly timeFrac: number;
  /** False freezes the on-screen clock (no picture updates), for stable captures. */
  readonly clock: boolean;
}

/** Parses `?screens=4&move=0&quality=high&t=0.4&clock=0`. */
export function parseWorldScreensWorkbenchQuery(search: string): WorldScreensWorkbenchQuery {
  const p = new URLSearchParams(search);
  const t = Number(p.get('t'));
  return {
    screens: p.get('screens') === '4' ? 4 : 3,
    move: p.get('move') !== '0',
    quality: p.get('quality') === 'high' ? 'high' : 'low',
    timeFrac: p.has('t') && Number.isFinite(t) ? t : 0.4,
    clock: p.get('clock') !== '0',
  };
}

interface ScreenSpec {
  readonly id: string;
  readonly title: string;
  readonly s: number;
  readonly u: number;
  readonly lift: number;
  readonly sizeM: [number, number];
  readonly pitchRad: number;
}

/** Where the workbench puts its screens, relative to a camera at s = 0, u = 0 looking along +s. */
export function workbenchScreenSpecs(count: 3 | 4): ScreenSpec[] {
  const specs: ScreenSpec[] = [
    // Hand-held atlas: 48 x 36 cm at arm's length, tilted toward the eye.
    {
      id: 'atlas',
      title: 'Atlas (arm)',
      s: 0.9,
      u: 0.24,
      lift: 1.5,
      sizeM: [0.48, 0.36],
      pitchRad: 0.3,
    },
    { id: 'board', title: 'Board (15 m)', s: 15, u: -4, lift: 2.2, sizeM: [3, 2.25], pitchRad: 0 },
    { id: 'sign', title: 'Sign (80 m)', s: 80, u: 10, lift: 5, sizeM: [8, 6], pitchRad: 0 },
  ];
  if (count === 4) {
    specs.push({
      id: 'distant',
      title: 'Distant (900 m)',
      s: 900,
      u: 0,
      lift: 3,
      sizeM: [2, 1.5],
      pitchRad: 0,
    });
  }
  return specs;
}

/** Draws one page of test text (several sizes, a grid of fine print and a clock). */
export function drawWorkbenchPage(
  ctx2d: CanvasRenderingContext2D,
  title: string,
  tick: number,
): void {
  ctx2d.fillStyle = '#0d1520';
  ctx2d.fillRect(0, 0, PAGE_W, PAGE_H);
  ctx2d.fillStyle = '#1d3b5c';
  ctx2d.fillRect(0, 0, PAGE_W, 52);
  ctx2d.fillStyle = '#f2f6fb';
  ctx2d.font = 'bold 28px system-ui, sans-serif';
  ctx2d.textBaseline = 'middle';
  ctx2d.fillText(title, 16, 26);
  const secs = String(tick % 60).padStart(2, '0');
  ctx2d.font = '24px ui-monospace, Menlo, monospace';
  ctx2d.fillText(`00:${secs}`, PAGE_W - 104, 26);
  ctx2d.textBaseline = 'alphabetic';
  const lines: [number, string][] = [
    [22, 'Next stop: Spindle Gate, 4 min'],
    [18, 'The quick brown fox jumps over the lazy dog.'],
    [15, 'Ridge road closed past the third bridge; use the lower ford.'],
    [13, 'Tide 1.2 m rising · wind 6 m/s along +s · dusk in 41 min'],
  ];
  let y = 92;
  for (const [px, text] of lines) {
    ctx2d.font = `${px}px system-ui, sans-serif`;
    ctx2d.fillStyle = '#dfe8f2';
    ctx2d.fillText(text, 16, y);
    y += px + 14;
  }
  ctx2d.font = '11px ui-monospace, Menlo, monospace';
  ctx2d.fillStyle = '#9fb3c8';
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 4; col++) {
      const n = row * 4 + col;
      ctx2d.fillText(
        `P${String(n).padStart(2, '0')} ${(n * 37) % 100}.${n % 10} km`,
        16 + col * 124,
        254 + row * 18,
      );
    }
  }
  ctx2d.strokeStyle = '#5b86b0';
  ctx2d.lineWidth = 2;
  ctx2d.strokeRect(1, 1, PAGE_W - 2, PAGE_H - 2);
}

export interface MountWorldScreensWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly querySearch?: string;
}

export interface MountedWorldScreensWorkbench {
  readonly renderer: Renderer;
  readonly pass: WorldScreensPass;
  setMoving(on: boolean): void;
  /** With movement off: places the camera at this offset from its start (metres). */
  setCameraOffset(ds: number, du: number): void;
  stats(): Record<string, unknown>;
  destroy(): void;
}

function preloadSyntheticTerrain(terrainPass: TerrainPass, ring: RingSpec): void {
  const rk = computeRingKey(ring);
  for (const level of [2, 1, 0]) {
    for (let ts = -1; ts <= 1; ts++) {
      const wrappedTs = wrapTs(ts, level, ring.circumferenceM);
      for (let tu = -1; tu <= 1; tu++) {
        const key: TileKey = { level, ts: wrappedTs, tu };
        terrainPass.preloadTile(generateSyntheticTile(ring, rk, key));
      }
    }
  }
}

export async function mountWorldScreensWorkbench(
  opts: MountWorldScreensWorkbenchOptions,
): Promise<MountedWorldScreensWorkbench> {
  const q = parseWorldScreensWorkbenchQuery(
    opts.querySearch ?? (typeof location !== 'undefined' ? location.search : ''),
  );
  const ring = skyPresetById('tuned').spec;
  const pass = createWorldScreensPass();
  const terrainPass = new TerrainPass({ initialQuality: q.quality });
  const skyPass = createSkyPass();
  const view = new FakeView();
  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([WORLD_SCREENS_FLAG, 'render-sky', 'render-terrain']),
    passes: [
      { id: 'sky', module: { default: () => skyPass } },
      { id: 'terrain', module: { default: () => terrainPass } },
      { id: 'world-screens', module: { default: () => pass, flag: WORLD_SCREENS_FLAG } },
    ],
    quality: q.quality,
    readable: true,
  });
  renderer.setRing(ring);

  const groundAt = (s: number, u: number) => syntheticHeightAt(ring, 0, s, u, 1);
  const camBase = { s: 0, u: 0, h: groundAt(0, 0) + 1.7, yaw: 0, pitch: -0.12 };
  const camera = { ...camBase };
  const timeS = timeForDayFraction(ring, 0, q.timeFrac);
  const syncView = () =>
    view.set(
      {
        ts0: 0,
        s: camera.s,
        u: camera.u,
        h: camera.h,
        yaw: camera.yaw,
        pitch: camera.pitch,
        fovRad: 1.05,
        timeS,
      },
      true,
    );
  syncView();

  const win = typeof window !== 'undefined' ? window : null;
  const syncSize = () => {
    if (!win) return;
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(opts.canvas.clientWidth || win.innerWidth || 1280));
    const h = Math.max(1, Math.round(opts.canvas.clientHeight || win.innerHeight || 720));
    renderer.resize(w, h, dpr);
  };
  syncSize();
  win?.addEventListener('resize', syncSize);

  await renderer.start();
  // Tiles go in once the terrain pass has its device.
  preloadSyntheticTerrain(terrainPass, ring);
  const device = renderer.device;
  if (!device) throw new Error('world-screens workbench: no GPU device');

  const specs = workbenchScreenSpecs(q.screens);
  const pages = specs.map((spec) => {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx2d = canvas.getContext('2d') as CanvasRenderingContext2D;
    const texture = device.createTexture({
      label: `wb world-screen ${spec.id}`,
      size: { width: PAGE_W, height: PAGE_H },
      format: 'rgba8unorm',
      usage: TEX_BINDING | TEX_COPY_DST | TEX_RENDER,
    });
    return { spec, canvas, ctx2d, texture, version: 0 };
  });
  let tick = -1;
  const redraw = (nextTick: number) => {
    if (nextTick === tick) return;
    tick = nextTick;
    for (const page of pages) {
      drawWorkbenchPage(page.ctx2d, page.spec.title, tick);
      device.queue.copyExternalImageToTexture(
        { source: page.canvas },
        { texture: page.texture },
        { width: PAGE_W, height: PAGE_H },
      );
      page.version++;
    }
    const screens: WorldScreenInput[] = pages.map((page) => ({
      id: page.spec.id,
      pose: {
        pos: {
          ts0: 0,
          s: page.spec.s,
          u: page.spec.u,
          h: groundAt(page.spec.s, page.spec.u) + page.spec.lift,
        },
        // Face back toward the camera at s = 0, u = 0.
        yawRad: Math.atan2(-page.spec.u, -page.spec.s),
        pitchRad: page.spec.pitchRad,
      },
      sizeM: page.spec.sizeM,
      texture: page.texture,
      version: page.version,
    }));
    pass.setScreens(screens);
  };

  let moving = q.move;
  const offset = { s: 0, u: 0 };
  let destroyed = false;
  let rafId = 0;
  const t0 = performance.now();
  const stats = () => {
    const ray = worldScreenRayFromView(
      { ts0: 0, s: camera.s, u: camera.u, h: camera.h },
      camera.yaw,
      camera.pitch,
    );
    const hit = pass.hitScreen(ray);
    return {
      ready: true,
      drawCalls: pass.stats.drawCalls,
      prepassDrawCalls: pass.stats.prepassDrawCalls,
      mipRebuilds: pass.stats.mipRebuilds,
      unusable: pass.stats.unusable,
      skipReason: pass.stats.skipReason,
      usedPrepassDepth: pass.stats.usedPrepassDepth,
      screens: pages.length,
      hit: hit ? { id: hit.id, u: hit.u, v: hit.v, distanceM: hit.distanceM } : null,
    };
  };
  const frame = () => {
    if (destroyed) return;
    const t = (performance.now() - t0) / 1000;
    redraw(q.clock ? Math.floor(t) : 0);
    if (moving) {
      // Slow sway: half a metre along s, a little yaw: enough to show shimmer, not to blur.
      camera.s = camBase.s - 0.25 + 0.25 * Math.cos(t * 0.6);
      camera.u = camBase.u + 0.15 * Math.sin(t * 0.45);
      camera.yaw = camBase.yaw + 0.05 * Math.sin(t * 0.35);
    } else {
      camera.s = camBase.s + offset.s;
      camera.u = camBase.u + offset.u;
    }
    syncView();
    renderer.frame();
    if (opts.statsEl) {
      const st = stats();
      const hit = st.hit as { id: string; u: number; v: number } | null;
      opts.statsEl.textContent = [
        `world-screens · ${st.screens} screens · draws ${st.drawCalls} (prepass ${st.prepassDrawCalls})`,
        `mip rebuilds ${st.mipRebuilds} · unusable ${st.unusable} · ${st.skipReason}`,
        `crosshair hit: ${hit ? `${hit.id} u=${hit.u.toFixed(3)} v=${hit.v.toFixed(3)}` : 'none'}`,
      ].join('\n');
    }
    rafId = requestAnimationFrame(frame);
  };
  rafId = requestAnimationFrame(frame);

  return {
    renderer,
    pass,
    setMoving(on: boolean) {
      moving = on;
      if (!on) Object.assign(camera, camBase);
    },
    setCameraOffset(ds: number, du: number) {
      offset.s = Number.isFinite(ds) ? ds : 0;
      offset.u = Number.isFinite(du) ? du : 0;
    },
    stats,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(rafId);
      win?.removeEventListener('resize', syncSize);
      renderer.destroy();
      for (const page of pages) page.texture.destroy();
    },
  };
}
