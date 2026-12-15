// Tests for sparse deterministic lone-ruin / field-outpost placement (#5375).
import {
  deltaPosS,
  floorMod,
  type ModelSite,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { createWater } from '../water/water-at.ts';
import {
  LONE_OUTPOST_CELL_M,
  LONE_OUTPOST_MAX_ATTEMPTS,
  loneOutpostSitesFor,
} from './lone-outpost.ts';
import {
  isModelSitePosInOneillWindow,
  ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
  oneillModelSiteBandPairCount,
} from './option-b.ts';
import {
  MODEL_SITE_FOOTPRINT_HALF_M,
  MODEL_SITE_MAX_LEVEL,
  MODEL_SITE_MAX_SLOPE_TAN,
  modelSitesFor,
} from './sites.ts';

function siteKey(s: ModelSite): string {
  return `${s.modelKind}:${s.pos.ts0}:${s.pos.s.toFixed(6)}:${s.pos.u.toFixed(6)}:${s.seed}`;
}

describe('loneOutpostSitesFor (#5375)', () => {
  it('validates TileKey arguments and degrades safely for degenerate RingContext', () => {
    const spec = ringSpecFromName('lone-outpost-val', presets.small).spec;
    const ctx = ringContext(spec);
    expect(() => loneOutpostSitesFor(ctx, null as unknown as TileKey)).toThrow(RangeError);
    expect(() => loneOutpostSitesFor(ctx, { level: -1, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() =>
      loneOutpostSitesFor(ctx, { level: MODEL_SITE_MAX_LEVEL + 1, ts: 0, tu: 0 }),
    ).toThrow(RangeError);
    expect(() => loneOutpostSitesFor(ctx, { level: 2, ts: 1.5, tu: 0 })).toThrow(RangeError);

    const badCtx = {
      ...ctx,
      spec: { ...spec, circumferenceM: 0 },
    } as RingContext;
    expect(loneOutpostSitesFor(badCtx, { level: 2, ts: 0, tu: 0 }).sites).toEqual([]);
  });

  it('agrees bit-for-bit across tile levels (level-2 256 m vs level-4 1,024 m vs level-5 2,048 m vs level-6 4,096 m)', () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const ctx = ringContext(spec);
    const parent: TileKey = { level: 6, ts: 10, tu: 0 };
    const parentRes = loneOutpostSitesFor(ctx, parent);
    const parentMap = new Map(parentRes.sites.map((s) => [siteKey(s), s]));

    // Level-5 children (2x2)
    const l5Sites: ModelSite[] = [];
    for (let ds = 0; ds < 2; ds++) {
      for (let du = 0; du < 2; du++) {
        l5Sites.push(
          ...loneOutpostSitesFor(ctx, { level: 5, ts: parent.ts * 2 + ds, tu: parent.tu * 2 + du })
            .sites,
        );
      }
    }
    expect(new Map(l5Sites.map((s) => [siteKey(s), s]))).toEqual(parentMap);

    // Level-4 (1,024 m sub-cells): each holds <= 1 site and union matches parent.
    const l4Sites: ModelSite[] = [];
    for (let ds = 0; ds < 4; ds++) {
      for (let du = 0; du < 4; du++) {
        const sub = loneOutpostSitesFor(ctx, {
          level: 4,
          ts: parent.ts * 4 + ds,
          tu: parent.tu * 4 + du,
        });
        expect(sub.sites.length).toBeLessThanOrEqual(1);
        l4Sites.push(...sub.sites);
      }
    }
    expect(new Map(l4Sites.map((s) => [siteKey(s), s]))).toEqual(parentMap);

    // Level-2 (256 m runtime worker tiles) inside the first level-4 sub-cell
    const sub4: TileKey = { level: 4, ts: parent.ts * 4, tu: parent.tu * 4 };
    const l2Sites: ModelSite[] = [];
    for (let ds = 0; ds < 4; ds++) {
      for (let du = 0; du < 4; du++) {
        l2Sites.push(
          ...loneOutpostSitesFor(ctx, {
            level: 2,
            ts: sub4.ts * 4 + ds,
            tu: sub4.tu * 4 + du,
          }).sites,
        );
      }
    }
    expect(new Map(l2Sites.map((s) => [siteKey(s), s]))).toEqual(
      new Map(loneOutpostSitesFor(ctx, sub4).sites.map((s) => [siteKey(s), s])),
    );
  });

  it('never spawns in water, steep slopes (> 25°), cluster cells, or Option B glass windows', () => {
    const specs = [
      ringSpecFromName('lone-outpost-small', presets.small).spec,
      ringSpecFromName('lone-outpost-tuned', presets.tuned).spec,
      ringSpecFromName('lone-outpost-banded', { ...presets.small, generator: 'oneill-banded-v1' })
        .spec,
    ];
    for (const spec of specs) {
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      const n5 = tilesAround(5, spec.circumferenceM);
      const optBPairs = oneillModelSiteBandPairCount(spec);
      const optBMargin =
        optBPairs > 0
          ? ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC +
            Math.min(0.05, (MODEL_SITE_FOOTPRINT_HALF_M + 2) / spec.circumferenceM)
          : 0;

      let checkedSites = 0;
      for (let i = 0; i < 40; i++) {
        const ts = Math.floor((i * 0.6180339887 * n5) % n5);
        const tu = (i % 3) - 1;
        const key: TileKey = { level: 5, ts, tu };
        const clusters = modelSitesFor(ctx, key).sites;
        const outposts = loneOutpostSitesFor(ctx, key).sites;
        // Strictly suppressed whenever the enclosing 2,048 m cell holds a cluster site.
        if (clusters.length > 0) {
          expect(outposts.length).toBe(0);
          continue;
        }
        // At most 1 per 1,024 m sub-cell => at most 4 per 2,048 m cell.
        expect(outposts.length).toBeLessThanOrEqual(4);
        for (const site of outposts) {
          checkedSites++;
          expect(site.modelKind === 'ruin' || site.modelKind === 'station').toBe(true);
          expect(site.pos.h).toBeGreaterThan(ctx.waterLevelM);
          expect(water.waterAt(site.pos.ts0, site.pos.s, site.pos.u).kind).toBe('none');
          expect(site.yawRad).toBeGreaterThanOrEqual(0);
          expect(site.yawRad).toBeLessThan(Math.PI * 2);
          expect(site.scale).toBeGreaterThanOrEqual(0.9);
          expect(site.scale).toBeLessThanOrEqual(1.25);
          if (optBPairs > 0) {
            expect(isModelSitePosInOneillWindow(spec, site.pos.ts0, site.pos.s, optBMargin)).toBe(
              false,
            );
          }
          const f = MODEL_SITE_FOOTPRINT_HALF_M;
          const hsp = heightAt(ctx, site.pos.ts0, site.pos.s + f, site.pos.u);
          const hsm = heightAt(ctx, site.pos.ts0, site.pos.s - f, site.pos.u);
          const hup = heightAt(ctx, site.pos.ts0, site.pos.s, site.pos.u + f);
          const hum = heightAt(ctx, site.pos.ts0, site.pos.s, site.pos.u - f);
          const gs = (hsp - hsm) / (2 * f);
          const gu = (hup - hum) / (2 * f);
          expect(gs * gs + gu * gu).toBeLessThanOrEqual(
            MODEL_SITE_MAX_SLOPE_TAN * MODEL_SITE_MAX_SLOPE_TAN + 1e-12,
          );
        }
      }
      expect(checkedSites).toBeGreaterThan(0);
    }
  });

  it('raises 60-spot roaming visibility to ~40-65% without clutter while keeping all 7 ref-* visual baselines clean', () => {
    // 1. Zero lone outposts inside any of the 7 amber-hollow visual-baseline FOV cones (<= 2.2 km).
    const tunedCtx = ringContext(ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec);
    const greatCtx = ringContext(ringSpecFromName('amber-hollow', { ringClass: 'great' }).spec);
    const refViews = [
      {
        id: 'ref-first-light',
        ctx: tunedCtx,
        pos: { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 },
        yaw: 0,
      },
      {
        id: 'ref-into-the-star',
        ctx: tunedCtx,
        pos: { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 },
        yaw: Math.PI,
      },
      {
        id: 'ref-high-day',
        ctx: tunedCtx,
        pos: { ts0: 34_089_392, s: 0, u: -2_688_000, h: 140 },
        yaw: 0.209,
      },
      {
        id: 'ref-long-dusk',
        ctx: tunedCtx,
        pos: { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 },
        yaw: Math.PI,
      },
      {
        id: 'ref-from-the-ridge',
        ctx: tunedCtx,
        pos: { ts0: 34_089_392, s: 0, u: -2_688_000, h: 1000 },
        yaw: 0.175,
      },
      {
        id: 'ref-under-the-plate',
        ctx: greatCtx,
        pos: { ts0: 6_926_336, s: 0, u: 59_768_832, h: 155.91 },
        yaw: 0,
      },
      {
        id: 'ref-into-the-ground',
        ctx: tunedCtx,
        pos: { ts0: 974_848, s: 0, u: 1_048_576, h: 175 },
        yaw: 0.244,
      },
    ];
    const cosHalfFov = Math.cos((65 * Math.PI) / 180);
    for (const ref of refViews) {
      const circ = ref.ctx.spec.circumferenceM;
      const fx = Math.cos(ref.yaw);
      const fy = Math.sin(ref.yaw);
      const sAbs = ref.pos.ts0 * TILE_BASE_M + ref.pos.s;
      const ls0 = Math.floor(sAbs / LONE_OUTPOST_CELL_M);
      const lu0 = Math.floor(ref.pos.u / LONE_OUTPOST_CELL_M);
      const n4 = tilesAround(4, circ);
      for (let ds = -3; ds <= 3; ds++) {
        for (let du = -3; du <= 3; du++) {
          const out = loneOutpostSitesFor(ref.ctx, {
            level: 4,
            ts: floorMod(ls0 + ds, n4),
            tu: lu0 + du,
          });
          for (const site of out.sites) {
            const dS = deltaPosS(ref.pos, site.pos, circ);
            const dU = site.pos.u - ref.pos.u;
            const dist = Math.hypot(dS, dU);
            if (dist <= 2_200) {
              const dot = (dS * fx + dU * fy) / Math.max(1e-6, dist);
              expect(dot, `${ref.id} should stay clear of lone outposts`).toBeLessThan(cosHalfFov);
            }
          }
        }
      }
    }

    // 2. 60-spot roaming visibility across 20 rings rises into 40..65% within 2 km without clutter.
    const roamCtxs: RingContext[] = [
      ringContext(ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec),
      tunedCtx,
    ];
    for (let i = 0; i < 18; i++) {
      roamCtxs.push(ringContext(ringSpecFromName(`probe-ring-${i}`).spec));
    }

    let clusterHits1200 = 0;
    let combinedHits2000 = 0;
    let totalSitesIn2000 = 0;
    for (let r = 0; r < roamCtxs.length; r++) {
      const ctx = roamCtxs[r] as RingContext;
      const circ = ctx.spec.circumferenceM;
      const hw = ctx.halfWidthM;
      const n5 = tilesAround(5, circ);
      const edge5 = tileEdgeM(5);
      for (let k = 0; k < 3; k++) {
        const sAbs = (((r * 3 + k + 1) * 0.6180339887) % 1) * circ;
        const u = (((r * 7 + k * 13) % 11) / 11 - 0.5) * hw * 1.4;
        const ts0 = Math.floor(sAbs / TILE_BASE_M);
        const pos = { ts0, s: sAbs - ts0 * TILE_BASE_M, u, h: 0 };
        const ts5 = Math.floor(sAbs / edge5);
        const tu5 = Math.floor(u / edge5);

        let hasCluster1200 = false;
        let hasAny2000 = false;
        for (let ds = -1; ds <= 1; ds++) {
          for (let du = -1; du <= 1; du++) {
            const tileKey: TileKey = { level: 5, ts: floorMod(ts5 + ds, n5), tu: tu5 + du };
            for (const c of modelSitesFor(ctx, tileKey).sites) {
              const d = Math.hypot(deltaPosS(pos, c.pos, circ), c.pos.u - pos.u);
              if (d <= 1_200) hasCluster1200 = true;
              if (d <= 2_000) {
                hasAny2000 = true;
                totalSitesIn2000++;
              }
            }
            for (const l of loneOutpostSitesFor(ctx, tileKey).sites) {
              const d = Math.hypot(deltaPosS(pos, l.pos, circ), l.pos.u - pos.u);
              if (d <= 2_000) {
                hasAny2000 = true;
                totalSitesIn2000++;
              }
            }
          }
        }
        if (hasCluster1200) clusterHits1200++;
        if (hasAny2000) combinedHits2000++;
      }
    }

    expect(clusterHits1200).toBeLessThan(10);
    expect(combinedHits2000).toBeGreaterThanOrEqual(24);
    expect(combinedHits2000).toBeLessThanOrEqual(42);
    expect(totalSitesIn2000 / 60).toBeLessThan(3.5);
    expect(LONE_OUTPOST_MAX_ATTEMPTS).toBe(2);
  });
});
