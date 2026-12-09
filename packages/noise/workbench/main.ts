// Noise workbench: interactive fBm, ridged, domain-warp, periodic Worley, WASM tiles & ring-seam verifier.
import { floorMod, lerp } from '@arcward/detmath';
import { hash2, seed32, seedFromName, toUnit } from '@arcward/rng';
import {
  fbm2,
  fbm2Tile,
  gradient2,
  gradient2d,
  isNoiseWasmAvailable,
  type Octaves,
  ridged2,
  ridged2Tile,
  value2,
  warp2,
} from '../src/index.ts';

type NoiseFnId =
  | 'fbm2'
  | 'ridged2'
  | 'warp2'
  | 'worley-f1'
  | 'worley-f2'
  | 'worley-edge'
  | 'gradient2'
  | 'value2'
  | 'slope';

type PaletteId = 'grayscale' | 'relief' | 'heatmap' | 'contours';
type PresetId = 'terrain' | 'ridges' | 'warp' | 'worley';

const form = document.getElementById('controls') as HTMLFormElement;
const tilesWrap = document.getElementById('tiles') as HTMLDivElement;
const left = document.getElementById('left') as HTMLCanvasElement;
const right = document.getElementById('right') as HTMLCanvasElement;
const stats = document.getElementById('stats') as HTMLDivElement;
const presetButtons = [...form.querySelectorAll<HTMLButtonElement>('button[data-preset]')];

const out = new Float64Array(3);
const leftGrid = new Float64Array(left.width * left.height);
const rightGrid = new Float64Array(right.width * right.height);

function num(name: string): number {
  return Number((form.elements.namedItem(name) as HTMLInputElement).value);
}

function checked(name: string): boolean {
  return (form.elements.namedItem(name) as HTMLInputElement).checked;
}

function sel(name: string): string {
  return (form.elements.namedItem(name) as HTMLSelectElement).value;
}

function setField(name: string, value: string | boolean): void {
  const el = form.elements.namedItem(name);
  if (!el) return;
  if (el instanceof HTMLInputElement && el.type === 'checkbox') {
    el.checked = Boolean(value);
  } else if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) {
    el.value = String(value);
  }
}

function show(name: string, value: string): void {
  (form.elements.namedItem(name) as HTMLOutputElement).value = value;
}

/** Exact cylindrical/toroidal periodic 2D Worley cellular distances normalized into [-1, 1]. */
function evalPeriodicWorley(
  seed: number,
  x: number,
  y: number,
  periodX: number,
  periodY: number,
  mode: 'worley-f1' | 'worley-f2' | 'worley-edge',
): number {
  const sx = x * 4;
  const sy = y * 4;
  const px = Math.max(1, periodX * 4);
  const py = periodY > 0 ? Math.max(1, periodY * 4) : 0;
  const ix0 = Math.floor(sx);
  const iy0 = Math.floor(sy);

  let f1 = 9e9;
  let f2 = 9e9;
  for (let dy = -1; dy <= 1; dy++) {
    const cyRaw = iy0 + dy;
    const cy = py > 0 ? floorMod(cyRaw, py) : cyRaw;
    for (let dx = -1; dx <= 1; dx++) {
      const cxRaw = ix0 + dx;
      const cx = floorMod(cxRaw, px);
      const h = hash2(seed, cx, cy);
      const jx = toUnit(h);
      const jy = toUnit(hash2(seed ^ 0x517c_c1b7, cx, cy));
      const rx = cxRaw + 0.15 + jx * 0.7 - sx;
      const ry = cyRaw + 0.15 + jy * 0.7 - sy;
      const d2 = rx * rx + ry * ry;
      if (d2 < f1) {
        f2 = f1;
        f1 = d2;
      } else if (d2 < f2) {
        f2 = d2;
      }
    }
  }
  const d1 = Math.sqrt(f1);
  const d2 = Math.sqrt(f2);
  if (mode === 'worley-f1') return Math.max(-1, Math.min(1, d1 * 2.1 - 1));
  if (mode === 'worley-f2') return Math.max(-1, Math.min(1, d2 * 1.4 - 1));
  return Math.max(-1, Math.min(1, (d2 - d1) * 2.4 - 1));
}

