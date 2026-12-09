// Tests for deterministic ring-wide Layer-4 under-floor transit & rim-terminal topology.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import {
  findTransitRoute,
  getTransitLayout,
  heightAt,
  minRimTerminalHeightM,
  stationById,
  stationsNear,
  TRANSIT_FLAG,
} from '../index.ts';
import { FOUNDATION_SHELL_MARGIN_M, foundationHeightAt } from '../volume/foundation.ts';
import { parseStationId, ringPosAbsS, ringPosFromAbs, transitSegmentState } from './lattice.ts';
import { setForceTransitTsFallback } from './wasm/runtime.ts';

function ctxFor(
  seedName: string,
  presetName: keyof typeof presets,
  overrides?: Partial<RingSpec>,
): RingContext {
  const base = ringSpecFromName(seedName, presets[presetName]).spec;
  return ringContext(overrides ? { ...base, ...overrides } : base);
}

function slopeAtSurface(ctx: RingContext, absS: number, u: number): { h: number; slope: number } {
  const eps = 2.0;
  const wrapS = (val: number): { ts0: number; s: number } => {
    const circ = ctx.spec.circumferenceM;
    const w = ((val % circ) + circ) % circ;
    let ts0 = Math.floor(w / TILE_BASE_M);
    let s = w - ts0 * TILE_BASE_M;
    if (s >= TILE_BASE_M) {
      s -= TILE_BASE_M;
      ts0 = (ts0 + 1) % ctx.tilesAround0;
    }
    return { ts0, s };
  };
  const pC = wrapS(absS);
  const pSp = wrapS(absS + eps);
  const pSm = wrapS(absS - eps);
  const h = heightAt(ctx, pC.ts0, pC.s, u);
  const ds = (heightAt(ctx, pSp.ts0, pSp.s, u) - heightAt(ctx, pSm.ts0, pSm.s, u)) / (2 * eps);
  const du =
    (heightAt(ctx, pC.ts0, pC.s, u + eps) - heightAt(ctx, pC.ts0, pC.s, u - eps)) / (2 * eps);
  return { h, slope: Math.sqrt(ds * ds + du * du) };
}

