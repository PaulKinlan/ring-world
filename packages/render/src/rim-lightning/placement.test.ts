import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  createRimLightningScratch,
  LIGHTNING_SEGMENTS_PER_CELL,
  lightningPaletteToId,
  MAX_LIGHTNING_CELLS,
  packLightningCellsInto,
  RIM_LIGHTNING_FLAG,
  RIM_LIGHTNING_PASS_ORDER,
  RIM_LIGHTNING_STORAGE_FLOATS,
  RIM_LIGHTNING_UNIFORM_FLOATS,
  RIM_LIGHTNING_WCAG_MAX_HZ,
} from './placement.ts';

describe('rim-lightning placement & GPU packing (Node unit)', () => {
  it('wraps across s = 0 seam, enforces WCAG <= 0.22 Hz & reducedMotion, and handles skip conditions cleanly', () => {
    const ring = debugRing();
    const circM = ring.circumferenceM;
    const uniforms = new Float32Array(RIM_LIGHTNING_UNIFORM_FLOATS);
    const storage = new Float32Array(RIM_LIGHTNING_STORAGE_FLOATS);
    const scratch = createRimLightningScratch();

    expect(RIM_LIGHTNING_FLAG).toBe('rim-lightning');
    expect(RIM_LIGHTNING_PASS_ORDER).toBe(PASS_ORDER.clouds + 33);
    expect(RIM_LIGHTNING_WCAG_MAX_HZ).toBe(0.22);
    expect(lightningPaletteToId('ice-violet')).toBe(0);
    expect(lightningPaletteToId('cobalt-cyan')).toBe(1);
    expect(lightningPaletteToId('amber-anvil')).toBe(2);
    expect(lightningPaletteToId('unknown')).toBe(0);

    const sampleCells = [
      {
        pos: { ts0: 0, s: 40, u: 1200, h: 0 },
        spanS: 4200,
        sheetHeightM: 1800,
        baseAltitudeM: 1600,
        intensity: 0.9,
        palette: 'cobalt-cyan' as const,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        spanS: 1000,
        sheetHeightM: 1000,
        baseAltitudeM: 1200,
        intensity: 0.8,
        palette: 'ice-violet' as const,
      },
    ];

    expect(
      packLightningCellsInto(
        uniforms,
        storage,
        sampleCells,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ts0: 0, s: 0, u: 0, h: 50 },
        { skyLight: 0.25, stormIntensity: 0.8, eclipseBoost: 0 },
        10,
        false,
        scratch.result,
      ),
    ).toEqual({ instances: 0, reason: 'vacuum' });

    expect(
      packLightningCellsInto(
        uniforms,
        storage,
        sampleCells,
        { ...ring, ends: 'caps', bands: 3 },
        { ts0: 0, s: 0, u: 0, h: 50 },
        { skyLight: 0.2, stormIntensity: 0.9, eclipseBoost: 0.4 },
        10,
        false,
        scratch.result,
      ),
    ).toEqual({ instances: 0, reason: 'cylinder-shielded' });

    expect(
      packLightningCellsInto(
        uniforms,
        storage,
        sampleCells,
        { ...ring, condition: 'wrecked' },
        { ts0: 0, s: 0, u: 0, h: 50 },
        { skyLight: 0.2, stormIntensity: 0.9, eclipseBoost: 0.4 },
        10,
        false,
        scratch.result,
      ),
    ).toEqual({ instances: 0, reason: 'wrecked' });

    expect(
      packLightningCellsInto(
        uniforms,
        storage,
        sampleCells,
        ring,
        { ts0: 0, s: 0, u: 0, h: 50 },
        { skyLight: 0.98, stormIntensity: 0.15, eclipseBoost: 0 },
        10,
        false,
        scratch.result,
      ),
    ).toEqual({ instances: 0, reason: 'clear-day' });

    expect(
      packLightningCellsInto(
        uniforms,
        storage,
        sampleCells,
        ring,
        { ts0: 0, s: 0, u: 0, h: 50 },
        { skyLight: 0.2, stormIntensity: 0.01, eclipseBoost: 0 },
        10,
        false,
        scratch.result,
      ),
    ).toEqual({ instances: 0, reason: 'calm' });

    // Seam-wrap across s = circM - 30 -> s = 40 (ds = +70 m) + WCAG <= 0.22 Hz clamp + reducedMotion freeze.
    const reduced = packLightningCellsInto(
      uniforms,
      storage,
      sampleCells,
      ring,
      { ts0: 0, s: circM - 30, u: 0, h: 50 },
      { skyLight: 0.3, stormIntensity: 0.9, eclipseBoost: 0.2, pulseHz: 8.0 },
      12,
      true,
      scratch.result,
    );
    expect(reduced).toEqual({ instances: LIGHTNING_SEGMENTS_PER_CELL, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(70, 2);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    // Non-reduced clamps overly fast pulseHz <= 0.22 Hz and caps at MAX_LIGHTNING_CELLS.
    const many = Array.from({ length: MAX_LIGHTNING_CELLS + 4 }, (_, i) => ({
      pos: { ts0: 0, s: i * 150, u: 800, h: 0 },
      spanS: 2200,
      sheetHeightM: 1200,
      baseAltitudeM: 1500,
      intensity: 0.85,
      palette: 'amber-anvil' as const,
    }));
    const capped = packLightningCellsInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.25, stormIntensity: 1.0, eclipseBoost: 0.3, pulseHz: 5.0 },
      10,
      false,
      scratch.result,
    );
    expect(capped.instances).toBe(MAX_LIGHTNING_CELLS * LIGHTNING_SEGMENTS_PER_CELL);
    expect(uniforms[2]).toBe(0);
    expect(uniforms[3]).toBeCloseTo(0.22, 5);
    expect(uniforms[3]).toBeLessThanOrEqual(0.22);
  });

  it('meets <= 0.05 ms/call CPU packing budget via measureBudget (Rule-9 10x CI cap 0.50 ms)', async () => {
    const ring = debugRing();
    const uniforms = new Float32Array(RIM_LIGHTNING_UNIFORM_FLOATS);
    const storage = new Float32Array(RIM_LIGHTNING_STORAGE_FLOATS);
    const scratch = createRimLightningScratch();
    const cells = Array.from({ length: 8 }, (_, i) => ({
      pos: { ts0: 0, s: i * 900, u: (i % 2 === 0 ? 1 : -1) * 2400, h: 0 },
      spanS: 3200,
      sheetHeightM: 1400,
      baseAltitudeM: 1200,
      intensity: 0.85,
      palette: 'ice-violet' as const,
    }));
    const viewPos = { ts0: 0, s: 0, u: 0, h: 60 };
    const activity = { skyLight: 0.28, stormIntensity: 0.85, eclipseBoost: 0.2, pulseHz: 0.2 };

    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          packLightningCellsInto(
            uniforms,
            storage,
            cells,
            ring,
            viewPos,
            activity,
            10 + i * 0.016,
            false,
            scratch.result,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[rim-lightning] packLightningCellsInto(8)=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });
});