function colorForValue(v: number, palette: PaletteId, rgbOut: [number, number, number]): void {
  const t = Math.max(0, Math.min(1, v * 0.5 + 0.5));
  if (palette === 'grayscale') {
    const c = Math.round(t * 255);
    rgbOut[0] = c;
    rgbOut[1] = c;
    rgbOut[2] = c;
    return;
  }
  if (palette === 'heatmap') {
    // Deep indigo -> cyan -> amber -> white
    if (t < 0.35) {
      const u = t / 0.35;
      rgbOut[0] = Math.round(lerp(18, 22, u));
      rgbOut[1] = Math.round(lerp(24, 150, u));
      rgbOut[2] = Math.round(lerp(82, 210, u));
    } else if (t < 0.7) {
      const u = (t - 0.35) / 0.35;
      rgbOut[0] = Math.round(lerp(22, 245, u));
      rgbOut[1] = Math.round(lerp(150, 175, u));
      rgbOut[2] = Math.round(lerp(210, 48, u));
    } else {
      const u = (t - 0.7) / 0.3;
      rgbOut[0] = Math.round(lerp(245, 255, u));
      rgbOut[1] = Math.round(lerp(175, 250, u));
      rgbOut[2] = Math.round(lerp(48, 235, u));
    }
    return;
  }
  if (palette === 'contours') {
    const band = Math.abs(((t * 14) % 1) - 0.5);
    const iso = band < 0.08 ? 255 : Math.round(t * 175 + 24);
    rgbOut[0] = band < 0.08 ? 147 : Math.round(iso * 0.65);
    rgbOut[1] = band < 0.08 ? 229 : Math.round(iso * 0.85);
    rgbOut[2] = iso;
    return;
  }
  // relief: sea -> shore -> highland meadow -> ridge rock -> snow
  if (t < 0.44) {
    const u = t / 0.44;
    rgbOut[0] = Math.round(lerp(14, 34, u));
    rgbOut[1] = Math.round(lerp(36, 98, u));
    rgbOut[2] = Math.round(lerp(88, 152, u));
  } else if (t < 0.5) {
    const u = (t - 0.44) / 0.06;
    rgbOut[0] = Math.round(lerp(182, 206, u));
    rgbOut[1] = Math.round(lerp(168, 188, u));
    rgbOut[2] = Math.round(lerp(122, 134, u));
  } else if (t < 0.72) {
    const u = (t - 0.5) / 0.22;
    rgbOut[0] = Math.round(lerp(54, 108, u));
    rgbOut[1] = Math.round(lerp(106, 132, u));
    rgbOut[2] = Math.round(lerp(48, 72, u));
  } else if (t < 0.88) {
    const u = (t - 0.72) / 0.16;
    rgbOut[0] = Math.round(lerp(116, 156, u));
    rgbOut[1] = Math.round(lerp(118, 154, u));
    rgbOut[2] = Math.round(lerp(122, 156, u));
  } else {
    const u = (t - 0.88) / 0.12;
    rgbOut[0] = Math.round(lerp(195, 246, u));
    rgbOut[1] = Math.round(lerp(202, 250, u));
    rgbOut[2] = Math.round(lerp(212, 255, u));
  }
}

interface GridResult {
  readonly lo: number;
  readonly hi: number;
  readonly sum: number;
  readonly usedWasm: boolean;
}

function evalGrid(
  fn: NoiseFnId,
  seed: number,
  o: Octaves,
  start: number,
  warp: number,
  x0: number,
  y0: number,
  span: number,
  w: number,
  h: number,
  useWasm: boolean,
  grid: Float64Array,
): GridResult {
  const dx = span / w;
  const dy = span / h;
  const startX = x0 + 0.5 * dx;
  const startY = y0 + 0.5 * dy;
  let usedWasm = false;

  if (useWasm && (fn === 'fbm2' || fn === 'ridged2') && isNoiseWasmAvailable()) {
    if (fn === 'fbm2') fbm2Tile(seed, startX, startY, dx, dy, w, h, o, grid, start, o.octaves);
    else ridged2Tile(seed, startX, startY, dx, dy, w, h, o, grid, start, o.octaves);
    usedWasm = true;
  } else {
    const period1: { periodX: number; periodY: number } = {
      periodX: o.firstPeriodX * 4,
      periodY: o.firstPeriodY > 0 ? o.firstPeriodY * 4 : 0,
    };
    for (let j = 0; j < h; j++) {
      const py = startY + j * dy;
      const row = j * w;
      for (let i = 0; i < w; i++) {
        const px = startX + i * dx;
        let v = 0;
        if (fn === 'fbm2') v = fbm2(seed, px, py, o, start, o.octaves);
        else if (fn === 'ridged2') v = ridged2(seed, px, py, o, start, o.octaves);
        else if (fn === 'warp2') {
          warp2(seed, px, py, o, warp, out);
          v = out[0] as number;
        } else if (fn === 'worley-f1' || fn === 'worley-f2' || fn === 'worley-edge') {
          v = evalPeriodicWorley(seed, px, py, o.firstPeriodX, o.firstPeriodY, fn);
        } else if (fn === 'gradient2') {
          v = gradient2(seed, px * 4, py * 4, period1);
        } else if (fn === 'value2') {
          v = value2(seed, px * 4, py * 4, period1);
        } else {
          gradient2d(seed, px * 4, py * 4, period1, out);
          v = Math.min(1, Math.hypot(out[1] as number, out[2] as number) / 3) * 2 - 1;
        }
        grid[row + i] = v;
      }
    }
  }

  let lo = Infinity;
  let hi = -Infinity;
  let sum = 0;
  for (let k = 0; k < grid.length; k++) {
    const v = grid[k] as number;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    sum += v;
  }
  return { lo, hi, sum, usedWasm };
}

