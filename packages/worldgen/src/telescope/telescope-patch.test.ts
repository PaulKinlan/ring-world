// Tests first for `worldgen-telescope-patch` (#4930, design 54): the patch height matches the
// terrain function sampled directly, the same request gives the same patch, and patches that
// overlap agree texel for texel (no seams).
import type { RingPos, RingSpec } from '@arcward/core';
import { TILE_BASE_M, WATER_KIND_IDS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { ensureGeneratorForSpec } from '../generators/lazy.ts';
import { baseHeightAt, heightAt, omittedOctaveBound } from '../terrain/layers.ts';
import { registerJobHandlers } from '../worker.ts';
import {
  clearTelescopeCache,
  TELESCOPE_COVER,
  TELESCOPE_FINE_MAX_LEVEL,
  TELESCOPE_PATCH_SIZE,
  type TelescopePatch,
  telescopeIndexAt,
  telescopePatch,
  telescopePatchLayout,
  telescopeTexelPos,
} from './index.ts';
import { jobHandler } from './job.ts';

const N = TELESCOPE_PATCH_SIZE;

/** A small seeded generator for picking test places. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;

const ctxCache = new Map<string, RingContext>();
function ctxFor(preset: string, name = 'amber-hollow'): RingContext {
  const key = `${preset}/${name}`;
  let ctx = ctxCache.get(key);
  if (!ctx) {
    const { spec } = ringSpecFromName(name, ALL_PRESETS[preset] as never) as { spec: RingSpec };
    ctx = ringContext(spec);
    ctxCache.set(key, ctx);
  }
  return ctx;
}

function posAt(ctx: RingContext, sFrac: number, uNorm: number): RingPos {
  const x = sFrac * ctx.tilesAround0;
  const ts0 = Math.floor(x);
  return { ts0, s: (x - ts0) * TILE_BASE_M, u: uNorm * ctx.halfWidthM, h: 0 };
}

beforeAll(async () => {
  for (const preset of Object.keys(cylinderPresets)) {
    await ensureGeneratorForSpec(ctxFor(preset).spec);
  }
});

describe('telescopePatchLayout', () => {
  it('covers the asked square with a power-of-two step, snapped to the tile grid', () => {
    const ctx = ctxFor('great');
    const rand = mulberry32(11);
    for (let n = 0; n < 200; n++) {
      const centre = posAt(ctx, rand(), (rand() * 2 - 1) * 0.6);
      const widthM = 20 * 2 ** (rand() * 22);
      const lay = telescopePatchLayout(ctx, centre, widthM);
      expect(lay.stepM).toBe(2 ** lay.level);
      expect(lay.widthM).toBe(lay.stepM * N);
      expect(lay.widthM).toBeGreaterThanOrEqual(widthM * 2);
      // The asked square sits inside the patch.
      const cx = centre.ts0 * TILE_BASE_M + centre.s;
      const o = lay.origin.ts0 * TILE_BASE_M + lay.origin.s;
      const circ = ctx.tilesAround0 * TILE_BASE_M;
      const fromOrigin = (((cx - o) % circ) + circ) % circ;
      expect(fromOrigin - widthM / 2).toBeGreaterThanOrEqual(0);
      expect(fromOrigin + widthM / 2).toBeLessThanOrEqual(lay.widthM);
      expect(centre.u - widthM / 2).toBeGreaterThanOrEqual(lay.origin.u);
      expect(centre.u + widthM / 2).toBeLessThanOrEqual(lay.origin.u + lay.widthM);
    }
  });

  it('never makes a patch longer than half the way round a small world', () => {
    const ctx = ctxFor('islandThree');
    const lay = telescopePatchLayout(ctx, posAt(ctx, 0.3, 0), 1e9);
    expect(lay.widthM).toBeLessThanOrEqual((ctx.tilesAround0 * TILE_BASE_M) / 2);
    expect(lay.covered).toBe(false);
  });

  it('rejects a width that is not a positive number', () => {
    const ctx = ctxFor('small');
    for (const w of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => telescopePatchLayout(ctx, posAt(ctx, 0.1, 0), w)).toThrow(RangeError);
    }
  });
});

describe('telescopePatch', () => {
  it('matches the terrain function sampled directly at 50 random points (carved, close in)', () => {
    const rand = mulberry32(4930);
    let checked = 0;
    let exact = 0;
    for (const preset of ['small', 'bishop', 'orbital', 'tuned', 'great']) {
      const ctx = ctxFor(preset);
      for (const widthM of [30, 500, 3000]) {
        const centre = posAt(ctx, rand(), (rand() * 2 - 1) * 0.7);
        const patch = telescopePatch(ctx, centre, widthM, 1000);
        expect(patch.carved).toBe(true);
        const bound = omittedOctaveBound(ctx, patch.level) + 1e-3;
        for (let k = 0; k < 4; k++) {
          const i = Math.floor(rand() * N);
          const j = Math.floor(rand() * N);
          const p = telescopeTexelPos(patch, i, j);
          const direct = heightAt(ctx, p.ts0, p.s, p.u);
          const got = patch.heights[j * N + i] as number;
          if (patch.level === 0) {
            expect(got).toBe(Math.fround(direct));
            exact++;
          } else {
            expect(Math.abs(got - direct)).toBeLessThanOrEqual(bound);
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(50);
    expect(exact).toBeGreaterThanOrEqual(15);
  });

  it('matches the uncarved terrain function within the left-out detail when far out', () => {
    const rand = mulberry32(54);
    let checked = 0;
    for (const preset of ['orbital', 'tuned', 'great']) {
      const ctx = ctxFor(preset);
      for (const widthM of [200_000, 3_000_000]) {
        const centre = posAt(ctx, rand(), (rand() * 2 - 1) * 0.2);
        const patch = telescopePatch(ctx, centre, widthM, 0);
        expect(patch.level).toBeGreaterThan(TELESCOPE_FINE_MAX_LEVEL);
        expect(patch.carved).toBe(false);
        const bound = omittedOctaveBound(ctx, Math.min(12, patch.level)) + 1e-2;
        for (let k = 0; k < 10; k++) {
          const i = Math.floor(rand() * N);
          const j = Math.floor(rand() * N);
          if (patch.cover[j * N + i] === TELESCOPE_COVER.offRing) continue;
          const p = telescopeTexelPos(patch, i, j);
          const direct = baseHeightAt(ctx, p.ts0, p.s, p.u);
          expect(Math.abs((patch.heights[j * N + i] as number) - direct)).toBeLessThanOrEqual(
            bound,
          );
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(30);
  });

  it('matches the ground on a cylinder world too', () => {
    const rand = mulberry32(3);
    for (const preset of Object.keys(cylinderPresets)) {
      const ctx = ctxFor(preset);
      const patch = telescopePatch(ctx, posAt(ctx, rand(), (rand() - 0.5) * 0.5), 40, 0);
      expect(patch.level).toBe(0);
      for (let k = 0; k < 10; k++) {
        const i = Math.floor(rand() * N);
        const j = Math.floor(rand() * N);
        const p = telescopeTexelPos(patch, i, j);
        expect(patch.heights[j * N + i]).toBe(Math.fround(heightAt(ctx, p.ts0, p.s, p.u)));
      }
    }
  });

  it('is deterministic: the same request gives the same patch, cached or not', () => {
    const ctx = ctxFor('orbital');
    const centre = posAt(ctx, 0.4321, 0.2);
    for (const widthM of [900, 400_000]) {
      const a = telescopePatch(ctx, centre, widthM, 5000);
      const cached = telescopePatch(ctx, centre, widthM, 5000);
      clearTelescopeCache();
      const fresh = telescopePatch(ringContext(ctx.spec), centre, widthM, 5000);
      for (const b of [cached, fresh]) {
        expect(b.heights).not.toBe(a.heights);
        expect(b.heights).toEqual(a.heights);
        expect(b.cover).toEqual(a.cover);
        expect(b.water).toEqual(a.water);
        expect(b.cloud).toEqual(a.cloud);
        expect(b.albedo).toEqual(a.albedo);
        expect(b.minHeightM).toBe(a.minHeightM);
        expect(b.maxHeightM).toBe(a.maxHeightM);
      }
    }
  });

  it('tiles without seams: overlapping patches agree texel for texel', () => {
    const half = N / 2;
    const cases: [string, number][] = [
      ['small', 700],
      ['great', 5000],
      ['tuned', 1_000_000],
    ];
    for (const [preset, widthM] of cases) {
      const ctx = ctxFor(preset);
      const centre = posAt(ctx, 0.618, 0.1);
      const a = telescopePatch(ctx, centre, widthM, 777);
      const shift = half * a.stepM;
      const alongS = telescopePatch(
        ctx,
        { ...centre, ts0: centre.ts0 + shift / TILE_BASE_M },
        widthM,
        777,
      );
      const alongU = telescopePatch(ctx, { ...centre, u: centre.u + shift }, widthM, 777);
      expect(alongS.level).toBe(a.level);
      let compared = 0;
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < half; i++) {
          const ia = j * N + i + half;
          const ib = j * N + i;
          expect(alongS.heights[ib]).toBe(a.heights[ia]);
          expect(alongS.cover[ib]).toBe(a.cover[ia]);
          expect(alongS.water[ib]).toBe(a.water[ia]);
          expect(alongS.cloud[ib]).toBe(a.cloud[ia]);
          expect(alongS.albedo[ib * 4 + 1]).toBe(a.albedo[ia * 4 + 1]);
          compared++;
        }
      }
      for (let j = 0; j < half; j++) {
        for (let i = 0; i < N; i++) {
          const ia = (j + half) * N + i;
          const ib = j * N + i;
          expect(alongU.heights[ib]).toBe(a.heights[ia]);
          expect(alongU.cover[ib]).toBe(a.cover[ia]);
          expect(alongU.water[ib]).toBe(a.water[ia]);
          expect(alongU.cloud[ib]).toBe(a.cloud[ia]);
          expect(alongU.albedo[ib * 4]).toBe(a.albedo[ia * 4]);
          compared++;
        }
      }
      expect(compared).toBe(N * N);
    }
  });

  it('wraps round the ring: a patch across s = 0 matches the ground on both sides', () => {
    const ctx = ctxFor('small');
    const patch = telescopePatch(ctx, { ts0: 0, s: 1, u: 0 }, 60, 0);
    const first = telescopeTexelPos(patch, 0, 5);
    const last = telescopeTexelPos(patch, N - 1, 5);
    expect(first.ts0).toBe(ctx.tilesAround0 - 1);
    expect(last.ts0).toBe(0);
    for (const [i, p] of [
      [0, first],
      [N - 1, last],
    ] as const) {
      expect(patch.heights[5 * N + i]).toBe(Math.fround(heightAt(ctx, p.ts0, p.s, p.u)));
    }
  });

  it('marks water and sea level the way the ground does, and what is off the ring', () => {
    const ctx = ctxFor('great');
    const rand = mulberry32(8);
    let sea = 0;
    let land = 0;
    for (let n = 0; n < 12; n++) {
      const patch = telescopePatch(ctx, posAt(ctx, rand(), (rand() * 2 - 1) * 0.5), 4000, 0);
      for (let k = 0; k < N * N; k += 37) {
        const w = patch.water[k] as number;
        const c = patch.cover[k] as number;
        if (w === WATER_KIND_IDS.sea) {
          expect(c).toBe(TELESCOPE_COVER.sea);
          expect(patch.heights[k] as number).toBeLessThanOrEqual(ctx.waterLevelM);
          expect(patch.albedo[k * 4 + 3]).toBe(255);
          sea++;
        } else if (w === WATER_KIND_IDS.none) {
          expect(c).toBeGreaterThanOrEqual(TELESCOPE_COVER.sand);
          expect(patch.albedo[k * 4 + 3]).toBe(0);
          land++;
        }
      }
    }
    expect(sea).toBeGreaterThan(100);
    expect(land).toBeGreaterThan(100);

    // Centred on the rim: the half past the edge of the ring is marked, not invented.
    const edge = telescopePatch(ctx, { ts0: 1000, s: 0, u: ctx.halfWidthM }, 2000, 0);
    const lastRow = (N - 1) * N;
    expect(edge.cover[lastRow + 10]).toBe(TELESCOPE_COVER.offRing);
    expect(edge.cover[10]).not.toBe(TELESCOPE_COVER.offRing);
    expect(Number.isFinite(edge.minHeightM) && Number.isFinite(edge.maxHeightM)).toBe(true);
  });

  it('carries cloud for the asked time, and only cloud changes with time', () => {
    const ctx = ctxFor('orbital');
    const centre = posAt(ctx, 0.25, 0.05);
    const a = telescopePatch(ctx, centre, 20_000, 0);
    let differs = false;
    for (let t = 1; t <= 6 && !differs; t++) {
      const b = telescopePatch(ctx, centre, 20_000, t * 40_000);
      expect(b.heights).toEqual(a.heights);
      expect(b.cover).toEqual(a.cover);
      differs = b.cloud.some((v, k) => v !== a.cloud[k]);
    }
    expect(differs).toBe(true);
    expect(a.timeS).toBe(0);
  });

  it('finds the texel under a ring position, and none outside the patch', () => {
    const ctx = ctxFor('bishop');
    const patch = telescopePatch(ctx, posAt(ctx, 0.9, -0.3), 300, 0);
    const p = telescopeTexelPos(patch, 17, 99);
    expect(telescopeIndexAt(patch, p)).toBe(99 * N + 17);
    expect(telescopeIndexAt(patch, { ...p, s: p.s + 0.4 * patch.stepM })).toBe(99 * N + 17);
    expect(telescopeIndexAt(patch, { ...p, u: p.u + patch.widthM })).toBe(-1);
  });

  it('answers as a worker job, with its arrays in the transfer list', () => {
    expect(registerJobHandlers({ './telescope/job.ts': { jobHandler } as never }).size).toBe(1);
    const ctx = ctxFor('small');
    const centre = posAt(ctx, 0.5, 0);
    const out = jobHandler.handle(ctx, {
      kind: 'genTelescopePatch',
      ringKey: ctx.ringKey,
      centre,
      widthM: 800,
      timeS: 12,
    }) as { result: { kind: string; data: TelescopePatch }; transfer: ArrayBuffer[] };
    expect(out.result.kind).toBe('telescopePatch');
    expect(out.result.data.heights.length).toBe(N * N);
    expect(out.transfer.length).toBe(5);
    expect(out.transfer).toContain(out.result.data.heights.buffer);
    expect(() =>
      jobHandler.handle(ctx, {
        kind: 'genTelescopePatch',
        ringKey: ctx.ringKey,
        centre,
        widthM: -1,
        timeS: 0,
      }),
    ).toThrow(RangeError);
  });

  it('makes a new close-in patch within ten times the 6 ms budget', async () => {
    // Real budget: 6 ms per patch on the worldgen worker (task file). Test limit 10x (rule 9).
    const BUDGET_MS = 6;
    const lines: string[] = [];
    for (const [preset, widthM] of [
      ['great', 2000],
      ['small', 2000],
      ['orbital', 150],
      ['tuned', 500_000],
      ['great', 40_000_000],
    ] as const) {
      const ctx = ctxFor(preset);
      telescopePatch(ctx, posAt(ctx, 0.5, 0), widthM, 0);
      let n = 0;
      const m = await measureBudget(
        () => {
          // A new place each time: nothing comes from the cache.
          n++;
          telescopePatch(ctx, posAt(ctx, (0.11 + n * 0.0137) % 1, ((n % 7) - 3) * 0.1), widthM, n);
        },
        { rounds: 5, warmups: 2, pauseMs: 2 },
      );
      lines.push(`${preset} ${widthM} m: ${m.normalisedMs.toFixed(2)} ms (raw ${m.ms.toFixed(2)})`);
      expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10);
    }
    // Following a gaze: each patch is the next block along, so two of its four tiles are
    // already made and the province's rivers are known.
    for (const preset of ['small', 'great'] as const) {
      const ctx = ctxFor(preset);
      const start = posAt(ctx, 0.37, 0.1);
      let n = 0;
      const m = await measureBudget(
        () => {
          n++;
          telescopePatch(ctx, { ...start, ts0: start.ts0 + n * 16 }, 2000, n);
        },
        { rounds: 5, warmups: 2, pauseMs: 2 },
      );
      lines.push(`${preset} 2000 m, next block along: ${m.normalisedMs.toFixed(2)} ms`);
      expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10);
    }
    console.log(
      `telescopePatch, new place each call (budget ${BUDGET_MS} ms): ${lines.join('; ')}`,
    );
  });
});
