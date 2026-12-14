import { deltaPosS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { isValidCairnPhrase, isValidEchoCadence, isValidEchoTimbre } from '@arcward/sim';
import { createWater, modelSitesFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ANCIENT_ECHO_STONE_COUNT,
  ECHO_STONE_AUTHOR_ANCIENT,
  isAncientEchoStone,
  seedAncientEchoStones,
} from './ancient-seed.ts';
import {
  isWebEchoStonePosOnOptionBWindow,
  WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD,
} from './ring-guards.ts';

describe('apps/web/src/echo-stones/ancient-seed', () => {
  it('places the same stones for generator labels 1-dev and 1, and new ones for 2 (#6022)', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const pos = { ts0: 2, s: 64, u: 12, h: 4 };
    const dev = seedAncientEchoStones(ringContext({ ...spec, gen: '1-dev' }), pos);
    const release = seedAncientEchoStones(ringContext({ ...spec, gen: '1' }), pos);
    const nextMajor = seedAncientEchoStones(ringContext({ ...spec, gen: '2' }), pos);
    expect(dev.length).toBeGreaterThanOrEqual(2);
    // Launch keeps today's worlds: the release label must not move or rewrite a single stone.
    expect(release).toEqual(dev);
    // A new generator lineage is allowed to (and does) seed different stones.
    expect(nextMajor).not.toEqual(dev);
  });

  it('deterministically seeds 2-4 dry ancient Builder Echo-Stones with valid Tier 1 phrases', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const ctxA = ringContext(spec);
    const ctxB = ringContext(spec);
    const pos = { ts0: 2, s: 64, u: 12, h: 4 };

    const first = seedAncientEchoStones(ctxA, pos, DEFAULT_ANCIENT_ECHO_STONE_COUNT);
    const second = seedAncientEchoStones(ctxB, pos, DEFAULT_ANCIENT_ECHO_STONE_COUNT);

    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first.length).toBeLessThanOrEqual(DEFAULT_ANCIENT_ECHO_STONE_COUNT);

    const water = createWater(ctxA);
    const seenIds = new Set<string>();
    for (const stone of first) {
      expect(isAncientEchoStone(stone)).toBe(true);
      expect(stone.author).toBe(ECHO_STONE_AUTHOR_ANCIENT);
      expect(seenIds.has(stone.id)).toBe(false);
      seenIds.add(stone.id);
      expect(isValidEchoTimbre(stone.timbre)).toBe(true);
      expect(isValidEchoCadence(stone.cadence)).toBe(true);
      expect(isValidCairnPhrase(stone.phrase)).toBe(true);
      expect(stone.createdSimS).toBeLessThan(0);
      expect(water.waterAt(stone.pos.ts0, stone.pos.s, stone.pos.u).kind).toBe('none');
      expect(stone.pos.h).toBeGreaterThan(ctxA.waterLevelM);
    }
  });

  it('anchors ancient Echo-Stones near populated modelSitesFor settlement clusters', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const ctx = ringContext(spec);
    let anchorPos: { ts0: number; s: number; u: number; h: number } | null = null;
    for (let ts = 0; ts < 40 && !anchorPos; ts++) {
      for (let tu = -2; tu <= 2 && !anchorPos; tu++) {
        const cell = modelSitesFor(ctx, { level: 5, ts, tu });
        if (cell.sites.length > 0 && cell.sites[0]) {
          anchorPos = cell.sites[0].pos;
        }
      }
    }
    expect(anchorPos).not.toBeNull();
    if (!anchorPos) return;

    const seeded = seedAncientEchoStones(ctx, anchorPos, 4);
    expect(seeded.length).toBeGreaterThanOrEqual(1);
    const siteStones = seeded.filter((s) => s.id.startsWith('ancient:site:'));
    expect(siteStones.length).toBeGreaterThanOrEqual(1);
    const nearestDist = Math.min(
      ...siteStones.map((s) =>
        Math.hypot(deltaPosS(anchorPos, s.pos, spec.circumferenceM), s.pos.u - anchorPos.u),
      ),
    );
    expect(nearestDist).toBeLessThan(64);
  });

  it('never places ancient Echo-Stones on O’Neill Option B glass strips (explicit or omitted bands)', () => {
    const base = ringSpecFromName('harza-kelsun-viste', { ringClass: 'small' }).spec;
    const specs = [
      { ...base, ends: 'caps' as const, bands: 6, generator: 'oneill-banded-v1' },
      { ...base, ends: 'caps' as const, bands: 3, generator: 'oneill-banded-v1' },
      { ...base, ends: 'caps' as const, bands: undefined, generator: 'oneill-banded-v1' },
    ];
    for (const spec of specs) {
      const ctx = ringContext(spec);
      const landAbsS = (0.25 / 3) * spec.circumferenceM;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const landS = landAbsS - landTs0 * TILE_BASE_M;
      const onLand = seedAncientEchoStones(ctx, { ts0: landTs0, s: landS, u: 0, h: 2 }, 4);
      expect(onLand.length).toBeGreaterThanOrEqual(1);
      for (const stone of onLand) {
        expect(isWebEchoStonePosOnOptionBWindow(spec, stone.pos)).toBe(false);
      }

      const fromGlass = seedAncientEchoStones(ctx, { ts0: 0, s: 120, u: 0, h: 2 }, 4);
      expect(fromGlass.length).toBeGreaterThanOrEqual(1);
      for (const stone of fromGlass) {
        expect(isWebEchoStonePosOnOptionBWindow(spec, stone.pos)).toBe(false);
      }
    }
  });

  it('returns empty on airless vacuum rings, wrecked hulks, and invalid inputs', () => {
    const base = ringSpecFromName('amber-reach').spec;
    const vacuumCtx = ringContext({
      ...base,
      atmosphere: { ...base.atmosphere, density: WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD },
    });
    const wreckedCtx = ringContext({ ...base, condition: 'wrecked' });

    const pos = { ts0: 1, s: 20, u: 0, h: 2 };
    expect(seedAncientEchoStones(vacuumCtx, pos)).toEqual([]);
    expect(seedAncientEchoStones(wreckedCtx, pos)).toEqual([]);
    expect(seedAncientEchoStones(ringContext(base), pos, 0)).toEqual([]);
    expect(seedAncientEchoStones(ringContext(base), { ts0: Number.NaN, s: 0, u: 0, h: 0 })).toEqual(
      [],
    );
  });

  it('wraps cleanly across s=0 / circumferenceM seam and meets Rule-9 sector seeding budget', async () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'ringlet' });
    const ctx = ringContext(spec);
    const seamTs0 = Math.floor(spec.circumferenceM / TILE_BASE_M) - 1;
    const seamPos = { ts0: seamTs0, s: TILE_BASE_M - 12, u: 0, h: 2 };
    const seamStones = seedAncientEchoStones(ctx, seamPos, 4);
    expect(seamStones.length).toBeGreaterThanOrEqual(1);

    let step = 0;
    const measured = await measureBudget(
      () => {
        step++;
        seedAncientEchoStones(ctx, { ts0: (step * 4) % 32, s: 32, u: 0, h: 2 }, 4);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    expect(measured.normalisedMs).toBeLessThan(25);
  });
});