function paintCanvas(canvas: HTMLCanvasElement, grid: Float64Array, palette: PaletteId): void {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const rgb: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < grid.length; i++) {
    colorForValue(grid[i] as number, palette, rgb);
    const k = i * 4;
    img.data[k] = rgb[0];
    img.data[k + 1] = rgb[1];
    img.data[k + 2] = rgb[2];
    img.data[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function render(): void {
  const fn = sel('fn') as NoiseFnId;
  const palette = sel('palette') as PaletteId;
  const useWasm = checked('useWasm');
  const octaves = num('octaves');
  const start = Math.min(num('start'), octaves - 1);
  const gain = num('gain');
  const warp = num('warp');
  const period = num('period');
  const span = num('span');
  const offsetY = num('offsetY');
  const seedIdx = num('seed');
  const toroidalY = checked('toroidalY');
  const seamLine = checked('seamLine');

  show('octavesOut', String(octaves));
  show('startOut', String(start));
  show('gainOut', gain.toFixed(2));
  show('warpOut', warp.toFixed(2));
  show('periodOut', String(period));
  show('spanOut', span.toFixed(2));
  show('offsetYOut', offsetY.toFixed(1));
  show('seedOut', String(seedIdx));
  tilesWrap.dataset.seamLine = seamLine ? 'true' : 'false';

  const seed = seed32(seedFromName(`workbench-${seedIdx}`));
  const o: Octaves = {
    octaves,
    lacunarity: 2,
    gain,
    firstPeriodX: period,
    firstPeriodY: toroidalY ? period : 0,
  };

  const t0 = performance.now();
  const r1 = evalGrid(
    fn,
    seed,
    o,
    start,
    warp,
    period - span,
    offsetY,
    span,
    left.width,
    left.height,
    useWasm,
    leftGrid,
  );
  const r2 = evalGrid(
    fn,
    seed,
    o,
    start,
    warp,
    0,
    offsetY,
    span,
    right.width,
    right.height,
    useWasm,
    rightGrid,
  );
  const ms = performance.now() - t0;

  paintCanvas(left, leftGrid, palette);
  paintCanvas(right, rightGrid, palette);

  // Measure periodic seam continuity across left[:, w-1] <-> right[:, 0]
  const w = left.width;
  const h = left.height;
  let maxSeamJump = 0;
  let sumSeamJump = 0;
  for (let j = 0; j < h; j++) {
    const diff = Math.abs((leftGrid[j * w + (w - 1)] as number) - (rightGrid[j * w] as number));
    if (diff > maxSeamJump) maxSeamJump = diff;
    sumSeamJump += diff;
  }
  const meanSeamJump = sumSeamJump / h;

  const n = leftGrid.length + rightGrid.length;
  const mean = (r1.sum + r2.sum) / n;
  const kernelMode =
    r1.usedWasm && r2.usedWasm
      ? 'WASM tile kernel'
      : fn === 'fbm2' || fn === 'ridged2'
        ? 'TS reference'
        : fn.startsWith('worley')
          ? 'Periodic Worley (TS)'
          : 'TS scalar';

  stats.textContent =
    `${n} samples in ${ms.toFixed(1)} ms (${((ms * 1e6) / n).toFixed(0)} ns/sample)\n` +
    `engine: ${kernelMode} (WASM ready: ${isNoiseWasmAvailable()})\n` +
    `range: [${Math.min(r1.lo, r2.lo).toFixed(3)}, ${Math.max(r1.hi, r2.hi).toFixed(3)}] · mean ${mean.toFixed(3)}\n` +
    `seam delta (x=period | 0): max ${maxSeamJump.toFixed(4)} · mean ${meanSeamJump.toFixed(4)}`;
}

function applyPreset(preset: PresetId): void {
  for (const btn of presetButtons) {
    btn.setAttribute('aria-pressed', btn.dataset.preset === preset ? 'true' : 'false');
  }
  if (preset === 'terrain') {
    setField('fn', 'fbm2');
    setField('palette', 'relief');
    setField('octaves', '8');
    setField('start', '0');
    setField('gain', '0.50');
    setField('warp', '0.75');
    setField('period', '4');
    setField('span', '1');
  } else if (preset === 'ridges') {
    setField('fn', 'ridged2');
    setField('palette', 'contours');
    setField('octaves', '8');
    setField('start', '0');
    setField('gain', '0.52');
    setField('warp', '0.75');
    setField('period', '4');
    setField('span', '1');
  } else if (preset === 'warp') {
    setField('fn', 'warp2');
    setField('palette', 'heatmap');
    setField('octaves', '7');
    setField('start', '0');
    setField('gain', '0.50');
    setField('warp', '1.35');
    setField('period', '4');
    setField('span', '1');
  } else if (preset === 'worley') {
    setField('fn', 'worley-edge');
    setField('palette', 'relief');
    setField('octaves', '6');
    setField('start', '0');
    setField('gain', '0.50');
    setField('warp', '0.50');
    setField('period', '4');
    setField('span', '1');
  }
  render();
}

for (const btn of presetButtons) {
  btn.addEventListener('click', () => {
    const id = btn.dataset.preset as PresetId | undefined;
    if (id) applyPreset(id);
  });
}

form.addEventListener('input', () => {
  for (const btn of presetButtons) btn.setAttribute('aria-pressed', 'false');
  render();
});
form.addEventListener('change', render);
applyPreset('terrain');
