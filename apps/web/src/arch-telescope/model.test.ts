// Tests for the arch telescope's sums (task web-arch-telescope, #4932).
import { absS, type RingPos } from '@arcward/core';
import {
  heightAt,
  ringContext,
  TELESCOPE_FINE_MAX_LEVEL,
  telescopeIndexAt,
  telescopePatch,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import {
  clampTelescopeZoom,
  formatLocalTime,
  makeTelescopePin,
  readTelescopeSighting,
  stepTelescopeZoom,
  TELESCOPE_DEEPEST_ZOOM,
  TELESCOPE_MAX_ZOOM,
  TELESCOPE_MIN_ZOOM,
  telescopeFieldWidthM,
  telescopeMaxZoom,
  telescopeReadoutLines,
  telescopeSighting,
  telescopeTravel,
} from './model.ts';

const { spec } = buildRing('amber-hollow', {});
const ctx = ringContext(spec);
const eye: RingPos = { ts0: 1000, s: 10, u: 0, h: 40 };

/** Ten looks up the arch, spread along it and a little to each side. */
const TEN_LOOKS: readonly (readonly [number, number])[] = Array.from({ length: 10 }, (_, i) => {
  const pitch = 0.25 + i * 0.13;
  const yaw = (i % 2 === 0 ? 0 : Math.PI) + (i - 4.5) * 0.0004;
  return [yaw, pitch] as const;
});

describe('telescope aim', () => {
  it('gives no place when pointed at open sky off the side of the ring', () => {
    expect(telescopeSighting(spec, eye, [Math.PI / 2, 0.6])).toBeNull();
    expect(telescopeSighting(spec, eye, [-Math.PI / 2, 0.2])).toBeNull();
    expect(telescopeSighting(undefined, eye, [0, 0.5])).toBeNull();
    expect(telescopeSighting(spec, null, [0, 0.5])).toBeNull();
  });

  it('finds the far arch when pointed up along the ring', () => {
    const up = telescopeSighting(spec, eye, [0, 0.5]);
    expect(up).not.toBeNull();
    if (!up) return;
    expect(up.distanceM).toBeGreaterThan(spec.radiusM * 0.5);
    expect(Math.abs(up.pos.u)).toBeLessThanOrEqual(spec.widthM / 2);
    expect(up.absS).toBeGreaterThanOrEqual(0);
    expect(up.absS).toBeLessThan(spec.circumferenceM);
    // Straight overhead is the far side: half way round.
    const top = telescopeSighting(spec, eye, [0, Math.PI / 2 - 1e-6]);
    expect(top).not.toBeNull();
    if (!top) return;
    const half = spec.circumferenceM / 2;
    const arc = Math.abs(
      ((top.absS - absS(eye) + spec.circumferenceM) % spec.circumferenceM) - half,
    );
    expect(arc).toBeLessThan(spec.circumferenceM * 0.001);
  });
});

describe('telescope zoom', () => {
  it('stays between 4 and 200 and steps evenly', () => {
    expect(clampTelescopeZoom(1)).toBe(TELESCOPE_MIN_ZOOM);
    expect(clampTelescopeZoom(1e6)).toBe(TELESCOPE_MAX_ZOOM);
    expect(clampTelescopeZoom(Number.NaN)).toBe(TELESCOPE_MIN_ZOOM);
    expect(stepTelescopeZoom(4, -3)).toBe(TELESCOPE_MIN_ZOOM);
    expect(stepTelescopeZoom(4, 1)).toBeCloseTo(6);
    expect(stepTelescopeZoom(4, 0.5)).toBeCloseTo(4 * Math.sqrt(1.5));
    expect(stepTelescopeZoom(stepTelescopeZoom(40, 2), -2)).toBeCloseTo(40);
    expect(stepTelescopeZoom(180, 5)).toBe(TELESCOPE_MAX_ZOOM);
  });

  it('zooms deep enough to see about a kilometre of the far side', () => {
    const d = spec.radiusM * 1.5;
    const max = telescopeMaxZoom(spec, d, 1.2);
    expect(max).toBeGreaterThan(TELESCOPE_MAX_ZOOM);
    expect(max).toBeLessThanOrEqual(TELESCOPE_DEEPEST_ZOOM);
    const field = telescopeFieldWidthM(spec, d, max, 1.2);
    expect(field).toBeGreaterThan(500);
    expect(field).toBeLessThan(2_000);
    expect(stepTelescopeZoom(max, 3, max)).toBe(max);
    expect(telescopeMaxZoom(spec, Number.NaN, 1.2)).toBe(TELESCOPE_MAX_ZOOM);
  });

  it('sees a narrower piece of ground at higher zoom', () => {
    const d = spec.radiusM * 1.5;
    const at50 = telescopeFieldWidthM(spec, d, 50, 1.2);
    const at200 = telescopeFieldWidthM(spec, d, 200, 1.2);
    expect(at200).toBeLessThan(at50);
    if (at50 < spec.widthM) expect(at50 / at200).toBeCloseTo(4, 3);
    // Never wider than the ring, never narrower than the closest picture.
    expect(telescopeFieldWidthM(spec, d, 4, 1.2)).toBeLessThanOrEqual(spec.widthM);
    expect(telescopeFieldWidthM(spec, 10, 200, 1.2)).toBe(150);
  });
});

describe('telescope readout', () => {
  it('names the province, the distance round the ring and the local time there', () => {
    const sighting = telescopeSighting(spec, eye, [0, 0.9]);
    expect(sighting).not.toBeNull();
    if (!sighting) return;
    const readout = readTelescopeSighting(spec, ctx, eye, sighting, 12_345);
    expect(readout.province.length).toBeGreaterThan(0);
    expect(readout.roundRingM).toBeGreaterThan(0);
    expect(readout.roundRingM).toBeLessThanOrEqual(spec.circumferenceM / 2);
    expect(readout.spinward).toBe(true);
    expect(readout.localTime).toMatch(/^\d\d:\d\d$/);
    const lines = telescopeReadoutLines(readout);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain(readout.localTime);
    // Looking the other way round the ring reads as antispinward.
    const back = telescopeSighting(spec, eye, [Math.PI, 0.9]);
    expect(back).not.toBeNull();
    if (back) expect(readTelescopeSighting(spec, ctx, eye, back, 12_345).spinward).toBe(false);
  });

  it('the local time follows the ring time it is given', () => {
    const sighting = telescopeSighting(spec, eye, [0, 0.9]);
    if (!sighting) throw new Error('no sighting');
    const a = readTelescopeSighting(spec, ctx, eye, sighting, 0);
    const b = readTelescopeSighting(spec, ctx, eye, sighting, 3_600);
    expect(a.localTime).not.toBe(b.localTime);
    expect(formatLocalTime(0.5)).toBe('12:00');
    expect(formatLocalTime(0.999999)).toBe('23:59');
    expect(formatLocalTime(-0.25)).toBe('18:00');
  });
});

describe('telescope travel', () => {
  it('is not offered where the travel rules refuse it', () => {
    const sighting = telescopeSighting(spec, eye, [0, 0.9]);
    expect(telescopeTravel(spec, ctx, null, { flags: ['quick-jump'], yaw: 0 })).toEqual({
      offered: false,
      reason: 'no-place',
    });
    // Quick jump is not switched on: the telescope does not unlock travel.
    expect(telescopeTravel(spec, ctx, sighting, { flags: ['arch-telescope'], yaw: 0 })).toEqual({
      offered: false,
      reason: 'quick-jump-off',
    });
    const ok = telescopeTravel(spec, ctx, sighting, {
      flags: ['arch-telescope', 'quick-jump'],
      yaw: 0,
    });
    expect(ok.offered).toBe(true);
  });
});

describe('what the telescope shows is what you find there', () => {
  it('pins ten places, jumps to each, and the ground at arrival matches the patch', () => {
    let checked = 0;
    for (const look of TEN_LOOKS) {
      const sighting = telescopeSighting(spec, eye, look);
      expect(sighting, `look ${look.join(',')}`).not.toBeNull();
      if (!sighting) continue;
      const readout = readTelescopeSighting(spec, ctx, eye, sighting, 0);
      const pin = makeTelescopePin(spec, ctx, sighting, readout, 1);
      expect(pin.kind).toBe('pin');
      // The pin sits on the ground the terrain function gives.
      expect(pin.pos.h).toBeCloseTo(heightAt(ctx, pin.pos.ts0, pin.pos.s, pin.pos.u), 6);

      const travel = telescopeTravel(spec, ctx, sighting, { flags: ['quick-jump'], yaw: look[0] });
      expect(travel.offered).toBe(true);
      if (!travel.offered) continue;
      const arrive = travel.landing.pos;

      // The picture of that spot at the telescope's closest zoom.
      const patch = telescopePatch(ctx, arrive, 400, 0);
      expect(patch.level).toBeLessThanOrEqual(TELESCOPE_FINE_MAX_LEVEL);
      const index = telescopeIndexAt(patch, arrive);
      expect(index).toBeGreaterThanOrEqual(0);
      const i = index % patch.size;
      const j = Math.floor(index / patch.size);
      // The four texels round the arrival point bracket the ground there.
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const [di, dj] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        const ii = Math.min(patch.size - 1, i + di);
        const jj = Math.min(patch.size - 1, j + dj);
        const h = patch.heights[jj * patch.size + ii] ?? Number.NaN;
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
      const ground = heightAt(ctx, arrive.ts0, arrive.s, arrive.u);
      const slack = 0.5 + (hi - lo) * 0.5;
      expect(ground, `ground at look ${look.join(',')}`).toBeGreaterThanOrEqual(lo - slack);
      expect(ground).toBeLessThanOrEqual(hi + slack);
      checked += 1;
    }
    expect(checked).toBe(10);
  });
});
