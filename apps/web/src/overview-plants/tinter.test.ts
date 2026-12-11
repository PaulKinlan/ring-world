import type { OverviewData, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { generateOverview, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import worldgenLinkSource from '../integration/worldgen-link.ts?raw';
import renderBootSource from '../workers/render-boot.ts?raw';
import {
  attachOverviewPlantsRenderBridge,
  createOverviewPlantsTinter,
  isOverviewPlantsControlMessage,
  OVERVIEW_PLANTS_CACHE_MAX_RINGS,
} from './tinter.ts';

function cloneOverview(src: OverviewData): OverviewData {
  return {
    ringKey: src.ringKey,
    width: src.width,
    height: src.height,
    rows: [src.rows[0], src.rows[1]],
    albedo: src.albedo.slice(),
    heights: src.heights.slice(),
  };
}

describe('overview-plants render-worker tinter & bridge', () => {
  it('validates control messages strictly and forwards toggles via attachOverviewPlantsRenderBridge', () => {
    expect(isOverviewPlantsControlMessage({ __arcwardOverviewPlants: true, enabled: true })).toBe(
      true,
    );
    expect(isOverviewPlantsControlMessage({ __arcwardOverviewPlants: true, enabled: false })).toBe(
      true,
    );
    expect(isOverviewPlantsControlMessage({ __arcwardOverviewPlants: true })).toBe(false);
    expect(isOverviewPlantsControlMessage({ __arcwardOverviewPlants: false, enabled: true })).toBe(
      false,
    );
    expect(isOverviewPlantsControlMessage(null)).toBe(false);
    expect(isOverviewPlantsControlMessage('overview-plants')).toBe(false);

    const listeners = new Set<(ev: MessageEvent) => void>();
    const scope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.delete(fn);
      },
    };
    const setOverviewPlantsEnabled = vi.fn();
    const detach = attachOverviewPlantsRenderBridge(scope, { setOverviewPlantsEnabled });

    for (const fn of listeners) {
      fn({ data: { type: 'other' } } as MessageEvent);
      fn({ data: { __arcwardOverviewPlants: true, enabled: true } } as MessageEvent);
      fn({ data: { __arcwardOverviewPlants: true, enabled: false } } as MessageEvent);
    }
    expect(setOverviewPlantsEnabled).toHaveBeenCalledTimes(2);
    expect(setOverviewPlantsEnabled).toHaveBeenNthCalledWith(1, true);
    expect(setOverviewPlantsEnabled).toHaveBeenNthCalledWith(2, false);

    detach();
    expect(listeners.size).toBe(0);
  });

  it('tints land non-destructively, preserves water alpha=255, and refreshes dirtyRows idempotently', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);
    const base = generateOverview(ctx, 128, 16, [0, 16]);
    const baseSnapshot = base.albedo.slice();

    const tinter = createOverviewPlantsTinter();
    const first = tinter.tintBand(spec, base);
    expect(first.changed).toBe(true);
    expect(first.band).not.toBe(base);
    expect(first.band.albedo).not.toBe(base.albedo);
    // Pristine base band is never mutated.
    expect(base.albedo).toEqual(baseSnapshot);

    // Every water texel (A === 255) retains exact RGBA bytes; land texels change deterministically.
    let waterTexels = 0;
    let changedLandTexels = 0;
    for (let i = 0; i < base.width * base.height; i++) {
      const o = i * 4;
      expect(first.band.albedo[o + 3]).toBe(base.albedo[o + 3]);
      if (base.albedo[o + 3] === 255) {
        waterTexels++;
        expect(first.band.albedo[o]).toBe(base.albedo[o]);
        expect(first.band.albedo[o + 1]).toBe(base.albedo[o + 1]);
        expect(first.band.albedo[o + 2]).toBe(base.albedo[o + 2]);
      } else if (
        first.band.albedo[o] !== base.albedo[o] ||
        first.band.albedo[o + 1] !== base.albedo[o + 1] ||
        first.band.albedo[o + 2] !== base.albedo[o + 2]
      ) {
        changedLandTexels++;
      }
    }
    expect(waterTexels).toBeGreaterThan(0);
    expect(changedLandTexels).toBeGreaterThan(0);

    // Second pass onto the same target is strictly idempotent (changed === false, zero drift).
    const second = tinter.tintBand(spec, base, first.band);
    expect(second.band).toBe(first.band);
    expect(second.changed).toBe(false);

    // Simulating an inland-water stamp on row 4 updates only dirty row 4 and restores exact water RGB.
    const stampedBase = cloneOverview(base);
    let landCol = -1;
    for (let x = 0; x < stampedBase.width; x++) {
      const o = (4 * stampedBase.width + x) * 4;
      if (
        stampedBase.albedo[o + 3] === 0 &&
        (stampedBase.heights[4 * stampedBase.width + x] as number) > 0
      ) {
        landCol = x;
        stampedBase.albedo[o] = 17;
        stampedBase.albedo[o + 1] = 44;
        stampedBase.albedo[o + 2] = 79;
        stampedBase.albedo[o + 3] = 255;
        break;
      }
    }
    expect(landCol).toBeGreaterThanOrEqual(0);
    const updated = tinter.tintBand(spec, stampedBase, first.band, [4, 5]);
    expect(updated.changed).toBe(true);
    const waterOff = (4 * stampedBase.width + landCol) * 4;
    expect(updated.band.albedo[waterOff]).toBe(17);
    expect(updated.band.albedo[waterOff + 1]).toBe(44);
    expect(updated.band.albedo[waterOff + 2]).toBe(79);
    expect(updated.band.albedo[waterOff + 3]).toBe(255);
  });

  it('produces distinct canopy palettes across yellow vs red stars and ignores mismatched ringKey safely', () => {
    const baseSpec = ringSpecFromName('sol-arch', {
      ...presets.small,
      oceanFraction: 0.2,
    }).spec;
    const yellowSpec = {
      ...baseSpec,
      star: {
        ...baseSpec.star,
        starClass: 'yellow-dwarf-custom',
        luminositySun: 1.0,
        colorRGB: [1.0, 0.96, 0.88] as const,
      },
    };
    const redSpec = {
      ...baseSpec,
      star: {
        ...baseSpec.star,
        starClass: 'crimson-dwarf-custom',
        luminositySun: 0.08,
        colorRGB: [1.0, 0.35, 0.12] as const,
      },
    };
    const yBase = generateOverview(ringContext(yellowSpec), 64, 16, [0, 16]);
    const rBase = generateOverview(ringContext(redSpec), 64, 16, [0, 16]);

    const tinter = createOverviewPlantsTinter({ maxRings: OVERVIEW_PLANTS_CACHE_MAX_RINGS });
    const yRes = tinter.tintBand(yellowSpec, yBase);
    const rRes = tinter.tintBand(redSpec, rBase);
    expect(yRes.changed).toBe(true);
    expect(rRes.changed).toBe(true);
    expect(yRes.band.albedo).not.toEqual(rRes.band.albedo);

    // Mismatched ringKey fails closed and returns base untouched without throwing.
    const mismatch = tinter.tintBand(yellowSpec, rBase);
    expect(mismatch.band).toBe(rBase);
    expect(mismatch.changed).toBe(false);
  });

  it('builds ring biosphere/ecology and tints a full 1024x16 band well within worker budget', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const base = generateOverview(ringContext(spec), 1024, 16, [0, 16]);
    const tinter = createOverviewPlantsTinter();
    // Warm up caches on the first call, then measure steady-state band tinting + cold prep separately.
    const coldM = await measureBudget(
      () => {
        tinter.clear();
        tinter.tintBand(spec, base);
      },
      { rounds: 3, warmups: 1 },
    );
    const warmM = await measureBudget(
      () => {
        tinter.tintBand(spec, base);
      },
      { rounds: 5, warmups: 1 },
    );
    console.log(
      `[overview-plants] 1024x16 great-ring: coldPrep+tint=${coldM.ms.toFixed(2)} ms (${coldM.normalisedMs.toFixed(2)} ms norm, runner ${coldM.runnerFactor.toFixed(2)}), warmTint=${warmM.ms.toFixed(2)} ms (${warmM.normalisedMs.toFixed(2)} ms norm)`,
    );
    // Real budgets: cold prep + tint < 40 ms, warm band tint < 5 ms; 10x CI guard (AGENTS.md rule 9).
    expect(coldM.normalisedMs).toBeLessThan(400);
    expect(warmM.normalisedMs).toBeLessThan(50);
  });

  it('sanitizes NaN/negative/null options, fails closed on degenerate inputs & isolates bridge errors (#2073)', () => {
    const specA = ringSpecFromName('guard-alpha', presets.small).spec;
    const specB = ringSpecFromName('guard-beta', presets.small).spec;
    const specC = ringSpecFromName('guard-gamma', presets.small).spec;
    const bandA = generateOverview(ringContext(specA), 32, 8, [0, 8]);
    const bandB = generateOverview(ringContext(specB), 32, 8, [0, 8]);
    const bandC = generateOverview(ringContext(specC), 32, 8, [0, 8]);

    // 1. Null/NaN/negative options never throw or leak unbounded cache entries.
    const tNull = createOverviewPlantsTinter(
      null as unknown as Parameters<typeof createOverviewPlantsTinter>[0],
    );
    expect(tNull.tintBand(specA, bandA).changed).toBe(true);

    const prepSpy = vi.spyOn(obs, 'event');
    try {
      const tNan = createOverviewPlantsTinter({
        maxCells: Number.NaN,
        warmupSteps: -5,
        maxRings: Number.NaN,
      });
      tNan.tintBand(specA, bandA);
      tNan.tintBand(specB, bandB);
      tNan.tintBand(specC, bandC);
      const countAfterThree = prepSpy.mock.calls.filter(
        (c) => c[0] === 'worldgen.overview-plants.prep',
      ).length;
      expect(countAfterThree).toBe(3);
      // With sanitized default maxRings = 2, specA was evicted so tinting specA rebuilds once.
      tNan.tintBand(specA, bandA);
      const countAfterEvict = prepSpy.mock.calls.filter(
        (c) => c[0] === 'worldgen.overview-plants.prep',
      ).length;
      expect(countAfterEvict).toBe(4);

      // maxRings = 0 disables caching cleanly without leaking.
      const tZero = createOverviewPlantsTinter({ maxRings: 0 });
      tZero.tintBand(specA, bandA);
      tZero.tintBand(specA, bandA);
      const countAfterZero = prepSpy.mock.calls.filter(
        (c) => c[0] === 'worldgen.overview-plants.prep',
      ).length;
      expect(countAfterZero).toBe(6);
    } finally {
      prepSpy.mockRestore();
    }

    // 2. Throwing obs.event telemetry does not break tintBand().
    const throwSpy = vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs failure');
    });
    try {
      const tObs = createOverviewPlantsTinter();
      expect(tObs.tintBand(specA, bandA).changed).toBe(true);
    } finally {
      throwSpy.mockRestore();
    }

    // 3. Degenerate / nullish spec, base, target, and malformed dirtyRows fail closed safely.
    const t = createOverviewPlantsTinter();
    expect(t.tintBand(null as unknown as RingSpec, bandA)).toEqual({ band: bandA, changed: false });
    expect(t.tintBand(specA, null as unknown as OverviewData)).toEqual({
      band: null,
      changed: false,
    });
    const badSpec = { ...specA, circumferenceM: 0 };
    expect(t.tintBand(badSpec, bandA)).toEqual({ band: bandA, changed: false });

    // Malformed dirtyRows ([NaN, 4]) falls back to full-band tint instead of throwing.
    const first = t.tintBand(specA, bandA);
    const nanDirty = t.tintBand(specA, bandA, first.band, [Number.NaN, 4]);
    expect(nanDirty.band).toBe(first.band);
    expect(nanDirty.changed).toBe(false);

    // Mismatched target.heights length refuses target reuse cleanly.
    const badTarget: OverviewData = {
      ...cloneOverview(bandA),
      heights: new Float32Array(1),
    };
    const safeNew = t.tintBand(specA, bandA, badTarget);
    expect(safeNew.band).not.toBe(badTarget);
    expect(safeNew.changed).toBe(true);

    // 4. Bridge guards nullish scope/target/ev, isolates target throws, and makes detach idempotent.
    expect(() =>
      attachOverviewPlantsRenderBridge(
        null as unknown as Parameters<typeof attachOverviewPlantsRenderBridge>[0],
        null as unknown as Parameters<typeof attachOverviewPlantsRenderBridge>[1],
      )(),
    ).not.toThrow();

    let listener: ((ev: MessageEvent) => void) | undefined;
    let removeCount = 0;
    const throwingScope = {
      addEventListener(_type: 'message', fn: (ev: MessageEvent) => void) {
        listener = fn;
      },
      removeEventListener() {
        removeCount++;
        throw new Error('remove failed');
      },
    };
    const detach = attachOverviewPlantsRenderBridge(throwingScope, {
      setOverviewPlantsEnabled() {
        throw new Error('toggle failed');
      },
    });
    expect(() => listener?.(null as unknown as MessageEvent)).not.toThrow();
    expect(() =>
      listener?.({ data: { __arcwardOverviewPlants: true, enabled: true } } as MessageEvent),
    ).not.toThrow();
    expect(() => detach()).not.toThrow();
    expect(() => detach()).not.toThrow();
    expect(removeCount).toBe(1);

    // 5. Rejects prototype-inherited and array control messages, array opts/band, and throwing addEventListener.
    const inheritedMsg = Object.create({ __arcwardOverviewPlants: true, enabled: true });
    expect(isOverviewPlantsControlMessage(inheritedMsg)).toBe(false);
    const arrMsg = Object.assign([], { __arcwardOverviewPlants: true, enabled: true });
    expect(isOverviewPlantsControlMessage(arrMsg)).toBe(false);

    const tArrOpts = createOverviewPlantsTinter(
      [] as unknown as Parameters<typeof createOverviewPlantsTinter>[0],
    );
    expect(tArrOpts.tintBand(specA, [] as unknown as OverviewData)).toEqual({
      band: [] as unknown as OverviewData,
      changed: false,
    });

    expect(() =>
      attachOverviewPlantsRenderBridge(
        {
          addEventListener() {
            throw new Error('add failed');
          },
          removeEventListener() {
            throw new Error('remove failed');
          },
        },
        { setOverviewPlantsEnabled: vi.fn() },
      )(),
    ).not.toThrow();
  });

  it('keeps overview-plants/tinter.ts off the static Render Worker boot graph (#4765)', () => {
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const tinterImportLines = stripComments(worldgenLinkSource)
      .split('\n')
      .filter((line) => line.includes('overview-plants/tinter.ts'));

    expect(stripComments(renderBootSource)).not.toContain('overview-plants/tinter.ts');
    expect(tinterImportLines).toEqual([
      "import type { OverviewPlantsTinter } from '../overview-plants/tinter.ts';",
      "    overviewPlantsTinterPromise = import('../overview-plants/tinter.ts')",
    ]);
  });
});
