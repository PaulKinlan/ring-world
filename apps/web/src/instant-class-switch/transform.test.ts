import { formatAddress } from '@arcward/address';
import { absS, floorMod, type RingClass } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { buildRing, tAt, timeForT } from '../world.ts';
import {
  appendKeptQueryExtras,
  buildHotSwapAddress,
  computeHotSwapTransform,
  formatHotSwapUrl,
  projectRingSpawn,
  wrapHotSwapAbsS,
} from './transform.ts';

const ALL_CLASSES: readonly RingClass[] = ['great', 'orbital', 'tuned', 'small', 'bishop'];

describe('instant-class-switch transform (#179)', () => {
  it('clamps cross-ring coordinate u within +-0.48 * newSpec.widthM across all 5 ring classes', () => {
    const { spec: great } = buildRing('amber-hollow', { ringClass: 'great' });
    const { spec: bishop } = buildRing('amber-hollow', { ringClass: 'bishop' });
    // Near the rim of `great` (vastly wider than `bishop`).
    const edgePos = { ts0: 1000, s: 12, u: great.widthM * 0.45, h: 120 };
    const negEdgePos = { ts0: 1000, s: 12, u: -great.widthM * 0.45, h: 120 };

    const toBishop = computeHotSwapTransform({
      oldSpec: great,
      newSpec: bishop,
      pos: edgePos,
      look: [0.4, 0.7],
      lastTimeS: 5000,
      mode: 'walk',
      oldGroundH: 20,
      newGroundH: 35,
    });
    expect(toBishop.spawn.u).toBeCloseTo(bishop.widthM * 0.48, 6);

    const negToBishop = computeHotSwapTransform({
      oldSpec: great,
      newSpec: bishop,
      pos: negEdgePos,
      look: [0.4, 0.7],
      lastTimeS: 5000,
      mode: 'walk',
      oldGroundH: 20,
      newGroundH: 35,
    });
    expect(negToBishop.spawn.u).toBeCloseTo(-bishop.widthM * 0.48, 6);

    for (const fromCls of ALL_CLASSES) {
      const { spec: fromSpec } = buildRing('amber-hollow', { ringClass: fromCls });
      for (const toCls of ALL_CLASSES) {
        const { spec: toSpec } = buildRing('amber-hollow', { ringClass: toCls });
        const res = computeHotSwapTransform({
          oldSpec: fromSpec,
          newSpec: toSpec,
          pos: { ts0: 5, s: 20, u: fromSpec.widthM * 0.49, h: 50 },
          look: [1.1, 0.5],
          lastTimeS: 1000,
          mode: 'walk',
          oldGroundH: 10,
          newGroundH: 10,
        });
        expect(Math.abs(res.spawn.u)).toBeLessThanOrEqual(toSpec.widthM * 0.48 + 1e-6);
        expect(res.spawn.ts0).toBeGreaterThanOrEqual(0);
        expect(res.spawn.s).toBeGreaterThanOrEqual(0);
        expect(res.spawn.s).toBeLessThan(64);
      }
    }
  });

  it('preserves fractional ring arc along circumference across size changes', () => {
    const { spec: great } = buildRing('brightwater', { ringClass: 'great' });
    const { spec: small } = buildRing('brightwater', { ringClass: 'small' });
    const frac = 0.375;
    const rawS = frac * great.circumferenceM;
    const ts0 = Math.floor(rawS / 64);
    const s = rawS - ts0 * 64;

    const res = computeHotSwapTransform({
      oldSpec: great,
      newSpec: small,
      pos: { ts0, s, u: 42, h: 100 },
      look: [0.25, 0.6],
      lastTimeS: 1200,
      mode: 'walk',
      oldGroundH: 10,
      newGroundH: 25,
    });

    const gotFrac = floorMod(absS(res.spawn), small.circumferenceM) / small.circumferenceM;
    expect(gotFrac).toBeCloseTo(frac, 4);
  });

  it('preserves (h - oldGroundH) in fly mode and omits altM in walk mode while keeping exact [yaw, pitch]', () => {
    const { spec: oldSpec } = buildRing('brightwater', { ringClass: 'great' });
    const { spec: newSpec } = buildRing('brightwater', { ringClass: 'bishop' });
    const look: [number, number] = [1.85, 0.72];

    const fly = computeHotSwapTransform({
      oldSpec,
      newSpec,
      pos: { ts0: 20, s: 15, u: 10, h: 420 },
      look,
      lastTimeS: 2000,
      mode: 'fly',
      oldGroundH: 85,
      newGroundH: 140,
    });
    expect(fly.altM).toBe(140 + (420 - 85));
    expect(fly.look).toEqual(look);

    // Negative clearance clamps to 0 above newGroundH.
    const lowFly = computeHotSwapTransform({
      oldSpec,
      newSpec,
      pos: { ts0: 20, s: 15, u: 10, h: 50 },
      look,
      lastTimeS: 2000,
      mode: 'fly',
      oldGroundH: 85,
      newGroundH: 140,
    });
    expect(lowFly.altM).toBe(140);

    const walk = computeHotSwapTransform({
      oldSpec,
      newSpec,
      pos: { ts0: 20, s: 15, u: 10, h: 86.7 },
      look,
      lastTimeS: 2000,
      mode: 'walk',
      oldGroundH: 85,
      newGroundH: 140,
    });
    expect('altM' in walk).toBe(false);
    expect(walk.altM).toBeUndefined();
    expect(walk.look).toEqual(look);
  });

  it('preserves dayFraction across presets with different day lengths', () => {
    const { spec: great } = buildRing('brightwater', { ringClass: 'great' });
    const { spec: bishop } = buildRing('brightwater', { ringClass: 'bishop' });
    const { spec: orbital } = buildRing('brightwater', { ringClass: 'orbital' });

    const startPos = { ts0: 400, s: 32, u: 0, h: 50 };
    const startT = 0.73;
    const startTimeS = timeForT(great, startPos, startT);

    const toBishop = computeHotSwapTransform({
      oldSpec: great,
      newSpec: bishop,
      pos: startPos,
      look: [0, 0.7],
      lastTimeS: startTimeS,
      mode: 'fly',
      oldGroundH: 0,
      newGroundH: 0,
    });
    expect(toBishop.dayFraction).toBeCloseTo(startT, 6);
    expect(tAt(bishop, toBishop.spawn, toBishop.timeS)).toBeCloseTo(startT, 6);

    const toOrbital = computeHotSwapTransform({
      oldSpec: bishop,
      newSpec: orbital,
      pos: toBishop.spawn,
      look: toBishop.look,
      lastTimeS: toBishop.timeS,
      mode: 'fly',
      oldGroundH: 0,
      newGroundH: 0,
    });
    expect(toOrbital.dayFraction).toBeCloseTo(startT, 6);
    expect(tAt(orbital, toOrbital.spawn, toOrbital.timeS)).toBeCloseTo(startT, 6);
  });

  it('updates ?class= without losing ring name, unrelated overrides, flags, q, telemetry, or tour=1', () => {
    const { spec: newSpec, corrected } = buildRing('brightwater', {
      ringClass: 'bishop',
      gravityG: 0.9,
    });
    const addr = buildHotSwapAddress({
      spec: newSpec,
      correctedOverrides: corrected,
      currentAddress: {
        ring: 'brightwater',
        sector: 'kalo',
        x: 0.1,
        y: -0.2,
        t: 0.4,
        look: [90, 40],
        overrides: { ringClass: 'great', gravityG: 0.9 },
        flags: ['ui-onboarding-and-privacy', 'instant-class-switch'],
        gen: newSpec.gen,
      },
      spawn: { ts0: 10, s: 5, u: 0, h: 120 },
      look: [0, (40 * Math.PI) / 180],
      timeS: timeForT(newSpec, { ts0: 10, s: 5, u: 0, h: 120 }, 0.4),
    });

    expect(addr.ring).toBe('brightwater');
    expect(addr.overrides.ringClass).toBe('bishop');
    expect(addr.overrides.gravityG).toBeCloseTo(0.9, 6);
    expect(addr.gen).toBeUndefined();
    expect(addr.flags).toEqual(['ui-onboarding-and-privacy', 'instant-class-switch']);

    const url = formatHotSwapUrl(
      addr,
      '?class=great&flags=ui-onboarding-and-privacy,instant-class-switch&q=low&telemetry=off&tour=1',
      '#view',
      formatAddress,
    );
    expect(url).toContain('/r/brightwater/');
    expect(url).toContain('class=bishop');
    expect(url).toContain('g=0.9');
    expect(url).toContain('flags=instant-class-switch,ui-onboarding-and-privacy');
    expect(url).toContain('q=low');
    expect(url).toContain('telemetry=off');
    expect(url).toContain('tour=1');
    expect(url.endsWith('#view')).toBe(true);
  });

  it('guards non-finite coordinates, timeS, look, and ground heights', () => {
    const { spec: oldSpec } = buildRing('brightwater', { ringClass: 'great' });
    const { spec: newSpec } = buildRing('brightwater', { ringClass: 'small' });

    const res = computeHotSwapTransform({
      oldSpec,
      newSpec,
      pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NaN },
      look: [Number.NaN, Number.NEGATIVE_INFINITY],
      lastTimeS: Number.NaN,
      mode: 'fly',
      oldGroundH: Number.NaN,
      newGroundH: Number.NaN,
    });
    expect(Number.isFinite(res.spawn.ts0)).toBe(true);
    expect(Number.isFinite(res.spawn.s)).toBe(true);
    expect(Number.isFinite(res.spawn.u)).toBe(true);
    expect(Number.isFinite(res.spawn.h)).toBe(true);
    expect(Number.isFinite(res.altM)).toBe(true);
    expect(Number.isFinite(res.timeS)).toBe(true);
    expect(res.look).toEqual([0, 0]);
  });

  it('wraps huge finite pos.ts0 without overflow/precision loss, guards nullish inputs & inserts query before hash (#2013)', () => {
    const { spec: small } = buildRing('brightwater', { ringClass: 'small' });
    const { spec: bishop } = buildRing('brightwater', { ringClass: 'bishop' });
    const tiles = small.circumferenceM / 64;

    // Exact multi-wrap safe integer where ts0 * 64 exceeds MAX_SAFE_INTEGER must match base projection.
    const basePos = { ts0: 123, s: 17.5, u: 20, h: 100 };
    const baseline = projectRingSpawn(small, bishop, basePos);
    const largeTurns = Math.floor(Number.MAX_SAFE_INTEGER / (tiles * 2));
    const hugeTs0 = basePos.ts0 + largeTurns * tiles;
    expect(Number.isSafeInteger(hugeTs0)).toBe(true);
    expect(hugeTs0 * 64).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
    expect(projectRingSpawn(small, bishop, { ...basePos, ts0: hugeTs0 })).toEqual(baseline);

    // Extreme finite 1e308 ts0 never overflows into Infinity -> 0 fallback when remainder is non-zero.
    const extremeSpawn = projectRingSpawn(small, bishop, { ...basePos, ts0: 1e308 });
    expect(Number.isFinite(extremeSpawn.ts0)).toBe(true);
    expect(Number.isFinite(extremeSpawn.s)).toBe(true);
    const expectedWrapped = projectRingSpawn(small, bishop, {
      ...basePos,
      ts0: floorMod(1e308, tiles),
    });
    expect(extremeSpawn).toEqual(expectedWrapped);

    // Nullish look / pos / specs degrade cleanly without throwing.
    const nullRes = computeHotSwapTransform({
      oldSpec: small,
      newSpec: bishop,
      pos: null as unknown as typeof basePos,
      look: null as unknown as [number, number],
      lastTimeS: 0,
      mode: 'walk',
      oldGroundH: 0,
      newGroundH: 0,
    });
    expect(nullRes.look).toEqual([0, 0]);
    expect(Number.isFinite(nullRes.spawn.ts0)).toBe(true);

    // appendKeptQueryExtras inserts extras before any existing #fragment and normalizes hash.
    expect(appendKeptQueryExtras('/r/brightwater#old', { quality: 'low', tour: true })).toBe(
      '/r/brightwater?q=low&tour=1#old',
    );
    expect(
      appendKeptQueryExtras('/r/brightwater?class=small#old', {
        telemetry: 'off',
        hash: 'view',
      }),
    ).toBe('/r/brightwater?class=small&telemetry=off#view');
    expect(appendKeptQueryExtras('/r/brightwater', null as unknown as Record<string, never>)).toBe(
      '/r/brightwater',
    );
    expect(
      appendKeptQueryExtras('/r/brightwater', ['off', 'low'] as unknown as Record<string, never>),
    ).toBe('/r/brightwater');

    const negZeroRes = computeHotSwapTransform({
      oldSpec: small,
      newSpec: bishop,
      pos: { ts0: -0, s: -0, u: -0, h: -0 },
      look: [-0, -0],
      lastTimeS: -0,
      mode: 'fly',
      oldGroundH: -0,
      newGroundH: -0,
    });
    expect(Object.is(negZeroRes.look[0], 0)).toBe(true);
    expect(Object.is(negZeroRes.look[1], 0)).toBe(true);
    expect(
      formatHotSwapUrl(
        { ring: 'brightwater', overrides: {}, flags: [] },
        null as unknown as string,
        null as unknown as string,
        formatAddress,
      ),
    ).toContain('/r/brightwater');
    expect(() =>
      computeHotSwapTransform(null as unknown as Parameters<typeof computeHotSwapTransform>[0]),
    ).not.toThrow();

    // Overflow-safe wrapHotSwapAbsS + own-prop / control-char guards in appendKeptQueryExtras.
    const w = wrapHotSwapAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 0 }, small.circumferenceM);
    expect(Number.isFinite(w)).toBe(true);
    expect(w).toBeGreaterThanOrEqual(0);
    expect(w).toBeLessThan(small.circumferenceM);
    expect(wrapHotSwapAbsS([] as never, small.circumferenceM)).toBe(0);
    expect(Number.isFinite(projectRingSpawn([] as never, bishop, basePos).ts0)).toBe(true);
    const protoKept = Object.create({ telemetry: 'off', quality: 'low', tour: true, hash: '#bad' });
    expect(appendKeptQueryExtras('/r/brightwater', protoKept)).toBe('/r/brightwater');
    expect(appendKeptQueryExtras('/r/brightwater', { hash: '#ok\x00\x1f\x7f1' })).toBe(
      '/r/brightwater#ok1',
    );
  });
});
