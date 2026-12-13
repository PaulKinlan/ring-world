// What a golden link must keep producing: the decoded address, its canonical form, the
// sector round trip, the ring it builds (ring key, which hashes the whole spec and seed),
// where it puts you, the game time for `?t=`, and a few worldgen samples there.
//
// The place follows the accepted sector geometry (decision 2026-12-08-sector-grid-geometry)
// through worldgen's `sectorBoundsFor`, the same arithmetic as `placeFromAddress` in
// apps/web/src/world.ts (which a tool cannot import; see the log for the follow-up issue).
import { decodeSector, formatAddress, parseAddress } from '@arcward/address';
import {
  absS,
  fromAbsS,
  GEN_VERSION,
  type RingOverrides,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { CLASS_ATMOSPHERE_FLAG, ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  createWater,
  heightAt,
  provinceBlendAt,
  type RingContext,
  ringContext,
  sectorBoundsFor,
} from '@arcward/worldgen';

/** Offsets (metres along, across) from the place at which worldgen is sampled. */
export const SAMPLE_OFFSETS_M: readonly (readonly [number, number])[] = [
  [0, 0],
  [500, 0],
  [0, -500],
];

export interface GoldenSample {
  /** Absolute metres along the ring, wrapped into [0, C). */
  absS: number;
  /** Metres across from the centre line. */
  u: number;
  /** Full-detail ground height, metres. */
  heightM: number;
  /** Dominant province: style index, cell along, cell across. */
  province: [number, number, number];
  /** Water kind and surface height (null when dry). */
  water: [string, number | null];
}

export interface GoldenLink {
  /** The link as pasted. */
  link: string;
  /** null when the link does not parse; then nothing else is recorded. */
  error: string | null;
  /** formatAddress(parseAddress(link)). */
  canonical: string | null;
  address: WorldAddress | null;
  /** decodeSector of the address's sector. */
  sector: [number, number] | null;
  /** ringKey of the built spec: generator, seed and a hash of every built value. */
  ringKey: string | null;
  /** The overrides as built, which the address bar shows. */
  corrected: RingOverrides | null;
  /** Where the link puts you; null when the sector is not on this ring. */
  place: { absS: number; u: number } | null;
  /** Game time for `?t=` at the place (light's day clock). */
  timeS: number | null;
  samples: GoldenSample[];
}

export interface GoldenFixture {
  /** GEN_VERSION the fixture was recorded with. */
  gen: string;
  /** `dev`: refreshed by `pnpm gen-release snapshot`. `frozen`: never rewritten. */
  status: 'dev' | 'frozen';
  links: GoldenLink[];
}

export const isDevVersion = (gen: string): boolean => gen.endsWith('-dev');

const r0 = (v: number): number => (v === 0 ? 0 : v);

interface RingCache {
  spec: RingSpec;
  corrected: RingOverrides;
  key: string;
  ctx: RingContext | null;
  water: ReturnType<typeof createWater> | null;
}

/** Builds records, sharing the ring context between links to the same ring. */
export class GoldenRecorder {
  private readonly rings = new Map<string, RingCache>();

  private ring(a: WorldAddress): RingCache {
    const atmosphere = a.flags.includes(CLASS_ATMOSPHERE_FLAG);
    const id = JSON.stringify([a.ring, a.overrides, atmosphere]);
    let c = this.rings.get(id);
    if (!c) {
      const { spec, corrected } = ringSpecFromName(
        a.ring,
        a.overrides,
        atmosphere ? { classAtmosphere: true } : undefined,
      );
      c = { spec, corrected, key: ringKey(spec), ctx: null, water: null };
      this.rings.set(id, c);
    }
    return c;
  }

  private context(c: RingCache): { ctx: RingContext; water: ReturnType<typeof createWater> } {
    if (!c.ctx || !c.water) {
      c.ctx = ringContext(c.spec);
      c.water = createWater(c.ctx);
    }
    return { ctx: c.ctx, water: c.water };
  }

  record(input: string): GoldenLink {
    const parsed = parseAddress(input);
    const empty: GoldenLink = {
      link: input,
      error: null,
      canonical: null,
      address: null,
      sector: null,
      ringKey: null,
      corrected: null,
      place: null,
      timeS: null,
      samples: [],
    };
    if ('error' in parsed) return { ...empty, error: parsed.error };
    const a = parsed;
    const c = this.ring(a);
    const out: GoldenLink = {
      ...empty,
      canonical: formatAddress(a),
      // A plain JSON copy, so the record compares equal to what the fixture file holds.
      address: JSON.parse(JSON.stringify(a)) as WorldAddress,
      sector: a.sector === undefined ? null : decodeSector(a.sector),
      ringKey: c.key,
      corrected: JSON.parse(JSON.stringify(c.corrected)) as RingOverrides,
    };
    const place = placeOf(c.spec, a, out.sector);
    if (!place) return out;
    out.place = place;
    if (a.t !== undefined) out.timeS = r0(timeForDayFraction(c.spec, place.absS, a.t));
    const { ctx, water } = this.context(c);
    const C = c.spec.circumferenceM;
    const halfW = c.spec.widthM / 2;
    for (const [ds, du] of SAMPLE_OFFSETS_M) {
      const pos = fromAbsS(place.absS + ds, C, Math.min(Math.max(place.u + du, -halfW), halfW));
      const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
      const w = water.waterAt(pos.ts0, pos.s, pos.u);
      out.samples.push({
        absS: r0(absS(pos)),
        u: r0(pos.u),
        heightM: r0(heightAt(ctx, pos.ts0, pos.s, pos.u)),
        province: [blend.dominantIndex, r0(blend.cellS), r0(blend.cellU)],
        water: [w.kind, w.kind === 'none' || !Number.isFinite(w.surfaceM) ? null : r0(w.surfaceM)],
      });
    }
    return out;
  }
}

/**
 * Where an address puts you, as `placeFromAddress` does: no sector is the start of the ring
 * on the centre line; a sector is its centre plus the `x,y` offset in kilometres, clamped
 * to the rims. null when the sector is not on this ring.
 */
export function placeOf(
  spec: RingSpec,
  a: WorldAddress,
  ij: [number, number] | null,
): { absS: number; u: number } | null {
  const C = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  if (a.sector === undefined) return { absS: 0, u: 0 };
  if (!ij) return null;
  let b: ReturnType<typeof sectorBoundsFor>;
  try {
    b = sectorBoundsFor(spec, ij[0], ij[1]);
  } catch {
    return null;
  }
  const along = (b.sStart + b.sEnd) / 2 + (a.x ?? 0) * 1000;
  const u = (b.uStart + b.uEnd) / 2 + (a.y ?? 0) * 1000;
  const pos = fromAbsS(along, C, Math.min(Math.max(u, -halfW), halfW));
  return { absS: r0(absS(pos)), u: r0(pos.u) };
}

/** Records every link at the current GEN_VERSION. */
export function recordAll(links: readonly string[]): GoldenFixture {
  const rec = new GoldenRecorder();
  return {
    gen: GEN_VERSION,
    status: isDevVersion(GEN_VERSION) ? 'dev' : 'frozen',
    links: links.map((l) => rec.record(l)),
  };
}
