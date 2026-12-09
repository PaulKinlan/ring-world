import type { OverviewData } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { generateOverview, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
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
});
