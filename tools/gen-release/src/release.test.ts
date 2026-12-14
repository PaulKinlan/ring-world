import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffLink } from './fixture.ts';
import type { GoldenLink } from './record.ts';
import {
  readGenVersion,
  releaseChecklist,
  releaseProblem,
  snapshotFiles,
  withGenVersion,
} from './release.ts';

const IDS = "// ids\nexport const GEN_VERSION = '1-dev';\nexport const OTHER = 1;\n";

describe('release', () => {
  it('reads and rewrites only the GEN_VERSION line', () => {
    expect(readGenVersion(IDS)).toBe('1-dev');
    const next = withGenVersion(IDS, '1');
    expect(readGenVersion(next)).toBe('1');
    expect(next).toBe(IDS.replace("'1-dev'", "'1'"));
    expect(() => readGenVersion('export const X = 1;')).toThrow(/not found/);
  });

  it('releases 1-dev as 1, then 2 after 1, and nothing else', () => {
    expect(releaseProblem('1-dev', '1', ['1-dev'])).toBe(null);
    expect(releaseProblem('1', '2', ['1'])).toBe(null);
    expect(releaseProblem('1-dev', '2', [])).toMatch(/cannot follow/);
    expect(releaseProblem('1', '3', ['1'])).toMatch(/cannot follow/);
    expect(releaseProblem('1-dev', '1-dev', [])).toMatch(/whole number/);
    expect(releaseProblem('1-dev', '01', [])).toMatch(/whole number/);
    expect(releaseProblem('1-dev', '1', ['1'])).toMatch(/already released/);
  });

  it('prints a checklist that marks the dry run', () => {
    const first = releaseChecklist('1-dev', '1', true);
    expect(first[0]).toMatch(/1-dev -> 1 \(DRY RUN/);
    expect(first.join('\n')).toMatch(/links-1-dev\.json removed/);
    expect(releaseChecklist('1', '2', false).join('\n')).toMatch(/Frozen copy of generator 1/);
  });
});

describe('snapshotFiles', () => {
  it('puts back changed and deleted files and removes new ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gen-release-'));
    try {
      const ids = join(dir, 'ids.ts');
      const dev = join(dir, 'links-1-dev.json');
      const rel = join(dir, 'links-1.json');
      writeFileSync(ids, IDS);
      writeFileSync(dev, '{"gen":"1-dev"}\n');
      const restore = snapshotFiles([ids, rel, dev]);
      writeFileSync(ids, withGenVersion(IDS, '1'));
      writeFileSync(rel, '{"gen":"1"}\n');
      rmSync(dev);
      expect(restore()).toEqual([`restored ${ids}`, `removed ${rel}`, `restored ${dev}`]);
      expect(readFileSync(ids, 'utf8')).toBe(IDS);
      expect(readFileSync(dev, 'utf8')).toBe('{"gen":"1-dev"}\n');
      expect(existsSync(rel)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('diffLink', () => {
  const base: GoldenLink = {
    link: '/r/a',
    error: null,
    canonical: '/r/a',
    address: { ring: 'a', overrides: {}, flags: [] },
    sector: null,
    ringKey: 'k',
    corrected: {},
    build: null,
    place: { absS: 0, u: 0, look: [0, 0], altM: null },
    timeS: null,
    samples: [{ absS: 0, u: 0, heightM: 1, province: [0, 0, 0], water: ['none', null] }],
  };

  it('names the field that changed', () => {
    const moved = structuredClone(base);
    (moved.samples[0] as { heightM: number }).heightM = 1.0000001;
    expect(diffLink(base, moved)).toEqual(['samples.0.heightM: recorded 1, now 1.0000001']);
    expect(diffLink(base, structuredClone(base))).toEqual([]);
  });
});
