// Golden links, address half (task launch-generator-freeze-prep, 07 "Keeping links working").
// Every fixture here records, per link, what the address package must keep producing: the
// parse (or its error), the canonical link, and the sector round trip. The ring, place and
// worldgen half of the same fixture is checked by tools/gen-release, which can import
// worldgen. Fixtures are written only by `pnpm gen-release`; see README.md here.
import { readdirSync, readFileSync } from 'node:fs';
import type { WorldAddress } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { formatAddress, parseAddress } from '../address.ts';
import { decodeSector, encodeSector } from '../sector.ts';

interface FixtureLink {
  link: string;
  error: string | null;
  canonical: string | null;
  address: WorldAddress | null;
  sector: [number, number] | null;
}

interface Fixture {
  gen: string;
  status: 'dev' | 'frozen';
  links: FixtureLink[];
}

const dir = new URL('./', import.meta.url);
const files = readdirSync(dir).filter((f) => /^links-[a-z0-9][a-z0-9.-]*\.json$/.test(f));

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('golden links (address)', () => {
  it('has a fixture', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    const fixture = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as Fixture;

    it(`${file}: names its own version`, () => {
      expect(file).toBe(`links-${fixture.gen}.json`);
      expect(fixture.status).toBe(fixture.gen.endsWith('-dev') ? 'dev' : 'frozen');
    });

    it(`${file}: every link parses and formats as recorded`, () => {
      const diffs: string[] = [];
      for (const r of fixture.links) {
        const a = parseAddress(r.link);
        if ('error' in a) {
          if (a.error !== r.error) diffs.push(`${r.link}: error ${a.error}, recorded ${r.error}`);
          continue;
        }
        if (r.error !== null) {
          diffs.push(`${r.link}: now parses, recorded error ${r.error}`);
          continue;
        }
        const got = plain(a);
        if (JSON.stringify(got) !== JSON.stringify(r.address)) {
          diffs.push(
            `${r.link}: address ${JSON.stringify(got)}, recorded ${JSON.stringify(r.address)}`,
          );
        }
        const canonical = formatAddress(a);
        if (canonical !== r.canonical) {
          diffs.push(`${r.link}: canonical ${canonical}, recorded ${r.canonical}`);
        }
      }
      expect(diffs, 'see packages/address/src/golden/README.md').toEqual([]);
    });

    it(`${file}: canonical links are fixed points`, () => {
      for (const r of fixture.links) {
        if (r.canonical === null) continue;
        const again = parseAddress(r.canonical);
        expect('error' in again ? again : formatAddress(again), r.link).toBe(r.canonical);
      }
    });

    it(`${file}: sector names round-trip`, () => {
      for (const r of fixture.links) {
        const sector = r.address?.sector;
        if (sector === undefined) {
          expect(r.sector, r.link).toBe(null);
          continue;
        }
        expect(decodeSector(sector), r.link).toEqual(r.sector);
        if (r.sector) expect(encodeSector(r.sector[0], r.sector[1]), r.link).toBe(sector);
      }
    });
  }
});
