import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type LightKind,
  type RingEnds,
  type RingOverrides,
  type WorldAddress,
} from '@arcward/core';
import { normaliseRingName } from './names.ts';
import { decodeSector } from './sector.ts';

const LIGHT_KINDS: readonly LightKind[] = ['squares', 'orbital', 'artificial'];
const RING_ENDS: readonly RingEnds[] = ['rim', 'caps'];
const MAX_CYLINDER_BANDS = 12;

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const GEN = /^[a-z0-9][a-z0-9.-]*$/;
const CLASS_NAME = /^[a-z][a-z0-9-]*$/;
const SECTOR_TOKEN = /^[a-z]+(?:-[a-z]+)*$/;
const FLAG = /^[a-z0-9-]+$/;
const DAY = /^(\d+(?:\.\d*)?|\.\d+)(s|m|h|d)?$/;
const UNIT_S = { s: 1, m: 60, h: 3600, d: 86400 } as const;
const MAX_ADDRESS_LENGTH = 8192;
const MAX_TOKEN_LENGTH = 64;
const MAX_FLAGS = 128;

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Rounds to `dp` decimal places; -0 becomes 0. */
function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f + 0;
}

/** Shortest decimal form with at most `dp` places, no exponent, no trailing zeros. */
function num(v: number, dp: number): string {
  const s = round(v, dp).toFixed(dp);
  return dp > 0 ? s.replace(/\.?0+$/, '') : s;
}

/** Largest magnitude accepted: keeps 3 decimals exact and `toFixed` free of exponents. */
const MAX_ABS = 1e12;

function parseNum(s: string | null | undefined): number | undefined {
  if (s == null || !NUMBER.test(s.trim())) return undefined;
  const v = Number(s);
  return Number.isFinite(v) && Math.abs(v) <= MAX_ABS ? v : undefined;
}

/** A value that is still positive once rounded, so it survives a round trip. */
function positive(v: number | undefined): number | undefined {
  return v !== undefined && v > 0 ? v : undefined;
}

/** Fraction of a day, rounded to 3 decimals and wrapped into [0, 1). */
function wrapT(t: number): number {
  return (((Math.round(t * 1000) % 1000) + 1000) % 1000) / 1000;
}

/** Heading in degrees, rounded to 0.1 and wrapped to [0, 360). */
function wrapHeading(h: number): number {
  return (((Math.round(h * 10) % 3600) + 3600) % 3600) / 10;
}

function oneOf<T extends string>(list: readonly T[], s: unknown): T | undefined {
  return typeof s === 'string' && (list as readonly string[]).includes(s) ? (s as T) : undefined;
}

function className(s: unknown): string | undefined {
  return typeof s === 'string' && s.length <= MAX_TOKEN_LENGTH && CLASS_NAME.test(s)
    ? s
    : undefined;
}

function normaliseGen(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const gen = s.trim().toLowerCase();
  return gen && gen.length <= MAX_TOKEN_LENGTH && GEN.test(gen) ? gen : undefined;
}

function normaliseFlags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const valid = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const f = item.trim().toLowerCase();
    if (f.length <= MAX_TOKEN_LENGTH && FLAG.test(f)) {
      valid.add(f);
      if (valid.size >= MAX_FLAGS) break;
    }
  }
  return [...valid].sort();
}

/** Day length like `6h`, `3d`, `90m`, `45s`; a bare number means hours. Whole seconds. */
function parseDay(s: string | null): number | undefined {
  const m = s === null ? null : DAY.exec(s.trim().toLowerCase());
  if (!m) return undefined;
  const unit = (m[2] ?? 'h') as keyof typeof UNIT_S;
  const v = Math.round(Number(m[1]) * UNIT_S[unit]);
  return Number.isFinite(v) && v > 0 && v <= MAX_ABS ? v : undefined;
}

/**
 * Parses `bands` override: `1` (continuous land, default) or an even integer in `[2, MAX_CYLINDER_BANDS]`
 * (alternating land and window strips). Invalid or out-of-range values return `undefined`.
 */
function parseBands(s: string | null): number | undefined {
  const n = parseNum(s);
  if (
    n === undefined ||
    !Number.isInteger(n) ||
    n < 1 ||
    (n > 1 && (n % 2 !== 0 || n > MAX_CYLINDER_BANDS))
  ) {
    return undefined;
  }
  return n;
}

/** The largest unit that divides the day length exactly. */
function formatDay(s: number): string {
  const v = Math.round(s);
  for (const unit of ['d', 'h', 'm'] as const) {
    if (v % UNIT_S[unit] === 0) return `${v / UNIT_S[unit]}${unit}`;
  }
  return `${v}s`;
}

