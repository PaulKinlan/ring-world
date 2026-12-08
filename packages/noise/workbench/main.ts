// Noise workbench: one tile either side of the ring's join, drawn independently.
import { seed32, seedFromName } from '@arcward/rng';
import { fbm2, gradient2, gradient2d, type Octaves, ridged2, value2, warp2 } from '../src/index.ts';

const form = document.getElementById('controls') as HTMLFormElement;
const left = document.getElementById('left') as HTMLCanvasElement;
const right = document.getElementById('right') as HTMLCanvasElement;
const stats = document.getElementById('stats') as HTMLDivElement;
const out = new Float64Array(3);

function num(name: string): number {
  return Number((form.elements.namedItem(name) as HTMLInputElement).value);
}

function show(name: string, value: string): void {
  (form.elements.namedItem(name) as HTMLOutputElement).value = value;
}

type Sample = (x: number, y: number) => number;

function sampler(): { f: Sample; period: number; span: number } {
  const fn = (form.elements.namedItem('fn') as HTMLSelectElement).value;
  const octaves = num('octaves');
  const start = Math.min(num('start'), octaves - 1);
  const gain = num('gain');
  const warp = num('warp');
  const period = num('period');
  const span = num('span');
  const seed = seed32(seedFromName(`workbench-${num('seed')}`));
  show('octavesOut', String(octaves));
  show('startOut', String(start));
  show('gainOut', gain.toFixed(2));
  show('warpOut', warp.toFixed(2));
  show('periodOut', String(period));
  show('spanOut', String(span));
  show('seedOut', String(num('seed')));
  const o: Octaves = { octaves, lacunarity: 2, gain, firstPeriodX: period, firstPeriodY: 0 };
  // Single-octave functions are drawn at 4 cells per first-octave cell so they show detail.
  const f: Sample =
    fn === 'fbm2'
      ? (x, y) => fbm2(seed, x, y, o, start, octaves)
      : fn === 'ridged2'
        ? (x, y) => ridged2(seed, x, y, o, start, octaves)
        : fn === 'warp2'
          ? (x, y) => {
              warp2(seed, x, y, o, warp, out);
              return out[0] as number;
            }
          : fn === 'gradient2'
            ? (x, y) => gradient2(seed, x * 4, y * 4, { periodX: period * 4, periodY: 0 })
            : fn === 'value2'
              ? (x, y) => value2(seed, x * 4, y * 4, { periodX: period * 4, periodY: 0 })
              : (x, y) => {
                  gradient2d(seed, x * 4, y * 4, { periodX: period * 4, periodY: 0 }, out);
                  return Math.min(1, Math.hypot(out[1] as number, out[2] as number) / 3) * 2 - 1;
                };
  return { f, period, span };
}

function draw(canvas: HTMLCanvasElement, f: Sample, x0: number, span: number): [number, number] {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const w = canvas.width;
  const h = canvas.height;
  const img = ctx.createImageData(w, h);
  let lo = 1;
  let hi = -1;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      // Pixel centres, so the left tile's last column and the right tile's first are
      // half a pixel either side of the join.
      const v = f(x0 + ((i + 0.5) / w) * span, ((j + 0.5) / h) * span);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      const c = Math.round((v * 0.5 + 0.5) * 255);
      const k = (j * w + i) * 4;
      img.data[k] = c;
      img.data[k + 1] = c;
      img.data[k + 2] = c;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return [lo, hi];
}

function render(): void {
  const { f, period, span } = sampler();
  const t0 = performance.now();
  const [lo1, hi1] = draw(left, f, period - span, span);
  const [lo2, hi2] = draw(right, f, 0, span);
  const ms = performance.now() - t0;
  const n = 2 * left.width * left.height;
  stats.textContent =
    `${n} samples in ${ms.toFixed(1)} ms (${((ms * 1e6) / n).toFixed(0)} ns each)\n` +
    `range [${Math.min(lo1, lo2).toFixed(3)}, ${Math.max(hi1, hi2).toFixed(3)}]`;
}

form.addEventListener('input', render);
render();
