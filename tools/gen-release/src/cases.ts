// The golden links: about 200 world addresses that must keep opening the same place for as
// long as their generator version exists (07 "Keeping links working", decision 0008).
//
// The list is built deterministically from fixed names and a seeded generator, so it is the
// same on every machine. Once a generator version is released its fixture keeps its own copy
// of the links, so changing this file never changes what a released version must reproduce;
// it only changes what the next snapshot of the development version records.
import {
  decodeSector,
  encodeSector,
  formatAddress,
  parseAddress,
  randomRingName,
  SECTOR_I_LIMIT,
  SECTOR_J_LIMIT,
  SECTOR_J_MIN,
} from '@arcward/address';
import type { RingOverrides } from '@arcward/core';
import {
  CLASS_ATMOSPHERE_FLAG,
  cylinderPresets,
  ringSpecFromName,
  sectorCounts,
  sectorSizeM,
} from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { listWorldGeneratorMeta } from '@arcward/worldgen';
import { ringBuildFor } from './record.ts';

/** Every ring class in content today. A new class must be added here (a test checks). */
export const GOLDEN_RING_CLASSES = ['great', 'orbital', 'small', 'bishop', 'tuned'] as const;

/** `?t=` values that exercise the wrap and the ends of the day. */
const T_VALUES = [0, 0.125, 0.25, 0.5, 0.75, 0.999] as const;

/** Sector counts from the game's own `sectorCounts`, on the ring the link builds. */
function sectorGrid(
  name: string,
  query: Record<string, string>,
): { along: number; maxAbsJ: number; sizeM: number } {
  const raw = link(name, {}, query);
  const parsed = parseAddress(raw);
  if ('error' in parsed) throw new RangeError(`golden case does not parse: ${parsed.error}`);
  const b = ringBuildFor(raw, parsed);
  const { spec } = ringSpecFromName(name, b.overrides, b.options);
  return { ...sectorCounts(spec), sizeM: sectorSizeM(spec) };
}

function km(rng: Pcg32, halfKm: number): number {
  // Up to three decimals (one metre), signed, inside +-halfKm.
  return Math.round((rng.nextFloat() * 2 - 1) * halfKm * 1000) / 1000;
}

function link(
  ring: string,
  parts: { sector?: string; x?: number; y?: number; shared?: boolean },
  query: Record<string, string> = {},
): string {
  const path = `/${parts.shared ? 'w' : 'r'}/${ring}${parts.sector ? `/${parts.sector}` : ''}${
    parts.sector && parts.x !== undefined && parts.y !== undefined ? `/${parts.x},${parts.y}` : ''
  }`;
  const q = new URLSearchParams(query).toString();
  return q ? `${path}?${q}` : path;
}

/** The sector name with one letter changed so that its typo check fails. */
function typoOf(sector: string): string {
  for (let k = sector.length - 1; k >= 0; k--) {
    for (const c of 'aeiou') {
      if (sector[k] === c || !'aeiou'.includes(sector[k] as string)) continue;
      const t = `${sector.slice(0, k)}${c}${sector.slice(k + 1)}`;
      if (decodeSector(t) === null) return t;
    }
  }
  throw new RangeError(`no failing typo for ${sector}`);
}

/** A preset's overrides as the query string `formatAddress` writes for them. */
function presetQuery(name: string, preset: RingOverrides): Record<string, string> {
  const canonical = formatAddress({ ring: name, overrides: preset, flags: [] });
  const q = canonical.indexOf('?');
  return Object.fromEntries(new URLSearchParams(q >= 0 ? canonical.slice(q + 1) : ''));
}