function decodeSegment(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/**
 * Parses `/r/<ring>[/<sector>[/<x>,<y>]][?query]` (untouched generated ring, 07) or
 * `/w/<ring>[/<sector>[/<x>,<y>]][?query]` (canonical shared world, decision
 * `2026-12-08-shared-world-address`). A full URL is accepted too; its origin and fragment
 * are ignored. The ring name is normalised and the sector checked.
 *
 * Structural problems (no ring, unknown path, a sector that fails its check, a bad
 * position) are errors. A bad or out-of-range optional parameter is dropped instead, so a
 * link with one damaged extra still opens the place; unknown parameters are ignored.
 */
export function parseAddress(pathAndQuery: string): WorldAddress | { error: string } {
  if (typeof pathAndQuery !== 'string') {
    return { error: 'not a ring address: expected /r/<ring> or /w/<ring>' };
  }
  let input = pathAndQuery.trim();
  if (input.length > MAX_ADDRESS_LENGTH) {
    return { error: 'address is too long' };
  }
  if (hasControlChars(input)) {
    return { error: 'not a ring address: invalid control characters' };
  }
  const origin = /^https?:\/\/[^/?#]+/i.exec(input);
  if (origin) input = input.slice(origin[0].length);
  else {
    const protoRel = /^\/\/[^/?#]+(?=\/[rw](?:\/|$))/i.exec(input);
    if (protoRel) input = input.slice(protoRel[0].length);
  }
  const hash = input.indexOf('#');
  if (hash >= 0) input = input.slice(0, hash);
  const q = input.indexOf('?');
  const path = q >= 0 ? input.slice(0, q) : input;
  const query = new URLSearchParams(q >= 0 ? input.slice(q + 1) : '');

  // Only the slashes at either end are optional; an empty segment inside the path is an
  // error, so `/r//tavu-mirel` does not open the ring `tavu-mirel`.
  const segs = path.replace(/^\/+|\/+$/g, '').split('/');
  const shared = segs[0] === 'w';
  if (segs[0] !== 'r' && !shared) {
    return { error: 'not a ring address: expected /r/<ring> or /w/<ring>' };
  }
  if (segs.includes('')) return { error: 'empty path segment' };
  if (segs.length > 4) return { error: 'too many path segments' };

  const rawRing = decodeSegment(segs[1] ?? '');
  if (rawRing !== null && hasControlChars(rawRing)) {
    return { error: 'not a ring address: invalid control characters' };
  }
  const ring = rawRing === null ? '' : normaliseRingName(rawRing);
  if (ring === '') return { error: 'missing ring name' };

  const a: WorldAddress = shared
    ? { ring, shared: true, overrides: {}, flags: [] }
    : { ring, overrides: {}, flags: [] };

  if (segs[2] !== undefined) {
    const rawSector = decodeSegment(segs[2]);
    if (rawSector !== null && hasControlChars(rawSector)) {
      return { error: 'not a ring address: invalid control characters' };
    }
    const sector = (rawSector ?? '').trim().toLowerCase();
    if (decodeSector(sector) === null) return { error: `unknown sector: ${sector}` };
    a.sector = sector;
  }
  if (segs[3] !== undefined) {
    const rawXY = decodeSegment(segs[3]);
    if (rawXY !== null && hasControlChars(rawXY)) {
      return { error: 'not a ring address: invalid control characters' };
    }
    const xy = (rawXY ?? '').split(',');
    const x = parseNum(xy[0]);
    const y = parseNum(xy[1]);
    if (xy.length !== 2 || x === undefined || y === undefined) {
      return { error: `bad position: ${segs[3]}; expected <x>,<y> in km` };
    }
    a.x = round(x, 3);
    a.y = round(y, 3);
  }

  const t = parseNum(query.get('t'));
  if (t !== undefined && t >= 0 && t <= 1) a.t = wrapT(t);
  const look = query.get('look')?.split(',');
  if (look?.length === 2) {
    const h = parseNum(look[0]);
    const p = parseNum(look[1]);
    if (h !== undefined && p !== undefined && p >= -90 && p <= 90) {
      a.look = [wrapHeading(h), round(p, 1)];
    }
  }
  const alt = parseNum(query.get('alt'));
  if (alt !== undefined && alt >= 0) a.alt = round(alt, 1);
  const gen = normaliseGen(query.get('gen'));
  if (gen) a.gen = gen;

  const o: RingOverrides = a.overrides;
  const ringClass = className(query.get('class'));
  if (ringClass) o.ringClass = ringClass;
  const radius = parseNum(query.get('radius'));
  const radiusM = positive(radius === undefined ? undefined : Math.round(radius * 1000));
  if (radiusM !== undefined) o.radiusM = radiusM;
  const width = parseNum(query.get('width'));
  const widthM = positive(width === undefined ? undefined : Math.round(width * 1000));
  if (widthM !== undefined) o.widthM = widthM;
  const light = oneOf(LIGHT_KINDS, query.get('light'));
  if (light) o.light = light;
  const day = parseDay(query.get('day'));
  if (day !== undefined) o.dayLengthS = day;
  const g = parseNum(query.get('g'));
  const gravityG = positive(g === undefined ? undefined : round(g, 3));
  if (gravityG !== undefined) o.gravityG = gravityG;
  const ocean = parseNum(query.get('ocean'));
  if (ocean !== undefined && ocean >= 0 && ocean <= 1) o.oceanFraction = round(ocean, 3);
  const star = className(query.get('star'));
  if (star) o.starClass = star;
  const ends = oneOf(RING_ENDS, query.get('ends'));
  if (ends && ends !== DEFAULT_RING_ENDS) o.ends = ends;
  const bands = parseBands(query.get('bands'));
  if (bands !== undefined && bands !== DEFAULT_RING_BANDS) o.bands = bands;
  const generator = className(query.get('generator'));
  // On a closed cylinder an omitted generator means the cylinder default from its strips, so an
  // explicit `ring-v1` is kept there (task ringspec-capped-link-defaults).
  if (generator && (generator !== DEFAULT_WORLD_GENERATOR || o.ends === 'caps')) {
    o.generator = generator;
  }

  const flagTokens: string[] = [];
  for (const rawParam of query.getAll('flags')) {
    let start = 0;
    while (start <= rawParam.length && flagTokens.length < MAX_FLAGS * 4) {
      const comma = rawParam.indexOf(',', start);
      const token = comma === -1 ? rawParam.slice(start) : rawParam.slice(start, comma);
      if (token !== '') flagTokens.push(token);
      if (comma === -1) break;
      start = comma + 1;
    }
    if (flagTokens.length >= MAX_FLAGS * 4) break;
  }
  a.flags = normaliseFlags(flagTokens);
  return a;
}

/** Formats a positive finite override after optional scaling, omitting <= 0 or > MAX_ABS values. */
function formatPositiveOverride(v: number | undefined, dp: number, scale = 1): string | null {
  if (v === undefined || !Number.isFinite(v)) return null;
  const r = round(v / scale, dp);
  if (!Number.isFinite(r) || r <= 0 || r > MAX_ABS) return null;
  const s = r.toFixed(dp);
  return dp > 0 ? s.replace(/\.?0+$/, '') : s;
}

/**
 * The canonical link for an address: path, then only the parameters that are present, in
 * the fixed order t, look, alt, gen, then overrides (class, radius, width, light, day, g,
 * ocean, star, ends, bands, generator), then flags (sorted). Leaving a field out is how a
 * caller says "default": for example the app shell omits `gen` when it is the latest
 * version, and `ends: 'rim'` / `bands: 1` / `generator: 'ring-v1'` are omitted when equal
 * to their defaults.
 */
export function formatAddress(a: WorldAddress): string {
  if (!a || typeof a !== 'object' || Array.isArray(a)) {
    throw new RangeError('formatAddress: address must be an object');
  }
  const ownRing = ownProp(a, 'ring');
  const ring = typeof ownRing === 'string' ? normaliseRingName(ownRing) : '';
  if (ring === '') {
    throw new RangeError('formatAddress: invalid or empty ring name');
  }
  const prefix = ownProp(a, 'shared') === true ? 'w' : 'r';
  let path = `/${prefix}/${encodeURIComponent(ring)}`;
  const ownSector = ownProp(a, 'sector');
  const rawSector = typeof ownSector === 'string' ? ownSector.trim().toLowerCase() : undefined;
  const sector =
    rawSector && rawSector.length <= MAX_TOKEN_LENGTH && SECTOR_TOKEN.test(rawSector)
      ? rawSector
      : undefined;
  if (sector) {
    path += `/${sector}`;
    const ownX = ownProp(a, 'x');
    const ownY = ownProp(a, 'y');
    if (
      typeof ownX === 'number' &&
      typeof ownY === 'number' &&
      Number.isFinite(ownX) &&
      Number.isFinite(ownY) &&
      Math.abs(ownX) <= MAX_ABS &&
      Math.abs(ownY) <= MAX_ABS
    ) {
      path += `/${num(ownX, 3)},${num(ownY, 3)}`;
    }
  }

  const q: string[] = [];
  const ownT = ownProp(a, 't');
  if (typeof ownT === 'number' && Number.isFinite(ownT) && Math.abs(ownT) <= MAX_ABS) {
    q.push(`t=${num(wrapT(ownT), 3)}`);
  }
  const ownLook = ownProp(a, 'look');
  if (
    Array.isArray(ownLook) &&
    ownLook.length === 2 &&
    typeof ownLook[0] === 'number' &&
    Number.isFinite(ownLook[0]) &&
    Math.abs(ownLook[0]) <= MAX_ABS &&
    typeof ownLook[1] === 'number' &&
    Number.isFinite(ownLook[1])
  ) {
    const pitch = Math.min(90, Math.max(-90, ownLook[1]));
    q.push(`look=${num(wrapHeading(ownLook[0]), 1)},${num(pitch, 1)}`);
  }
  const ownAlt = ownProp(a, 'alt');
  if (typeof ownAlt === 'number' && Number.isFinite(ownAlt) && ownAlt >= 0 && ownAlt <= MAX_ABS) {
    q.push(`alt=${num(ownAlt, 1)}`);
  }
  const gen = normaliseGen(ownProp(a, 'gen'));
  if (gen) q.push(`gen=${gen}`);
  const ownOverrides = ownProp(a, 'overrides');
  const o: RingOverrides =
    ownOverrides && typeof ownOverrides === 'object' && !Array.isArray(ownOverrides)
      ? ownOverrides
      : {};
  const ringClass = className(ownProp(o, 'ringClass') ?? null);
  if (ringClass) q.push(`class=${ringClass}`);
  const radiusStr = formatPositiveOverride(ownProp(o, 'radiusM'), 3, 1000);
  if (radiusStr !== null) q.push(`radius=${radiusStr}`);
  const widthStr = formatPositiveOverride(ownProp(o, 'widthM'), 3, 1000);
  if (widthStr !== null) q.push(`width=${widthStr}`);
  const light = oneOf(LIGHT_KINDS, ownProp(o, 'light') ?? null);
  if (light) q.push(`light=${light}`);
  const ownDayLengthS = ownProp(o, 'dayLengthS');
  if (typeof ownDayLengthS === 'number' && Number.isFinite(ownDayLengthS)) {
    const dayS = Math.round(ownDayLengthS);
    if (dayS > 0 && dayS <= MAX_ABS) q.push(`day=${formatDay(dayS)}`);
  }
  const gravityStr = formatPositiveOverride(ownProp(o, 'gravityG'), 3);
  if (gravityStr !== null) q.push(`g=${gravityStr}`);
  const ownOcean = ownProp(o, 'oceanFraction');
  if (typeof ownOcean === 'number' && Number.isFinite(ownOcean) && ownOcean >= 0 && ownOcean <= 1) {
    q.push(`ocean=${num(ownOcean, 3)}`);
  }
  const starClass = className(ownProp(o, 'starClass') ?? null);
  if (starClass) q.push(`star=${starClass}`);
  const ends = oneOf(RING_ENDS, ownProp(o, 'ends') ?? null);
  if (ends && ends !== DEFAULT_RING_ENDS) q.push(`ends=${ends}`);
  const ownBands = ownProp(o, 'bands');
  if (
    typeof ownBands === 'number' &&
    Number.isInteger(ownBands) &&
    ownBands >= 2 &&
    ownBands <= MAX_CYLINDER_BANDS &&
    ownBands % 2 === 0
  ) {
    q.push(`bands=${ownBands}`);
  }
  const generator = className(ownProp(o, 'generator') ?? null);
  if (generator && (generator !== DEFAULT_WORLD_GENERATOR || ends === 'caps')) {
    q.push(`generator=${generator}`);
  }
  const flags = normaliseFlags(ownProp(a, 'flags'));
  if (flags.length > 0) q.push(`flags=${flags.join(',')}`);

  return q.length > 0 ? `${path}?${q.join('&')}` : path;
}

/** Returns `true` when `a` addresses a ring's canonical shared world (`/w/`). */
export function isSharedAddress(a: WorldAddress | null | undefined): boolean {
  return Boolean(a && typeof a === 'object' && !Array.isArray(a) && ownProp(a, 'shared') === true);
}

/** Returns a shallow copy of `a` addressing the ring's canonical shared world (`/w/`). */
export function toSharedAddress(a: WorldAddress): WorldAddress {
  if (!a || typeof a !== 'object' || Array.isArray(a)) {
    throw new RangeError('toSharedAddress: address must be an object');
  }
  return { ...a, shared: true };
}

/**
 * Returns a shallow copy of `a` addressing the untouched generated ring (`/r/`),
 * omitting `shared` so the object matches canonical `parseAddress('/r/...')` output.
 */
export function toUntouchedAddress(a: WorldAddress): WorldAddress {
  if (!a || typeof a !== 'object' || Array.isArray(a)) {
    throw new RangeError('toUntouchedAddress: address must be an object');
  }
  const { shared: _shared, ...rest } = a;
  return rest;
}

/** Switches an address between untouched (`/r/`) and shared-world (`/w/`) at the same spot. */
export function toggleSharedAddress(a: WorldAddress): WorldAddress {
  if (!a || typeof a !== 'object' || Array.isArray(a)) {
    throw new RangeError('toggleSharedAddress: address must be an object');
  }
  return isSharedAddress(a) ? toUntouchedAddress(a) : toSharedAddress(a);
}
