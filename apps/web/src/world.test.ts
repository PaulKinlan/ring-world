import { decodeSector, encodeSector, formatAddress, parseAddress } from '@arcward/address';
import { absS, deltaPosS, type WorldAddress } from '@arcward/core';
import { dayFractionAt, lightAt } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import {
  addressFromView,
  buildRing,
  placeFromAddress,
  sectorCounts,
  sectorOf,
  sectorSizeM,
  tAt,
  timeForT,
} from './world.ts';

const addr = (s: string): WorldAddress => {
  const a = parseAddress(s);
  if ('error' in a) throw new Error(a.error);
  return a;
};

describe('places from addresses and back', () => {
  const { spec } = buildRing('amber-hollow', {});
  /** A ring narrower than one sector (ringspec's classes may not make one, so set it). */
  const narrowRing = () => {
    const thin = buildRing('thin', {}).spec;
    return { ...thin, widthM: sectorSizeM(thin) / 2 };
  };

  it('puts a ring with no sector at the start of the centre line', () => {
    const p = placeFromAddress(spec, addr('/r/amber-hollow'));
    expect(p?.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
    expect(p?.look).toEqual([0, 0]);
  });

  it('round-trips a position through sector and km offsets to within a metre', () => {
    const size = sectorSizeM(spec);
    const counts = sectorCounts(spec);
    for (const [along, across] of [
      [0, 0],
      [size * 3.25, -spec.widthM / 2 + size * 0.5],
      [spec.circumferenceM - 1, spec.widthM / 2 - 1],
      [spec.circumferenceM / 2 + 12_345.678, 900],
    ] as const) {
      const pos = {
        ts0: Math.floor(along / 64),
        s: along - Math.floor(along / 64) * 64,
        u: across,
        h: 0,
      };
      const view = { pos, look: [0.5, -0.1] as [number, number], timeS: 3600 };
      const a = addressFromView(spec, addr('/r/amber-hollow'), view);
      const ij = decodeSector(a.sector as string);
      expect(ij?.[0]).toBeLessThan(counts.along);
      expect(Math.abs(ij?.[1] ?? 0)).toBeLessThanOrEqual(counts.maxAbsJ);
      // Through the canonical link text, as a reload would see it.
      const back = placeFromAddress(spec, addr(formatAddress(a)));
      expect(back).not.toBeNull();
      expect(Math.abs(deltaPosS(pos, back?.pos ?? pos, spec.circumferenceM))).toBeLessThan(1);
      expect(Math.abs((back?.pos.u ?? 0) - pos.u)).toBeLessThan(1);
      expect(back?.look[0]).toBeCloseTo(0.5, 2);
      expect(back?.look[1]).toBeCloseTo(-0.1, 2);
    }
  });

  it('centres the only band across a ring narrower than a sector on the centre line', () => {
    const narrow = narrowRing();
    expect(sectorCounts(narrow).maxAbsJ).toBe(0);
    const s = sectorOf(narrow, { ts0: 10, s: 0, u: 0, h: 0 });
    expect(s.y).toBe(0);
    const p = placeFromAddress(narrow, addr(`/r/thin/${s.sector}`));
    expect(p?.pos.u).toBe(0);
  });

  it('rejects a sector that is not on this ring', () => {
    // tavu-mirel is a valid word pair, but its index across is far past this ring's width.
    const ij = decodeSector('tavu-mirel');
    expect(ij).not.toBeNull();
    const narrow = narrowRing();
    expect(Math.abs(ij?.[1] ?? 0)).toBeGreaterThan(sectorCounts(narrow).maxAbsJ);
    expect(placeFromAddress(narrow, addr('/r/thin/tavu-mirel'))).toBeNull();
  });

  it('counts across from the centre line: j = 0 straddles it, positive toward +u', () => {
    const size = sectorSizeM(spec);
    const at = (u: number) => sectorOf(spec, { ts0: 0, s: 0, u, h: 0 });
    expect(at(0).j).toBe(0);
    expect(at(0).y).toBe(0);
    expect(at(size * 0.49).j).toBe(0);
    expect(at(size * 0.51).j).toBe(1);
    expect(at(-size * 0.51).j).toBe(-1);
    expect(at(size * 2).y).toBeCloseTo(0, 9);
    // The rim sectors are cut short; their centre is the middle of the part on the ring.
    const rim = at(spec.widthM / 2);
    expect(rim.j).toBe(sectorCounts(spec).maxAbsJ);
    expect(at(-spec.widthM / 2).j).toBe(-sectorCounts(spec).maxAbsJ);
  });

  it('names a sector with signed j exactly as the address package does, and back', () => {
    // Catches j being zigzagged twice (once here, once in encodeSector).
    const size = sectorSizeM(spec);
    for (const j of [-2, -1, 0, 1, 2]) {
      const s = sectorOf(spec, { ts0: 0, s: 0, u: j * size, h: 0 });
      expect(s.j).toBe(j);
      expect(s.sector).toBe(encodeSector(0, j));
      expect(decodeSector(s.sector)).toEqual([0, j]);
      const back = placeFromAddress(spec, addr(`/r/amber-hollow/${s.sector}/0,0`));
      expect(back?.pos.u).toBeCloseTo(j * size, 6);
    }
  });

  it('turns ?t= into game time and back in agreement with @arcward/light across schemes and positions', () => {
    const pos = { ts0: 5, s: 1, u: 0, h: 0 };
    expect(absS(pos)).toBe(321);
    for (const [ringClass, lightKind] of [
      ['great', 'squares'],
      ['orbital', 'orbital'],
      ['small', 'artificial'],
    ] as const) {
      const { spec: s } = buildRing(`light-${lightKind}`, { ringClass, light: lightKind });
      expect(s.light.kind).toBe(lightKind);
      for (const along of [321, s.circumferenceM * 0.37]) {
        const p = {
          ts0: Math.floor(along / 64),
          s: along - Math.floor(along / 64) * 64,
          u: 0,
          h: 0,
        };
        for (const t of [0, 0.25, 0.5, 0.82]) {
          const timeS = timeForT(s, p, t);
          const got = tAt(s, p, timeS);
          const wrapErr = Math.min(Math.abs(got - t), 1 - Math.abs(got - t));
          expect(wrapErr).toBeLessThan(1e-9);
          expect(got).toBe(dayFractionAt(s, absS(p), timeS));
        }
        // Noon (?t=0.5) must actually be lit (sun visible) under real @arcward/light (#229).
        const noon = lightAt(s, absS(p), 0, timeForT(s, p, 0.5));
        expect(noon.sunVisible).toBeGreaterThan(0.5);
      }
    }
  });

  it('keeps overrides, gen and flags, and leaves alt out', () => {
    const base = addr('/r/amber-hollow?alt=300&gen=0-old&class=small&flags=debug-grid');
    const a = addressFromView(spec, base, {
      pos: { ts0: 0, s: 0, u: 0, h: 50 },
      look: [0, 0],
      timeS: 0,
    });
    expect(a.alt).toBeUndefined();
    expect(a.gen).toBe('0-old');
    expect(a.overrides.ringClass).toBe('small');
    expect(a.flags).toEqual(['debug-grid']);
  });

  it('guards non-finite coordinates, offsets, alt, and look angles', () => {
    const s = sectorOf(spec, { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: 0 });
    expect(s.i).toBe(0);
    expect(s.j).toBe(0);
    expect(Number.isFinite(s.x)).toBe(true);
    expect(Number.isFinite(s.y)).toBe(true);
    expect(decodeSector(s.sector)).toEqual([0, 0]);

    const base = addr('/r/amber-hollow');
    const p = placeFromAddress(spec, {
      ...base,
      sector: s.sector,
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      alt: Number.NaN,
      look: [Number.NaN, Number.POSITIVE_INFINITY],
    });
    expect(p).not.toBeNull();
    expect(Number.isFinite(p?.pos.ts0)).toBe(true);
    expect(Number.isFinite(p?.pos.s)).toBe(true);
    expect(Number.isFinite(p?.pos.u)).toBe(true);
    expect(p?.look).toEqual([0, 0]);
    expect(p?.altM).toBeUndefined();

    const a = addressFromView(spec, base, {
      pos: { ts0: Number.NaN, s: 0, u: Number.NaN, h: 0 },
      look: [Number.NaN, Number.POSITIVE_INFINITY],
      timeS: 0,
    });
    expect(a.look).toEqual([0, 0]);
    expect(Number.isFinite(a.x)).toBe(true);
    expect(Number.isFinite(a.y)).toBe(true);
  });

  it('guards degenerate ring specs, extreme ts0=1e308 overflow, and huge yaw/x values (#2089)', () => {
    // 1. Degenerate ring spec must keep along >= 1, maxAbsJ >= 0, and return null in placeFromAddress
    const badSpec = { ...spec, circumferenceM: 0, widthM: -10 };
    const counts = sectorCounts(badSpec);
    expect(counts.along).toBeGreaterThanOrEqual(1);
    expect(counts.maxAbsJ).toBeGreaterThanOrEqual(0);
    const sBad = sectorOf(badSpec, { ts0: 0, s: 0, u: 0, h: 0 });
    expect(sBad.i).toBe(0);
    expect(sBad.j).toBe(0);
    expect(placeFromAddress(badSpec, addr('/r/amber-hollow'))).toBeNull();

    // 2. Extreme pos.ts0 = 1e308 must produce finite sector, timeForT, and tAt
    const extremePos = { ts0: 1e308, s: 12, u: 0, h: 0 };
    const sExt = sectorOf(spec, extremePos);
    expect(Number.isFinite(sExt.x)).toBe(true);
    expect(Number.isFinite(sExt.y)).toBe(true);
    expect(decodeSector(sExt.sector)).not.toBeNull();
    expect(Number.isFinite(timeForT(spec, extremePos, 0.5))).toBe(true);
    expect(Number.isFinite(tAt(spec, extremePos, 3600))).toBe(true);

    // 3. Overflowing x/y offsets and extreme yawRad = 1e308 must stay finite
    const base = addr('/r/amber-hollow');
    const pHuge = placeFromAddress(spec, {
      ...base,
      sector: sExt.sector,
      x: 1e308,
      y: 1e308,
      look: undefined as unknown as [number, number],
    });
    expect(pHuge).not.toBeNull();
    expect(Number.isFinite(pHuge?.pos.ts0)).toBe(true);
    expect(Number.isFinite(pHuge?.pos.s)).toBe(true);
    expect(Number.isFinite(pHuge?.pos.u)).toBe(true);

    const aHuge = addressFromView(spec, base, {
      pos: extremePos,
      look: [1e308, 1e308],
      timeS: Number.NaN,
    });
    expect(Number.isFinite(aHuge.look?.[0])).toBe(true);
    expect(Number.isFinite(aHuge.look?.[1])).toBe(true);
    expect(Number.isFinite(aHuge.t)).toBe(true);
  });

  it('flows ?ends=caps&bands=6 from parseAddress through buildRing and keeps ?ends=rim&bands=1 identical to default (#2219)', () => {
    const bandedAddr = addr(
      '/r/cyl-habitat?class=bishop&radius=3.259&width=32&light=artificial&day=24h&g=1&ocean=0.25&ends=caps&bands=6',
    );
    const { spec: bandedSpec, corrected } = buildRing(bandedAddr.ring, bandedAddr.overrides);
    expect(bandedSpec.ends).toBe('caps');
    expect(bandedSpec.bands).toBe(6);
    expect(bandedSpec.circumferenceM).toBe(20_480);
    expect(bandedSpec.widthM).toBe(32_000);
    expect(corrected.ends).toBe('caps');
    expect(corrected.bands).toBe(6);
    expect(formatAddress({ ...bandedAddr, overrides: corrected })).toBe(
      '/r/cyl-habitat?class=bishop&radius=3.259&width=32&light=artificial&day=1d&g=1&ocean=0.25&ends=caps&bands=6',
    );

    const openDefault = buildRing(
      'amber-hollow',
      addr('/r/amber-hollow?ends=rim&bands=1').overrides,
    );
    expect(openDefault.spec).toEqual(spec);
    expect(openDefault.corrected).toEqual({});
  });

  it('preserves shared-world (/w/) mode in addressFromView and guards malformed inputs / negative zero', () => {
    const sharedBase = addr('/w/amber-hollow?class=small&flags=debug-grid');
    expect(sharedBase.shared).toBe(true);
    const synced = addressFromView(spec, sharedBase, {
      pos: { ts0: 10, s: 5, u: 120, h: 0 },
      look: [-0, -0],
      timeS: 1800,
    });
    expect(synced.shared).toBe(true);
    expect(formatAddress(synced).startsWith('/w/amber-hollow/')).toBe(true);
    expect(Object.is(synced.look?.[0], 0)).toBe(true);
    expect(Object.is(synced.look?.[1], 0)).toBe(true);

    // Non-shared /r/ address must NOT gain shared=true
    const regular = addressFromView(spec, addr('/r/amber-hollow'), {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [0, 0],
      timeS: 0,
    });
    expect(regular.shared).toBeUndefined();
    expect(formatAddress(regular).startsWith('/r/amber-hollow/')).toBe(true);

    // Nullish/array base, view, spec, and non-string sector must not throw
    const safeAddr = addressFromView(
      spec,
      null as unknown as WorldAddress,
      null as unknown as {
        pos: { ts0: number; s: number; u: number; h: number };
        look: [number, number];
        timeS: number;
      },
    );
    expect(safeAddr.ring).toBe('');
    expect(safeAddr.overrides).toEqual({});
    expect(safeAddr.flags).toEqual([]);
    expect(safeAddr.look).toEqual([0, 0]);
    expect(placeFromAddress(spec, [] as unknown as WorldAddress)).toBeNull();
    expect(placeFromAddress([] as unknown as typeof spec, addr('/r/amber-hollow'))).toBeNull();
    expect(
      placeFromAddress(spec, {
        ...addr('/r/amber-hollow'),
        sector: 123 as unknown as string,
      }),
    ).toBeNull();
    expect(timeForT(null as unknown as typeof spec, { ts0: 0, s: 0, u: 0, h: 0 }, 0.5)).toBe(0);
    expect(tAt(null as unknown as typeof spec, { ts0: 0, s: 0, u: 0, h: 0 }, 100)).toBe(0);
    const builtFromBadInputs = buildRing(
      null as unknown as string,
      [] as unknown as WorldAddress['overrides'],
    );
    expect(builtFromBadInputs.spec.circumferenceM).toBeGreaterThan(0);
  });
});