describe('@arcward/worldgen transit topology', () => {
  it('grows the A* binary heap safely on near-power-of-2 wrecked rings without dropping relaxed entries (#1491)', () => {
    // cellsS = 204, rowCount = 5 -> totalNodes = 1020 (only 4 slots below nextPow2 = 1024).
    const ctx = ctxFor('heap-overflow-wrecked', 'tuned', {
      condition: 'wrecked',
      widthM: 1_048_576,
      circumferenceM: 204 * 524_288,
      rimWallHeightM: 150_000,
      gravityG: 1.0,
    });
    const layout = getTransitLayout(ctx);
    expect(layout.cellsS).toBe(204);
    expect(layout.rowCount).toBe(5);

    for (let s = 0; s < 5; s++) {
      const fromId = `st:${s * 17}:-2`;
      const toId = `st:${(s * 17 + 102) % layout.cellsS}:2`;
      const route = findTransitRoute(ctx, fromId, toId);
      expect(route).not.toBeNull();
      if (!route) continue;
      expect(route.fromId).toBe(fromId);
      expect(route.toId).toBe(toId);
      expect(route.stationIds[0]).toBe(fromId);
      expect(route.stationIds[route.stationIds.length - 1]).toBe(toId);
      expect(route.hops.length).toBe(route.stationIds.length - 1);
      for (let i = 0; i < route.hops.length; i++) {
        const hop = route.hops[i];
        expect(hop?.fromId).toBe(route.stationIds[i]);
        expect(hop?.toId).toBe(route.stationIds[i + 1]);
        expect(Number.isFinite(hop?.distanceM)).toBe(true);
        expect((hop?.durationS ?? 0) > 0).toBe(true);
      }
    }
  });

  it('rejects non-canonical/whitespace station IDs and guards non-finite ringPosFromAbs inputs (#1491)', () => {
    const ctx = ctxFor('canon-id', 'tuned');
    expect(stationById(ctx, 'st: : ')).toBeNull();
    expect(stationById(ctx, 'st:0: ')).toBeNull();
    expect(stationById(ctx, 'st: 0:0')).toBeNull();
    expect(stationById(ctx, 'st:00:0')).toBeNull();
    expect(stationById(ctx, 'st:+0:0')).toBeNull();
    expect(stationById(ctx, 'st:0:+0')).toBeNull();
    expect(stationById(ctx, 'st:0:-0')).toBeNull();
    expect(stationById(ctx, 'st:1e1:0')).toBeNull();
    expect(stationById(ctx, 'st:0:0:extra')).toBeNull();
    // Valid canonical IDs still resolve cleanly.
    expect(stationById(ctx, 'st:0:0')?.id).toBe('st:0:0');
    expect(stationById(ctx, 'st:0:-2')?.id).toBe('st:0:-2');

    const safeNan = ringPosFromAbs(ctx, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(Number.isFinite(safeNan.ts0)).toBe(true);
    expect(Number.isFinite(safeNan.s)).toBe(true);
    expect(safeNan.s).toBeGreaterThanOrEqual(0);
    expect(safeNan.s).toBeLessThan(TILE_BASE_M);
    expect(Number.isFinite(safeNan.u)).toBe(true);
    expect(Number.isFinite(safeNan.h)).toBe(true);
  });

  it('exposes TRANSIT_FLAG and scale-invariant deterministic layouts across all 5 presets', () => {
    expect(TRANSIT_FLAG).toBe('transit');

    for (const preset of Object.keys(presets) as (keyof typeof presets)[]) {
      const ctxA = ctxFor(`det-${preset}`, preset);
      const ctxB = ctxFor(`det-${preset}`, preset);
      const layoutA = getTransitLayout(ctxA);
      const layoutB = getTransitLayout(ctxB);

      expect(layoutA).toEqual(layoutB);
      expect(layoutA.cellsS).toBeGreaterThanOrEqual(8);
      expect(layoutA.rowCount).toBeGreaterThanOrEqual(1);

      const id0 = `st:0:${layoutA.cellU[0]}`;
      const id1 = `st:${layoutA.cellsS - 1}:${layoutA.cellU[layoutA.rowCount - 1]}`;
      expect(stationById(ctxA, id0)).toEqual(stationById(ctxB, id0));
      expect(findTransitRoute(ctxA, id1, id0)).toEqual(findTransitRoute(ctxB, id1, id0));
    }
  });

  it('derives rim terminals strictly from circumference, gravityG, and rimWallHeightM (zero ringClass branching)', () => {
    const min1G = minRimTerminalHeightM(1.0);
    expect(min1G).toBeCloseTo(102_000, 3);
    expect(minRimTerminalHeightM(0.5)).toBeCloseTo(204_000, 3);

    const bishop = ctxFor('rim-bishop', 'bishop');
    const small = ctxFor('rim-small', 'small');
    expect(getTransitLayout(bishop).hasRimLines).toBe(false);
    expect(getTransitLayout(small).hasRimLines).toBe(false);

    for (const preset of ['tuned', 'orbital', 'great'] as const) {
      const ctx = ctxFor(`rim-${preset}`, preset);
      const layout = getTransitLayout(ctx);
      expect(layout.hasRimLines).toBe(true);
      expect(layout.cellU[0]).toBe(-2);
      expect(layout.cellU[layout.rowCount - 1]).toBe(2);

      const southRim = stationById(ctx, 'st:0:-2');
      const northRim = stationById(ctx, 'st:0:2');
      expect(southRim?.kind).toBe('rim-terminal');
      expect(northRim?.kind).toBe('rim-terminal');
      expect(southRim?.vaultPos.h).toBeGreaterThanOrEqual(minRimTerminalHeightM(ctx.spec.gravityG));
      expect(northRim?.vaultPos.h).toBeGreaterThanOrEqual(minRimTerminalHeightM(ctx.spec.gravityG));
      expect(southRim?.accessibleFromSurface).toBe(true);
    }

    // Low gravity raises minRimTerminalHeightM above wall height, suppressing rim terminals
    // without touching ringClass.
    const lowGravTuned = ctxFor('rim-lowg', 'tuned', {
      gravityG: 0.5,
      rimWallHeightM: 150_000,
    });
    expect(getTransitLayout(lowGravTuned).hasRimLines).toBe(false);
  });

  it('enforces dry/slope standability for surface-hub and foundation margin for undercroft stations', () => {
    const ctx = ctxFor('phys-tuned', 'tuned', { condition: 'weathered' });
    const layout = getTransitLayout(ctx);
    let sawSurface = false;
    let sawBuried = false;
    let sawRim = false;

    for (let col = 0; col < layout.cellsS; col += Math.max(1, Math.floor(layout.cellsS / 12))) {
      for (let r = 0; r < layout.rowCount; r++) {
        const st = stationById(ctx, `st:${col}:${layout.cellU[r]}`);
        expect(st).not.toBeNull();
        if (!st) continue;

        const expectedVaultH =
          foundationHeightAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u) +
          FOUNDATION_SHELL_MARGIN_M;

        if (st.kind === 'surface-hub') {
          sawSurface = true;
          expect(st.accessibleFromSurface).toBe(true);
          expect(st.surfacePos.h).toBeGreaterThan(ctx.waterLevelM + 0.5);
          const absS = st.surfacePos.ts0 * TILE_BASE_M + st.surfacePos.s;
          const probe = slopeAtSurface(ctx, absS, st.surfacePos.u);
          expect(probe.h).toBeCloseTo(st.surfacePos.h, 3);
          expect(probe.slope).toBeLessThanOrEqual(0.4501);
          expect(st.vaultPos.h).toBeCloseTo(expectedVaultH, 6);
        } else if (st.kind === 'buried-undercroft') {
          sawBuried = true;
          expect(st.accessibleFromSurface).toBe(false);
          const groundH = heightAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
          expect(st.surfacePos.h).toBeCloseTo(groundH, 6);
          expect(st.vaultPos.h).toBeCloseTo(expectedVaultH, 6);
        } else {
          sawRim = true;
          expect(st.kind).toBe('rim-terminal');
          expect(st.accessibleFromSurface).toBe(true);
          expect(st.vaultPos.h).toBeGreaterThanOrEqual(minRimTerminalHeightM(ctx.spec.gravityG));
        }
      }
    }

    expect(sawSurface).toBe(true);
    expect(sawBuried).toBe(true);
    expect(sawRim).toBe(true);
  });

  it('guards stationById and matches stationsNear against full brute-force scan across the seam', () => {
    const ctx = ctxFor('near-small', 'small');
    const layout = getTransitLayout(ctx);

    expect(stationById(ctx, '')).toBeNull();
    expect(stationById(ctx, 'st:-1:0')).toBeNull();
    expect(stationById(ctx, `st:${layout.cellsS}:0`)).toBeNull();
    expect(stationById(ctx, 'st:0:99')).toBeNull();

    expect(stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, -1)).toEqual([]);
    expect(stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, Number.NaN)).toEqual([]);
    expect(stationsNear(ctx, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 100_000)).toEqual([]);

    // Probe centred right at the ts0 = 0 seam with a huge radius bridging col = cellsS - 1 and col = 0.
    const radiusM = layout.cellSpanS * 1.4;
    const seamCentre: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const near = stationsNear(ctx, seamCentre, radiusM);

    const bruteIds: string[] = [];
    const circ = ctx.spec.circumferenceM;
    for (let c = 0; c < layout.cellsS; c++) {
      for (let r = 0; r < layout.rowCount; r++) {
        const st = stationById(ctx, `st:${c}:${layout.cellU[r]}`);
        if (!st) continue;
        const rawDs = st.surfacePos.ts0 * TILE_BASE_M + st.surfacePos.s;
        const wrappedDs = rawDs > circ * 0.5 ? rawDs - circ : rawDs;
        const du = st.surfacePos.u - seamCentre.u;
        if (Math.hypot(wrappedDs, du) <= radiusM) {
          bruteIds.push(st.id);
        }
      }
    }

    expect(near.length).toBe(bruteIds.length);
    expect(new Set(near.map((s) => s.id))).toEqual(new Set(bruteIds));
    expect(near.some((s) => s.id.startsWith(`st:${layout.cellsS - 1}:`))).toBe(true);
    expect(near.some((s) => s.id.startsWith('st:0:'))).toBe(true);
  });

  it('routes cleanly across the s=0 seam with 8-22 s compressed ride duration', () => {
    for (const preset of ['bishop', 'small', 'tuned', 'orbital', 'great'] as const) {
      const ctx = ctxFor(`route-${preset}`, preset, { condition: 'pristine' });
      const layout = getTransitLayout(ctx);
      const rowCu = layout.cellU[Math.floor(layout.rowCount / 2)] as number;

      const same = findTransitRoute(ctx, `st:0:${rowCu}`, `st:0:${rowCu}`);
      expect(same).not.toBeNull();
      expect(same?.hops).toEqual([]);
      expect(same?.distanceM).toBe(0);
      expect(same?.compressedRideS).toBe(0);
      expect(same?.brokenHops).toBe(0);

      // Crossing the s=0 seam backwards from col = 1 to col = cellsS - 1 must take 2 hops, not wrap the long way.
      const fromId = `st:1:${rowCu}`;
      const toId = `st:${layout.cellsS - 1}:${rowCu}`;
      const seamRoute = findTransitRoute(ctx, fromId, toId);
      expect(seamRoute).not.toBeNull();
      if (!seamRoute) continue;

      expect(seamRoute.fromId).toBe(fromId);
      expect(seamRoute.toId).toBe(toId);
      expect(seamRoute.hops.length).toBeLessThanOrEqual(4);
      expect(seamRoute.stationIds).toContain(`st:0:${rowCu}`);
      expect(seamRoute.brokenHops).toBe(0);
      expect(seamRoute.compressedRideS).toBeGreaterThanOrEqual(8);
      expect(seamRoute.compressedRideS).toBeLessThanOrEqual(22);

      let sumHopDuration = 0;
      for (let i = 0; i < seamRoute.hops.length; i++) {
        const h = seamRoute.hops[i];
        expect(h).toBeDefined();
        if (!h) continue;
        expect(h.fromId).toBe(seamRoute.stationIds[i]);
        expect(h.toId).toBe(seamRoute.stationIds[i + 1]);
        sumHopDuration += h.durationS;
      }
      expect(sumHopDuration).toBeCloseTo(seamRoute.compressedRideS, 6);
    }

    // Cross-row routing between south rim terminal and opposite trunk row works via cross feeders.
    const tuned = ctxFor('route-cross', 'tuned', { condition: 'pristine' });
    const crossRoute = findTransitRoute(tuned, 'st:1:-2', 'st:5:1');
    expect(crossRoute).not.toBeNull();
    expect(crossRoute?.hops.length).toBeGreaterThan(2);
    expect(crossRoute?.compressedRideS).toBeGreaterThanOrEqual(8);
    expect(crossRoute?.compressedRideS).toBeLessThanOrEqual(22);
  });

  it('respects condition breakage rates and allowBroken=false bypass/unreachable rules', () => {
    const failing = ctxFor('cond-fail', 'tuned', { condition: 'failing' });
    const wrecked = ctxFor('cond-wreck', 'bishop', { condition: 'wrecked' });
    const fLayout = getTransitLayout(failing);
    const wLayout = getTransitLayout(wrecked);

    // Confirm wrecked has broken trunk edges and allowBroken=false never traverses broken segments.
    let brokenPair: [string, string] | null = null;
    const rowIdx = Math.floor(wLayout.rowCount / 2);
    const cu = wLayout.cellU[rowIdx] as number;
    for (let c = 0; c < wLayout.cellsS; c++) {
      const nextC = (c + 1) % wLayout.cellsS;
      if (transitSegmentState(wLayout, c, rowIdx, nextC, rowIdx) === 'broken') {
        brokenPair = [`st:${c}:${cu}`, `st:${nextC}:${cu}`];
        break;
      }
    }
    expect(brokenPair).not.toBeNull();
    if (brokenPair) {
      const allowed = findTransitRoute(wrecked, brokenPair[0], brokenPair[1]);
      expect(allowed).not.toBeNull();

      const safe = findTransitRoute(wrecked, brokenPair[0], brokenPair[1], { allowBroken: false });
      if (safe) {
        expect(safe.brokenHops).toBe(0);
        expect(safe.hops.every((h) => h.state !== 'broken')).toBe(true);
      } else {
        expect(safe).toBeNull();
      }
    }

    // Verify failing cross-ring route either routes intact/degraded or returns null when allowBroken=false.
    const fSafe = findTransitRoute(
      failing,
      `st:0:${fLayout.cellU[0]}`,
      `st:${Math.floor(fLayout.cellsS / 2)}:${fLayout.cellU[fLayout.rowCount - 1]}`,
      { allowBroken: false },
    );
    if (fSafe) {
      expect(fSafe.brokenHops).toBe(0);
      expect(fSafe.hops.every((h) => h.state !== 'broken')).toBe(true);
    }
  });

  it('meets stationsNear (<0.5 ms) and findTransitRoute (<1.0 ms) CPU budgets via measureBudget', async () => {
    const tuned = ctxFor('budget-tuned', 'tuned');
    const orbital = ctxFor('budget-orbital', 'orbital');
    const great = ctxFor('budget-great', 'great');

    const tLayout = getTransitLayout(tuned);
    const oLayout = getTransitLayout(orbital);
    const gLayout = getTransitLayout(great);

    const probePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    // Warm up caches + JIT before timing.
    stationsNear(tuned, probePos, 50_000);
    stationsNear(orbital, probePos, 50_000);
    findTransitRoute(tuned, 'st:0:0', `st:${Math.floor(tLayout.cellsS / 2)}:1`);
    findTransitRoute(orbital, 'st:0:-2', `st:${Math.floor(oLayout.cellsS / 2)}:2`);
    findTransitRoute(great, 'st:0:-2', `st:${Math.floor(gLayout.cellsS / 2)}:2`);

    // Real budget: < 0.5 ms per stationsNear query (CI cap 10x = 5.0 ms).
    const nearBatches = 20;
    const nearM = await measureBudget(
      () => {
        for (let i = 0; i < nearBatches; i++) {
          stationsNear(orbital, probePos, 150_000);
        }
      },
      { rounds: 5, warmups: 1 },
    );
    const nearNormMs = nearM.normalisedMs / nearBatches;
    console.log(
      `transit stationsNear orbital: ${(nearM.ms / nearBatches).toFixed(4)} ms (${nearNormMs.toFixed(4)} ms norm, factor ${nearM.runnerFactor.toFixed(2)}, budget 0.5 ms)`,
    );
    expect(nearNormMs).toBeLessThan(10 * 0.5);

    // Cold local sim proximity query (512 m) on a Great Ring skips distant lattice cells (#1578).
    const greatTemplate = ringContext(
      ringSpecFromName('amber-hollow', { ringClass: 'great' }).spec,
    );
    const coldGreatM = await measureBudget(
      () => {
        const uncachedCtx = { ...greatTemplate };
        stationsNear(uncachedCtx, probePos, 512);
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `transit stationsNear(512m) cold great: ${coldGreatM.ms.toFixed(4)} ms (${coldGreatM.normalisedMs.toFixed(4)} ms norm, factor ${coldGreatM.runnerFactor.toFixed(2)}, real budget 0.5 ms)`,
    );
    expect(coldGreatM.normalisedMs).toBeLessThan(10 * 0.5);

    // Real budget: < 1.0 ms per worst-case half-ring findTransitRoute query (CI cap 10x = 10.0 ms).
    for (const [label, ctx, layout] of [
      ['tuned', tuned, tLayout],
      ['orbital', orbital, oLayout],
      ['great', great, gLayout],
    ] as const) {
      const fromId = `st:1:${layout.cellU[0]}`;
      const toId = `st:${Math.floor(layout.cellsS / 2)}:${layout.cellU[layout.rowCount - 1]}`;
      const routeBatches = 10;
      const routeM = await measureBudget(
        () => {
          for (let i = 0; i < routeBatches; i++) {
            findTransitRoute(ctx, fromId, toId);
          }
        },
        { rounds: 5, warmups: 1 },
      );
      const routeNormMs = routeM.normalisedMs / routeBatches;
      console.log(
        `transit findTransitRoute ${label}: ${(routeM.ms / routeBatches).toFixed(4)} ms (${routeNormMs.toFixed(4)} ms norm, factor ${routeM.runnerFactor.toFixed(2)}, budget 1.0 ms)`,
      );
      expect(routeNormMs).toBeLessThan(10 * 1.0);
    }
  });

  it('guards ts0/radius overflow, null/prototype inputs, and degenerate rings (#1843)', () => {
    const ctx = ctxFor('guard-small', 'small');
    const layout = getTransitLayout(ctx);
    const circ = ctx.spec.circumferenceM;

    // ringPosAbsS: null pos, non-finite coords, degenerate circumference, and ts0 = 1e308 overflow.
    expect(ringPosAbsS(null as unknown as RingPos, circ)).toBe(0);
    expect(ringPosAbsS({ ts0: Number.NaN, s: 0, u: 0, h: 0 }, circ)).toBe(0);
    expect(ringPosAbsS({ ts0: 1, s: 2, u: 0, h: 0 }, 0)).toBe(0);
    expect(ringPosAbsS({ ts0: 1, s: 2, u: 0, h: 0 }, Number.NaN)).toBe(0);
    const extremeAbs = ringPosAbsS({ ts0: 1e308, s: 12, u: 0, h: 0 }, circ);
    expect(Number.isFinite(extremeAbs)).toBe(true);
    expect(extremeAbs).toBeGreaterThanOrEqual(0);
    expect(extremeAbs).toBeLessThan(circ);

    // parseStationId / stationById / findTransitRoute reject null/non-string IDs cleanly.
    expect(parseStationId(layout, null as unknown as string)).toBeNull();
    expect(parseStationId(layout, 42 as unknown as string)).toBeNull();
    expect(stationById(ctx, null as unknown as string)).toBeNull();
    expect(findTransitRoute(ctx, null as unknown as string, 'st:0:0')).toBeNull();

    // stationsNear: null centre, extreme ts0 = 1e308 (wraps cleanly without deltaPosS NaN), and huge radiusM/u.
    expect(stationsNear(ctx, null as unknown as RingPos, 50_000)).toEqual([]);
    const nearExtremeTs0 = stationsNear(ctx, { ts0: 1e308, s: 0, u: 0, h: 0 }, circ);
    expect(nearExtremeTs0.length).toBe(layout.cellsS * layout.rowCount);
    const nearExtremeU = stationsNear(ctx, { ts0: 0, s: 0, u: 1e308, h: 0 }, 1e308);
    expect(nearExtremeU.length).toBeGreaterThan(0);

    // Unknown or prototype spec.condition ('toString') falls back safely instead of throwing or polluting rates.
    const protoCtx = {
      ...ctx,
      spec: { ...ctx.spec, condition: 'toString' as RingSpec['condition'] },
    };
    const protoLayout = getTransitLayout(protoCtx);
    expect(Number.isFinite(protoLayout.brokenRate)).toBe(true);
    expect(Number.isFinite(protoLayout.degradedRate)).toBe(true);
    expect(Number.isFinite(protoLayout.buriedRate)).toBe(true);

    // Degenerate circumferenceM <= 0 returns empty/null without NaN.
    const degenCtx = {
      ...ctx,
      tilesAround0: 0,
      spec: { ...ctx.spec, circumferenceM: 0, widthM: 0 },
    };
    const degenPos = ringPosFromAbs(degenCtx, 100, 10, 5);
    expect(Number.isFinite(degenPos.ts0)).toBe(true);
    expect(Number.isFinite(degenPos.s)).toBe(true);
    expect(stationsNear(degenCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 1000)).toEqual([]);
    expect(findTransitRoute(degenCtx, 'st:0:0', 'st:1:0')).toBeNull();
  });

  it('guards nullish ctx, NaN builderPeriodS, non-bigint seed, and extreme-circumference A* overflow', () => {
    const ctx = ctxFor('guard-nullish-transit', 'tuned');
    const nullCtx = null as unknown as typeof ctx;

    expect(() => getTransitLayout(nullCtx)).toThrow(RangeError);
    expect(ringPosFromAbs(nullCtx, 10, 20, 30)).toEqual({ ts0: 0, s: 0, u: 20, h: 30 });
    expect(stationById(nullCtx, 'st:0:0')).toBeNull();
    expect(stationsNear(nullCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 10_000)).toEqual([]);
    expect(findTransitRoute(nullCtx, 'st:0:0', 'st:1:0')).toBeNull();

    // NaN builderPeriodS and non-bigint seed produce valid finite lattice layouts.
    const nanPeriodCtx = {
      ...ctx,
      builderPeriodS: Number.NaN,
      spec: {
        ...ctx.spec,
        seed: 123 as unknown as bigint,
        gen: null as unknown as string,
      },
    };
    const nanLayout = getTransitLayout(nanPeriodCtx);
    expect(Number.isInteger(nanLayout.cellsS) && nanLayout.cellsS >= 8).toBe(true);
    expect(Number.isFinite(nanLayout.cellSpanS) && nanLayout.cellSpanS > 0).toBe(true);

    // Extreme-circumference (1e155 / 1e299) falls back cleanly to TS safeHypot without WASM Infinity overflow.
    for (const extremeScale of [1e155, 1e299] as const) {
      const extremeCtx = {
        ...ctx,
        halfWidthM: extremeScale * 0.01,
        spec: {
          ...ctx.spec,
          circumferenceM: extremeScale,
          radiusM: extremeScale / (2 * Math.PI),
          widthM: extremeScale * 0.02,
        },
      };
      const layout = getTransitLayout(extremeCtx);
      const fromId = `st:0:${layout.cellU[0]}`;
      const toId = `st:${Math.min(3, layout.cellsS - 1)}:${layout.cellU[layout.rowCount - 1]}`;

      try {
        setForceTransitTsFallback(false);
        const wasmRoute = findTransitRoute(extremeCtx, fromId, toId);
        setForceTransitTsFallback(true);
        const tsRoute = findTransitRoute(extremeCtx, fromId, toId);

        expect(wasmRoute).not.toBeNull();
        expect(tsRoute).not.toBeNull();
        if (wasmRoute && tsRoute) {
          expect(Number.isFinite(wasmRoute.distanceM)).toBe(true);
          expect(wasmRoute.distanceM).toBe(tsRoute.distanceM);
          expect(wasmRoute.hops.length).toBe(tsRoute.hops.length);
          expect(wasmRoute.stationIds).toEqual(tsRoute.stationIds);
        }
      } finally {
        setForceTransitTsFallback(false);
      }
    }
  });
});
