// Entry for season-look.html (#5207): the season look's eight numbers as sliders over a
// terrain, sky and water scene, with the bytes the renderer writes into the frame uniforms.
// It sits next to the page because the dev server maps /wb/render/<file> to this folder only
// (found issue #4982). The pass tasks (#5208-#5210, #5212) add their passes to this scene.
import {
  createSeasonLook,
  FRAME_UNIFORM_OFFSETS,
  NEUTRAL_SEASON_LOOK,
  type SeasonLook,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { debugRing } from '../src/debug/ring.ts';
import type { PassEntry } from '../src/frame/passes.ts';
import { Renderer } from '../src/frame/renderer.ts';
import { FakeView } from '../src/frame/testing.ts';
import { SceneCopyPass } from '../src/scene-copy/pass.ts';
import { SkyPass } from '../src/sky/pass.ts';
import { TerrainPass } from '../src/terrain/pass.ts';
import { WaterPass } from '../src/water/pass.ts';
import { generateSyntheticWaterTile } from '../src/water/synthetic.ts';

type Key = keyof SeasonLook;
interface SliderSpec {
  readonly key: Key;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}
const SLIDERS: readonly SliderSpec[] = [
  { key: 'leaf', min: 0, max: 1, step: 0.01 },
  { key: 'turn', min: 0, max: 1, step: 0.01 },
  { key: 'snow', min: 0, max: 1, step: 0.01 },
  { key: 'dry', min: 0, max: 1, step: 0.01 },
  { key: 'bloom', min: 0, max: 1, step: 0.01 },
  { key: 'phaseSin', min: -1, max: 1, step: 0.01 },
  { key: 'phaseCos', min: -1, max: 1, step: 0.01 },
  { key: 'snowLineShiftM', min: -3000, max: 3000, step: 10 },
];

/** Hand-made looks for a quick check; the game computes them in worldgen (`seasonLookInto`). */
const PRESETS: Record<string, SeasonLook> = {
  neutral: { ...NEUTRAL_SEASON_LOOK },
  spring: {
    leaf: 0.9,
    turn: 0,
    snow: 0,
    dry: 0,
    bloom: 0.9,
    phaseSin: 0.59,
    phaseCos: 0.81,
    snowLineShiftM: 900,
  },
  summer: {
    leaf: 1,
    turn: 0,
    snow: 0,
    dry: 0.6,
    bloom: 0.05,
    phaseSin: 0.95,
    phaseCos: -0.31,
    snowLineShiftM: 1800,
  },
  autumn: {
    leaf: 0.7,
    turn: 0.9,
    snow: 0,
    dry: 0.1,
    bloom: 0,
    phaseSin: -0.31,
    phaseCos: -0.95,
    snowLineShiftM: -600,
  },
  winter: {
    leaf: 0,
    turn: 0,
    snow: 0.9,
    dry: 0,
    bloom: 0,
    phaseSin: -1,
    phaseCos: 0,
    snowLineShiftM: -1800,
  },
};

const qs = new URLSearchParams(location.search);
const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const readout = document.getElementById('readout') as HTMLPreElement;
const slidersEl = document.getElementById('sliders') as HTMLDivElement;

const look = createSeasonLook();
const inputs = new Map<Key, { range: HTMLInputElement; out: HTMLOutputElement }>();
for (const s of SLIDERS) {
  const label = document.createElement('label');
  const name = document.createElement('span');
  name.textContent = s.key;
  const range = document.createElement('input');
  range.type = 'range';
  range.min = String(s.min);
  range.max = String(s.max);
  range.step = String(s.step);
  range.dataset.key = s.key;
  const out = document.createElement('output');
  label.append(name, range, out);
  slidersEl.append(label);
  inputs.set(s.key, { range, out });
  range.addEventListener('input', () => {
    look[s.key] = Number(range.value);
    apply();
  });
}

const ring = debugRing();
const rk = computeRingKey(ring);
const view = new FakeView();
const terrain = new TerrainPass({ initialQuality: 'low' });
terrain.setSuppressFlatWaterBeforeM(3600);
const sky = new SkyPass();
const sceneCopy = new SceneCopyPass();
const water = new WaterPass({ initialQuality: 'low' });
const passes: PassEntry[] = [
  { id: 'terrain', module: { default: () => terrain } },
  { id: 'sky', module: { default: () => sky } },
  { id: 'scene-copy', module: { default: () => sceneCopy } },
  { id: 'water', module: { default: () => water } },
];

const dpr = Math.min(2, window.devicePixelRatio || 1);
canvas.width = Math.max(1, Math.round((Number(qs.get('w')) || window.innerWidth) * dpr));
canvas.height = Math.max(1, Math.round((Number(qs.get('h')) || window.innerHeight) * dpr));

const r = new Renderer({
  canvas,
  readable: true,
  flags: new Set(['render-hifi']),
  quality: qs.get('quality') === 'high' ? 'high' : 'low',
  passes,
  view,
  input: null,
});
let ready = false;
let fatal = '';

function apply(): void {
  r.setSeasonLook(look);
  // Show what the renderer kept (sanitised), so a clamped slider reads true.
  const kept = r.seasonLook;
  for (const s of SLIDERS) {
    const io = inputs.get(s.key);
    if (!io) continue;
    io.range.value = String(kept[s.key]);
    io.out.value = s.key === 'snowLineShiftM' ? kept[s.key].toFixed(0) : kept[s.key].toFixed(2);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
    const p = PRESETS[b.dataset.preset ?? ''];
    b.classList.toggle(
      'active',
      !!p && SLIDERS.every((s) => Math.abs(p[s.key] - kept[s.key]) < 1e-6),
    );
  }
}

function setPreset(name: string): void {
  const p = PRESETS[name];
  if (!p) return;
  Object.assign(look, p);
  apply();
}

document.getElementById('preset-row')?.addEventListener('click', (e) => {
  const name = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-preset]')?.dataset
    .preset;
  if (name) setPreset(name);
});

