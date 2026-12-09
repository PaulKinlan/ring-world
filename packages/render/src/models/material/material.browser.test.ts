// WebGPU checks for the model material (#1103): the WGSL compiles, and a sphere drawn with
// modelSurface() under two conditions and two provinces gives images that differ and are not flat.
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../../device/device.ts';
import { createModelMaterialPreview, type ModelMaterialPreview } from './preview.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

const W = 96;
const H = 96;

function changedPixels(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > 6) n++;
  }
  return n;
}

/** Standard deviation of luma over the middle of the image, where the sphere is. */
function centreSpread(px: Uint8Array): number {
  const vals: number[] = [];
  for (let y = H * 0.3; y < H * 0.7; y++) {
    for (let x = W * 0.3; x < W * 0.7; x++) {
      const i = (Math.floor(y) * W + Math.floor(x)) * 4;
      vals.push(0.2126 * (px[i] ?? 0) + 0.7152 * (px[i + 1] ?? 0) + 0.0722 * (px[i + 2] ?? 0));
    }
  }
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
}

async function preview(): Promise<ModelMaterialPreview | undefined> {
  if (!(await navigator.gpu?.requestAdapter())) return undefined;
  const { device } = await createGpu();
  cleanups.push(() => device.destroy());
  const p = await createModelMaterialPreview(device);
  cleanups.push(() => p.destroy());
  return p;
}

describe('modelSurface on the GPU', () => {
  it('compiles and draws a sphere that differs by condition and by province', async (t) => {
    const p = await preview();
    if (!p) return t.skip();
    const draw = (condition: 'pristine' | 'wrecked', province: string) =>
      p.render({ cultureSeed: 7, condition, province }, { shape: 'sphere', width: W, height: H });

    const pristineMoss = await draw('pristine', 'redwold');
    const wreckedMoss = await draw('wrecked', 'redwold');
    const pristineSnow = await draw('pristine', 'blue-shelf');
    const wreckedSnow = await draw('wrecked', 'blue-shelf');
    const all = [pristineMoss, wreckedMoss, pristineSnow, wreckedSnow];

    for (const img of all) expect(centreSpread(img)).toBeGreaterThan(4);
    const minDiff = W * H * 0.03;
    expect(changedPixels(pristineMoss, wreckedMoss)).toBeGreaterThan(minDiff);
    expect(changedPixels(pristineSnow, wreckedSnow)).toBeGreaterThan(minDiff);
    expect(changedPixels(pristineMoss, pristineSnow)).toBeGreaterThan(minDiff);
    expect(changedPixels(wreckedMoss, wreckedSnow)).toBeGreaterThan(minDiff);
  });

  it('varies by culture and by instance seed', async (t) => {
    const p = await preview();
    if (!p) return t.skip();
    const base = { condition: 'weathered' as const, province: 'banded-reach' };
    const a = await p.render({ ...base, cultureSeed: 1 }, { shape: 'tower', width: W, height: H });
    const b = await p.render({ ...base, cultureSeed: 2 }, { shape: 'tower', width: W, height: H });
    const c = await p.render(
      { ...base, cultureSeed: 1 },
      { shape: 'tower', width: W, height: H, tintSeed: 0.9 },
    );
    expect(changedPixels(a, b)).toBeGreaterThan(W * H * 0.05);
    expect(changedPixels(a, c)).toBeGreaterThan(0);
  });
});

describe('per-model material names on the GPU', () => {
  it('renders the base names in order exactly as no names, and a remap differently', async (t) => {
    const p = await preview();
    if (!p) return t.skip();
    const params = { cultureSeed: 7, condition: 'weathered' as const, province: 'redwold' };
    const opts = { shape: 'tower' as const, width: W, height: H };
    const none = await p.render(params, opts);
    const base = await p.render(params, {
      ...opts,
      materials: ['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'marking', 'glass'],
    });
    const remap = await p.render(params, { ...opts, materials: ['stone', 'stone', 'stone'] });
    expect(changedPixels(none, base)).toBe(0);
    expect(changedPixels(none, remap)).toBeGreaterThan(W * H * 0.03);
  });
});
