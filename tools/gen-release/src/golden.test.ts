// The golden links test (task launch-generator-freeze-prep, 07 "Keeping links working").
//
// Under a development GEN_VERSION (`1-dev`) the fixture is a snapshot: a change to a
// recorded value fails here, and `pnpm gen-release snapshot` refreshes it once the change
// is intended (say why in the pull request). Once a version is released its fixture is
// frozen: nothing rewrites it, and this test fails for as long as the generator does not
// reproduce it.
import { GEN_VERSION } from '@arcward/core';
import { presets } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { GOLDEN_RING_CLASSES, goldenLinks } from './cases.ts';
import { diffFixture, fixturePath, fixtureVersions, readFixture, writeFixture } from './fixture.ts';
import { FROZEN_GENERATORS } from './frozen.ts';
import { isDevVersion, recordAll } from './record.ts';

const update = Boolean(process.env.GOLDEN_UPDATE);
const releasing = Boolean(process.env.GOLDEN_RELEASE);

function explain(diffs: string[]): string {
  const how = isDevVersion(GEN_VERSION)
    ? 'If the change is intended, run `pnpm gen-release snapshot` and say why in the pull request.'
    : `GEN_VERSION ${GEN_VERSION} is released: its links must never change. Put the change behind the next version (docs/ops/generator-release.md).`;
  return `golden links differ from ${fixturePath(GEN_VERSION)}:\n${diffs.join('\n')}\n${how}`;
}

describe('golden links', () => {
  it('the current generator reproduces its fixture', async () => {
    const existing = readFixture(GEN_VERSION);
    if (update) {
      if (!isDevVersion(GEN_VERSION) && existing) {
        throw new Error(`refusing to rewrite the frozen fixture for released ${GEN_VERSION}`);
      }
      if (!isDevVersion(GEN_VERSION) && !releasing) {
        throw new Error('a released fixture is written only by `pnpm gen-release release`');
      }
      writeFixture(await recordAll(goldenLinks()));
      return;
    }
    expect(existing, `no fixture for ${GEN_VERSION}: run \`pnpm gen-release snapshot\``).not.toBe(
      null,
    );
    if (!existing) return;
    expect(existing.gen).toBe(GEN_VERSION);
    expect(existing.status).toBe(isDevVersion(GEN_VERSION) ? 'dev' : 'frozen');
    const now = await recordAll(existing.links.map((l) => l.link));
    const diffs = diffFixture(existing, now);
    expect(diffs, explain(diffs)).toEqual([]);
  });

  it('a development fixture lists exactly the current golden links', () => {
    const existing = readFixture(GEN_VERSION);
    if (update || !existing || existing.status !== 'dev') return;
    expect(
      existing.links.map((l) => l.link),
      'cases.ts changed: run `pnpm gen-release snapshot`',
    ).toEqual(goldenLinks());
  });

  it('has about 200 links, all distinct', () => {
    const links = goldenLinks();
    expect(links.length).toBeGreaterThanOrEqual(180);
    expect(links.length).toBeLessThanOrEqual(340);
    expect(new Set(links).size).toBe(links.length);
  });

  it('covers every ring class in content', () => {
    for (const c of Object.keys(presets)) {
      expect(GOLDEN_RING_CLASSES, `add ring class ${c} to cases.ts`).toContain(c);
    }
  });

  it('every older released version still has a frozen generator that reproduces it', async () => {
    for (const gen of fixtureVersions()) {
      if (gen === GEN_VERSION) continue;
      expect(isDevVersion(gen), `stale development fixture links-${gen}.json: delete it`).toBe(
        false,
      );
      const frozen = FROZEN_GENERATORS[gen];
      expect(frozen, `released ${gen} has no frozen generator (src/frozen.ts)`).toBeDefined();
      const want = readFixture(gen);
      if (!frozen || !want) continue;
      const diffs = diffFixture(want, await frozen(want.links.map((l) => l.link)));
      expect(diffs, `released ${gen} changed:\n${diffs.join('\n')}`).toEqual([]);
    }
  });
});
