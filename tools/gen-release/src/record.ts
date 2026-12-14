// What a golden link must keep producing: the decoded address, its canonical form, the
// sector round trip, the ring it builds (ring key, which hashes the whole spec and seed),
// where it puts you, the game time for `?t=`, and a few worldgen samples there.
//
// The place comes from the game's own resolver, `placeFromAddress` in `@arcward/ringspec`
// (the app calls the same function with the same `decodeSector`). The ring is built with
// the options the app derives from the link (`ringBuildFor`, mirroring apps/web/src/app.ts:
// `?flags=class-atmosphere`, `?terrainVersion=`, and `?gen=<generator id>`).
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
import {
  CLASS_ATMOSPHERE_FLAG,
  parseTerrainVersionParam,
  placeFromAddress,
  type RingSpecOptions,
  ringKey,
  ringSpecFromName,
} from '@arcward/ringspec';
import {
  createWater,
  heightAt,
  loadAllWorldGenerators,
  provinceBlendAt,
  type RingContext,
  ringContext,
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
  /** The ring-building inputs the app derives from the link besides the address. */
  build: RingBuild | null;
  /** Where the link puts you (placeFromAddress); null when the sector is not on this ring. */
  place: { absS: number; u: number; look: [number, number]; altM: number | null } | null;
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

export interface RingBuild {
  overrides: RingOverrides;
  options: RingSpecOptions;
}

/**
 * What the app passes to `ringSpecFromName` for a link (apps/web/src/app.ts, boot step 3):
 * a letter-first `?gen=` names a world generator when no `generator=` override is given,
 * `?flags=class-atmosphere` turns on class atmospheres, and an explicit `?terrainVersion=2`
 * selects terrain version 2. (A fresh random ring with no path also gets version 2; golden
 * links always have a path, so that case does not arise here.)
 */
export function ringBuildFor(link: string, a: WorldAddress): RingBuild {
  const q = link.indexOf('?');
  const query = new URLSearchParams(q >= 0 ? link.slice(q + 1).split('#')[0] : '');
  const urlGen =
    a.overrides.generator === undefined &&
    typeof a.gen === 'string' &&
    /^[a-z][a-z0-9-]*$/i.test(a.gen)
      ? a.gen.toLowerCase()
      : undefined;
  const terrainVersion = parseTerrainVersionParam(query.get('terrainVersion') ?? undefined);
  const options: RingSpecOptions = {
    ...(a.flags.includes(CLASS_ATMOSPHERE_FLAG) && { classAtmosphere: true }),
    ...(terrainVersion === 2 && { terrainVersion: 2 as const }),
  };
  return {
    overrides: urlGen ? { ...a.overrides, generator: urlGen } : a.overrides,
    options,
  };
}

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

  private ring(a: WorldAddress, b: RingBuild): RingCache {
    const id = JSON.stringify([a.ring, b.overrides, b.options]);
    let c = this.rings.get(id);
    if (!c) {
      const { spec, corrected } = ringSpecFromName(
        a.ring,
        b.overrides,
        Object.keys(b.options).length > 0 ? b.options : undefined,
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
      build: null,
      place: null,
      timeS: null,
      samples: [],
    };
    if ('error' in parsed) return { ...empty, error: parsed.error };
    const a = parsed;
    const build = ringBuildFor(input, a);
    const c = this.ring(a, build);
    const out: GoldenLink = {
      ...empty,
      canonical: formatAddress(a),
      // A plain JSON copy, so the record compares equal to what the fixture file holds.
      address: JSON.parse(JSON.stringify(a)) as WorldAddress,
      sector: a.sector === undefined ? null : decodeSector(a.sector),
      ringKey: c.key,
      corrected: JSON.parse(JSON.stringify(c.corrected)) as RingOverrides,
      build: JSON.parse(JSON.stringify(build)) as RingBuild,
    };
    const p = placeFromAddress(c.spec, a, decodeSector);
    if (!p) return out;
    const place = {
      absS: r0(absS(p.pos)),
      u: r0(p.pos.u),
      look: [r0(p.look[0]), r0(p.look[1])] as [number, number],
      altM: p.altM === undefined ? null : r0(p.altM),
    };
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
 * Records every link at the current GEN_VERSION. Loads every world generator first: an
 * unloaded lazy generator would otherwise sample as `ring-v1` without saying so.
 */
export async function recordAll(links: readonly string[]): Promise<GoldenFixture> {
  await loadAllWorldGenerators();
  const rec = new GoldenRecorder();
  return {
    gen: GEN_VERSION,
    status: isDevVersion(GEN_VERSION) ? 'dev' : 'frozen',
    links: links.map((l) => rec.record(l)),
  };
}