function namesFor(label: string, count: number): string[] {
  const rng = new Pcg32(seedFromName(`gen-release-golden-${label}`));
  const out: string[] = [];
  while (out.length < count) {
    const n = randomRingName(() => rng.nextFloat());
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** Links for one ring with explicit query parameters: ends of the grid, centre, offsets, times. */
function ringLinks(name: string, query: Record<string, string>, rng: Pcg32): string[] {
  const g = sectorGrid(name, query);
  const halfKm = g.sizeM / 2000;
  const out: string[] = [link(name, {}, query)];
  out.push(link(name, { sector: encodeSector(0, 0) }, query));
  // Last sector along the ring, near its far end (the cut-short band, 07).
  const last = Math.max(0, g.along - 1);
  out.push(
    link(
      name,
      { sector: encodeSector(last, 0), x: km(rng, halfKm * 0.9), y: km(rng, halfKm * 0.5) },
      query,
    ),
  );
  // Both rims (or the only band on a ring narrower than a sector).
  const i1 = Math.floor(rng.nextFloat() * g.along);
  out.push(
    link(
      name,
      { sector: encodeSector(i1, g.maxAbsJ), x: km(rng, halfKm), y: km(rng, halfKm * 0.4) },
      query,
    ),
  );
  const i2 = Math.floor(rng.nextFloat() * g.along);
  out.push(
    link(
      name,
      { sector: encodeSector(i2, -g.maxAbsJ), x: km(rng, halfKm), y: km(rng, halfKm * 0.4) },
      { ...query, t: String(T_VALUES[i2 % T_VALUES.length]) },
    ),
  );
  // A sector in the middle, with a time and a view.
  const i3 = Math.floor(rng.nextFloat() * g.along);
  const j3 = g.maxAbsJ > 0 ? Math.floor(rng.nextFloat() * (2 * g.maxAbsJ + 1)) - g.maxAbsJ : 0;
  out.push(
    link(
      name,
      { sector: encodeSector(i3, j3), x: km(rng, halfKm), y: km(rng, halfKm * 0.4) },
      {
        ...query,
        t: String(T_VALUES[i3 % T_VALUES.length]),
        look: `${Math.round(rng.nextFloat() * 3600) / 10},${Math.round(rng.nextFloat() * 60 - 30)}`,
      },
    ),
  );
  return out;
}

/**
 * The golden links, in a fixed order. Each is an input link exactly as a person might paste
 * it; the fixture records its canonical form next to it.
 */
export function goldenLinks(): string[] {
  const rng = new Pcg32(seedFromName('gen-release-golden-positions'));
  const out: string[] = [];

  // 1. Every ring class, three rings each, six links per ring.
  for (const c of GOLDEN_RING_CLASSES) {
    for (const name of namesFor(`class-${c}`, 3)) out.push(...ringLinks(name, { class: c }, rng));
  }

  // 2. Rings whose class comes from the name alone (the common case for a typed name).
  for (const name of [...namesFor('name-only', 8), '42', 'amber-hollow', 'pauls-first-ring']) {
    out.push(link(name, {}));
    const g = sectorGrid(name, {});
    const i = Math.floor(rng.nextFloat() * g.along);
    out.push(
      link(
        name,
        { sector: encodeSector(i, 0), x: km(rng, g.sizeM / 2000), y: km(rng, g.sizeM / 4000) },
        { t: String(T_VALUES[i % T_VALUES.length]) },
      ),
    );
  }

  // 3. O'Neill cylinders and the topopolis as the game builds them: the ringspec presets,
  //    which carry their generator (`generator=`, #5971), closed ends and window bands.
  for (const [k, preset] of Object.entries(cylinderPresets)) {
    for (const name of namesFor(`cylinder-${k}`, 2)) {
      out.push(...ringLinks(name, presetQuery(name, preset), rng).slice(0, 5));
    }
  }
  //    Closed ends with no generator named (the cylinder default from the strips, task
  //    ringspec-capped-link-defaults), and a bare `ends=caps`.
  for (const name of namesFor('caps-default', 1)) {
    out.push(...ringLinks(name, { class: 'bishop', ends: 'caps', bands: '2' }, rng).slice(0, 3));
    out.push(...ringLinks(`${name}-bare`, { ends: 'caps' }, rng).slice(0, 2));
  }

  // 3b. Every world generator, on one ring each (caps-only ones are covered by the presets).
  for (const g of [...listWorldGeneratorMeta()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!g.supportsEnds.includes('rim') || g.id === 'ring-v1') continue;
    const name = namesFor(`generator-${g.id}`, 1)[0] as string;
    const query = { generator: g.id };
    const grid = sectorGrid(name, query);
    const i = Math.floor(rng.nextFloat() * grid.along);
    out.push(
      link(name, {}, query),
      link(
        name,
        {
          sector: encodeSector(i, 0),
          x: km(rng, grid.sizeM / 2000),
          y: km(rng, grid.sizeM / 4000),
        },
        { ...query, t: String(T_VALUES[i % T_VALUES.length]) },
      ),
    );
  }
  //    The default generator named explicitly (canonical form drops it), the generator given
  //    as `?gen=<id>` (the app's older form), and both terrain versions.
  out.push(
    '/r/amber-hollow?generator=ring-v1',
    `/r/amber-hollow/${encodeSector(1, 0)}/2,1?generator=ring-v1&t=0.25`,
    '/r/amber-hollow?gen=archipelago-v1',
    `/r/amber-hollow/${encodeSector(1, 0)}/2,1?gen=archipelago-v1`,
    '/r/amber-hollow?terrainVersion=1',
    '/r/amber-hollow?terrainVersion=2',
    `/r/amber-hollow/${encodeSector(1, 0)}/2,1?terrainVersion=2&t=0.25`,
  );

  // 3c. Positions exactly on sector edges and rims: the far edge along, both rims, and past
  //     a rim (clamped), on a great ring and a closed cylinder.
  for (const [name, query] of [
    ['edge-walker', { class: 'great' }],
    ['edge-walker', presetQuery('edge-walker', cylinderPresets.closedCylinder)],
  ] as [string, Record<string, string>][]) {
    const grid = sectorGrid(name, query);
    const half = Math.round(grid.sizeM / 2) / 1000;
    out.push(
      link(name, { sector: encodeSector(0, 0), x: half, y: 0 }, query),
      link(name, { sector: encodeSector(0, 0), x: -half, y: 0 }, query),
      link(name, { sector: encodeSector(grid.along - 1, grid.maxAbsJ), x: half, y: half }, query),
      link(
        name,
        { sector: encodeSector(0, -grid.maxAbsJ), x: 0, y: Math.round(-half * 3000) / 1000 },
        query,
      ),
    );
  }

  // 4. Overrides: each configurable property alone, then a few together.
  const ov = namesFor('overrides', 12);
  const single: Record<string, string>[] = [
    { light: 'squares' },
    { light: 'orbital' },
    { light: 'artificial' },
    { day: '6h' },
    { day: '3d' },
    { g: '0.6' },
    { ocean: '0' },
    { ocean: '0.85' },
    { star: 'red' },
    { star: 'binary' },
    { radius: '1500', width: '400' },
    { class: 'great', light: 'squares', day: '30h', ocean: '0.6', star: 'orange' },
  ];
  for (const [k, query] of single.entries()) {
    const name = ov[k] as string;
    out.push(link(name, {}, query));
    const g = sectorGrid(name, query);
    out.push(
      link(
        name,
        { sector: encodeSector(Math.floor(g.along / 2), 0), x: 0.5, y: -0.25 },
        { ...query, t: '0.5' },
      ),
    );
  }

  // 5. Sector names at the edges of the word encoding (decision 2026-12-08-sector-word-encoding).
  //    Most do not exist on any ring; their names and checks must still round-trip.
  const edges: [number, number][] = [
    [0, SECTOR_J_MIN],
    [0, SECTOR_J_LIMIT - 1],
    [SECTOR_I_LIMIT - 1, 0],
    [SECTOR_I_LIMIT - 1, SECTOR_J_MIN],
    [SECTOR_I_LIMIT - 1, SECTOR_J_LIMIT - 1],
    [1, -1],
    [65_535, 1],
    [65_536, -2],
  ];
  for (const [i, j] of edges) {
    out.push(link('edge-of-the-words', { sector: encodeSector(i, j) }, { class: 'great' }));
  }

  // 6. Times of day at one place, including 1 (wraps to 0) and over-precise values.
  for (const t of ['0', '0.001', '0.4996', '0.5', '0.9994', '0.9995', '1']) {
    out.push(link('amber-hollow', { sector: encodeSector(0, 0), x: 1.234, y: -0.5 }, { t }));
  }

  // 7. Forms people paste: shared worlds, full URLs, spaces and capitals, extra slashes,
  //    unknown and damaged parameters, flags, an explicit gen.
  out.push(
    link('amber-hollow', { shared: true }),
    link('amber-hollow', { sector: encodeSector(3, 0), x: -12.5, y: 0.25, shared: true }),
    'https://arcward.app/r/amber-hollow/tavu-mirel/4821.3,-112.8?t=0.82',
    '/r/Amber%20Hollow/',
    `/r/AMBER-HOLLOW/${encodeSector(2, 0).toUpperCase()}/1.0001,-2.9999`,
    '/r/amber-hollow?t=2&look=400,95&alt=-3&ocean=7',
    '/r/amber-hollow?class=nonsense&unknown=1',
    `/r/amber-hollow/${encodeSector(1, 0)}/0,0?alt=1200&look=270,15`,
    '/r/amber-hollow?gen=1-dev',
    // Links that must keep failing: a sector whose typo check fails, and one that is not a word.
    `/r/amber-hollow/${typoOf(encodeSector(5, 0))}`,
    '/r/amber-hollow/not-a-sector-at-all',
    `/r/amber-hollow?flags=${CLASS_ATMOSPHERE_FLAG}`,
    `/r/amber-hollow/${encodeSector(4, 0)}/3,1?flags=${CLASS_ATMOSPHERE_FLAG},zzz&t=0.3`,
  );

  return out;
}
