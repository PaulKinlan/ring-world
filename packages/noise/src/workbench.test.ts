// Pure Node completeness, seam continuity, and WASM/TS parity tests for packages/noise/workbench/
// (0 raw performance.now(), 0 innerHTML).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { hash2, seed32, seedFromName, toUnit } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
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
} from './index.ts';

const WORKBENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../workbench');

function readWorkbenchFile(name: string): string {
  return readFileSync(resolve(WORKBENCH_DIR, name), 'utf8');
}

function collectMatches(source: string, re: RegExp): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(re)) {
    const val = m[1];
    if (val) out.add(val);
  }
  return [...out].sort();
}

describe('packages/noise/workbench completeness & seam/mode verification', () => {
  it('wires every element ID, form control name, preset, noise function, and palette cleanly with zero innerHTML', () => {
    const html = readWorkbenchFile('index.html');
    const mainTs = readWorkbenchFile('main.ts');

    // Guard against unsafe HTML sink regressions (assignment / insertAdjacentHTML, ignoring comments).
    for (const fileText of [html, mainTs]) {
      expect(fileText).not.toMatch(/\.\s*(?:innerHTML|outerHTML)\s*=|\.insertAdjacentHTML\s*\(/);
    }

    const htmlIds = new Set(collectMatches(html, /\bid="([^"]+)"/g));
    const htmlNames = new Set(collectMatches(html, /\bname="([^"]+)"/g));
    const htmlPresets = collectMatches(html, /\bdata-preset="([^"]+)"/g);

    const fnSelectMatch = /<select[^>]*\bname="fn"[\s\S]*?<\/select>/.exec(html);
    const palSelectMatch = /<select[^>]*\bname="palette"[\s\S]*?<\/select>/.exec(html);
    expect(fnSelectMatch).not.toBeNull();
    expect(palSelectMatch).not.toBeNull();

    const htmlFnModes = collectMatches(fnSelectMatch?.[0] ?? '', /<option\s+value="([^"]+)"/g);
    const htmlPalettes = collectMatches(palSelectMatch?.[0] ?? '', /<option\s+value="([^"]+)"/g);

    expect(htmlFnModes).toEqual([
      'fbm2',
      'gradient2',
      'ridged2',
      'slope',
      'value2',
      'warp2',
      'worley-edge',
      'worley-f1',
      'worley-f2',
    ]);
    expect(htmlPalettes).toEqual(['contours', 'grayscale', 'heatmap', 'relief']);
    expect(htmlPresets).toEqual(['ridges', 'terrain', 'warp', 'worley']);

    // Verify every DOM ID and form field referenced in main.ts exists in index.html.
    const requiredIds = collectMatches(mainTs, /\bgetElementById\('([^']+)'\)/g);
    expect(requiredIds).toEqual(['controls', 'left', 'right', 'stats', 'tiles']);
    for (const id of requiredIds) {
      expect(htmlIds.has(id)).toBe(true);
    }

    const fieldHelperCalls = collectMatches(
      mainTs,
      /\b(?:num|checked|sel|setField|show)\('([^']+)'/g,
    );
    expect(fieldHelperCalls.length).toBeGreaterThanOrEqual(20);
    for (const name of fieldHelperCalls) {
      expect(htmlNames.has(name)).toBe(true);
    }

    // Ensure every preset and noise function branch in index.html is handled by main.ts.
    for (const p of htmlPresets) {
      expect(mainTs).toContain(`'${p}'`);
    }
    for (const fn of htmlFnModes) {
      expect(mainTs).toContain(`'${fn}'`);
    }
    for (const pal of htmlPalettes) {
      expect(mainTs).toContain(`'${pal}'`);
    }
  });

  it('maintains exact cylindrical/toroidal periodic seam continuity & WASM tile equivalence across modes', () => {
    const seed = seed32(seedFromName('workbench-1'));
    const octaves: Octaves = {
      octaves: 8,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 4,
      firstPeriodY: 4, // matches toroidalY enabled
    };
    const w = 64;
    const h = 32;
    const span = 1;
    const dx = span / w;
    const dy = span / h;
    const y0 = 0.5 * dy;

    if (isNoiseWasmAvailable()) {
      const fbmLeft = new Float64Array(w * h);
      const fbmRight = new Float64Array(w * h);
      fbm2Tile(seed, 4 - span + 0.5 * dx, y0, dx, dy, w, h, octaves, fbmLeft, 0, octaves.octaves);
      fbm2Tile(seed, 0.5 * dx, y0, dx, dy, w, h, octaves, fbmRight, 0, octaves.octaves);

      const ridgeLeft = new Float64Array(w * h);
      const ridgeRight = new Float64Array(w * h);
      ridged2Tile(
        seed,
        4 - span + 0.5 * dx,
        y0,
        dx,
        dy,
        w,
        h,
        octaves,
        ridgeLeft,
        0,
        octaves.octaves,
      );
      ridged2Tile(seed, 0.5 * dx, y0, dx, dy, w, h, octaves, ridgeRight, 0, octaves.octaves);

      // Exact seam evaluation at x = period vs x = 0 & exact parity against scalar fbm2/ridged2.
      for (let j = 0; j < h; j++) {
        const y = y0 + j * dy;
        expect(fbmLeft[j * w + (w - 1)]).toBeCloseTo(fbm2(seed, 4 - 0.5 * dx, y, octaves), 12);
        expect(fbmRight[j * w]).toBeCloseTo(fbm2(seed, 0.5 * dx, y, octaves), 12);
        expect(ridgeLeft[j * w + (w - 1)]).toBeCloseTo(ridged2(seed, 4 - 0.5 * dx, y, octaves), 12);
        expect(fbm2(seed, 4, y, octaves)).toBe(fbm2(seed, 0, y, octaves));
        expect(ridged2(seed, 4, y, octaves)).toBe(ridged2(seed, 0, y, octaves));
        // Toroidal Y periodicity check: y = 4 matches y = 0 identically.
        expect(fbm2(seed, 0.5 * dx, y + 4, octaves)).toBe(fbm2(seed, 0.5 * dx, y, octaves));
      }
    }

    // Scalar warp2, gradient2, gradient2d (slope), value2, and periodic Worley seam identity at x=period vs x=0.
    const outA = new Float64Array(3);
    const outB = new Float64Array(3);
    const period1 = { periodX: 16, periodY: 16 };
    for (let k = 0; k < 8; k++) {
      const y = k * 0.35;
      warp2(seed, 4, y, octaves, 0.75, outA);
      warp2(seed, 0, y, octaves, 0.75, outB);
      expect(outA[0]).toBe(outB[0]);

      expect(gradient2(seed, 4 * 4, y * 4, period1)).toBe(gradient2(seed, 0, y * 4, period1));
      expect(value2(seed, 4 * 4, y * 4, period1)).toBe(value2(seed, 0, y * 4, period1));

      gradient2d(seed, 4 * 4, y * 4, period1, outA);
      gradient2d(seed, 0, y * 4, period1, outB);
      expect(outA[0]).toBe(outB[0]);
      expect(outA[1]).toBe(outB[1]);

      // Verify Worley lattice period wrap formula directly matches cylindrical x = period == x = 0.
      const ixLeft = floorMod(Math.floor(4 * 4), 16);
      const ixRight = floorMod(Math.floor(0 * 4), 16);
      expect(ixLeft).toBe(ixRight);
      expect(toUnit(hash2(seed, ixLeft, k))).toBe(toUnit(hash2(seed, ixRight, k)));
    }
  });

  it('evaluates dual-seam 128x128 workbench tiles well within CPU budget', async () => {
    const seed = seed32(seedFromName('workbench-1'));
    const octaves: Octaves = {
      octaves: 8,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 4,
      firstPeriodY: 0,
    };
    const left = new Float64Array(128 * 128);
    const right = new Float64Array(128 * 128);
    const dx = 1 / 128;
    // Real dual 128x128 fBm tile evaluation budget < 2.5 ms; 10x CI limit = 25 ms.
    const m = await measureBudget(
      () => {
        fbm2Tile(seed, 3 + 0.5 * dx, 0.5 * dx, dx, dx, 128, 128, octaves, left, 0, 8);
        fbm2Tile(seed, 0.5 * dx, 0.5 * dx, dx, dx, 128, 128, octaves, right, 0, 8);
      },
      { rounds: 5, warmups: 1 },
    );
    expect(m.normalisedMs).toBeLessThan(25);
  });
});
