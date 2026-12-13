// Where the golden links fixtures live, and reading, writing and comparing them.
// One file per generator version: packages/address/src/golden/links-<gen>.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { GoldenFixture, GoldenLink } from './record.ts';

export const GOLDEN_DIR = fileURLToPath(
  new URL('../../../packages/address/src/golden/', import.meta.url),
);

const GEN_FILE = /^links-([a-z0-9][a-z0-9.-]*)\.json$/;

export function fixturePath(gen: string): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(gen)) throw new RangeError(`bad generator version: ${gen}`);
  return `${GOLDEN_DIR}links-${gen}.json`;
}

/** Generator versions that have a fixture, in file-name order. */
export function fixtureVersions(dir = GOLDEN_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => GEN_FILE.exec(f)?.[1])
    .filter((g): g is string => g !== undefined)
    .sort();
}

export function readFixture(gen: string): GoldenFixture | null {
  const p = fixturePath(gen);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8')) as GoldenFixture;
}

export function writeFixture(f: GoldenFixture): string {
  const p = fixturePath(f.gen);
  writeFileSync(p, `${JSON.stringify(f, null, 2)}\n`);
  return p;
}

/** Field-level differences between a recorded and a recomputed link, as readable lines. */
export function diffLink(want: GoldenLink, got: GoldenLink): string[] {
  const out: string[] = [];
  const walk = (path: string, a: unknown, b: unknown): void => {
    if (Object.is(a, b)) return;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) {
        walk(`${path}.${k}`, (a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
      }
      return;
    }
    out.push(`${path}: recorded ${JSON.stringify(a)}, now ${JSON.stringify(b)}`);
  };
  walk('', want, got);
  return out.map((l) => l.replace(/^\./, ''));
}

/** All differences between two fixtures, at most `limit` lines. */
export function diffFixture(want: GoldenFixture, got: GoldenFixture, limit = 40): string[] {
  const out: string[] = [];
  if (want.links.length !== got.links.length) {
    out.push(`link count: recorded ${want.links.length}, now ${got.links.length}`);
  }
  const n = Math.min(want.links.length, got.links.length);
  for (let k = 0; k < n && out.length < limit; k++) {
    const w = want.links[k] as GoldenLink;
    const g = got.links[k] as GoldenLink;
    for (const line of diffLink(w, g)) {
      if (out.length >= limit) break;
      out.push(`${w.link}  ${line}`);
    }
  }
  return out;
}