function tick(nowMs: number): void {
  r.frame(nowMs);
  if (r.stats.frames % 15 === 0) {
    const d = r.uniforms.data;
    const S = FRAME_UNIFORM_OFFSETS.season;
    const X = FRAME_UNIFORM_OFFSETS.seasonExtra;
    const fmt = (i: number) => (d[i] as number).toFixed(3).padStart(9);
    readout.textContent = [
      'frame.season      leaf     turn     snow      dry',
      `               ${fmt(S)}${fmt(S + 1)}${fmt(S + 2)}${fmt(S + 3)}`,
      'frame.seasonExtra bloom     sin      cos  snowLine m',
      `               ${fmt(X)}${fmt(X + 1)}${fmt(X + 2)}${fmt(X + 3)}`,
      `frames=${r.stats.frames} passes=${r.stats.passes.join(',')}`,
    ].join('\n');
  }
  requestAnimationFrame(tick);
}

(globalThis as Record<string, unknown>).__seasonLookWorkbench = {
  get ready() {
    return ready;
  },
  get fatal() {
    return fatal;
  },
  renderer: r,
  setPreset,
  setLook(next: Partial<SeasonLook>) {
    Object.assign(look, next);
    apply();
  },
  uniformSeason(): number[] {
    const S = FRAME_UNIFORM_OFFSETS.season;
    return [...r.uniforms.data.subarray(S, S + 8)];
  },
};

setPreset(qs.get('preset') ?? 'neutral');
r.start()
  .then(async () => {
    r.resize(canvas.width, canvas.height, 1);
    r.setRing(ring);
    const deadline = performance.now() + 20_000;
    while (r.stats.passes.length < passes.length && performance.now() < deadline) {
      await new Promise((res) => setTimeout(res, 10));
    }
    view.set({ ts0: 0, s: 10, u: -18, h: 21.5, yaw: 0.42, pitch: -0.32, fovRad: 1.15 }, true);
    for (let ts = -1; ts <= 3; ts++) {
      for (let tu = -2; tu <= 2; tu++) {
        const tile = generateSyntheticWaterTile(ring, rk, { level: 0, ts, tu }, 'river-bend');
        terrain.preloadTile(tile);
        water.upsertTile(tile);
      }
    }
    ready = true;
    requestAnimationFrame(tick);
  })
  .catch((err: unknown) => {
    fatal = err instanceof Error ? err.message : String(err);
    readout.textContent = `Error: ${fatal}`;
  });
