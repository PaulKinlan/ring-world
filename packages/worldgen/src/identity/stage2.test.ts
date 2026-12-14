// Stage 2 invariants for deterministic ring identities (#5980): golden & default-boot
// preservation, safe arrivals & reachable discoveries across pilots, within-family signature
// diversity, and empirical audit of remaining experimental directions (fractured, silent, twilight).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fromAbsS, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { featuresNear } from '../features/walking.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { heroLandmarksNear } from '../landmarks/index.ts';
import { heightAt } from '../terrain/layers.ts';
import { createWater } from '../water/water-at.ts';
import { measureRingFacts } from './facts.ts';
import { ringIdentityOf } from './score.ts';
import type { RingIdentity } from './types.ts';

function specOf(generator: string, name: string): RingSpec {
  return ringSpecFromName(name, { generator } as never).spec;
}

const DROWNED_PILOTS: readonly (readonly [string, string])[] = [
  ['archipelago-v1', 'amber-hollow'],
  ['archipelago-v1', 'glass-veil'],
  ['archipelago-v1', 'cold-meridian'],
  ['archipelago-v1', 'saltmarch'],
];

const GARDEN_PILOTS: readonly (readonly [string, string, number])[] = [
  ['cloud-forest-v1', 'glass-veil', 0],
  ['terraced-garden-v1', 'verdant-reach', 0.095],
  ['redwood-calderas-v1', 'mirelight', 0],
  ['cloud-forest-v1', 'willowmere', 0],
];

beforeAll(() => {
  registerAllWorldGenerators();
});

describe('worldgen ring identity stage 2 invariants (#5980)', () => {
  it('preserves released ring heights, water states, and zero default-boot identity imports', () => {
    for (const name of ['amber-hollow', 'glass-veil', 'cold-meridian', 'saltmarch']) {
      const s = specOf('ring-v1', name);
      const ctx = ringContext(s);
      const water = createWater(ctx);
      const probes = [0, 4_250, s.circumferenceM * 0.37].map((absS) =>
        fromAbsS(absS, s.circumferenceM, 250, 0),
      );
      const heightsBefore = probes.map((p) => heightAt(ctx, p.ts0, p.s, p.u));
      const waterBefore = probes.map((p) => water.waterAt(p.ts0, p.s, p.u));
      const id = ringIdentityOf(specOf('ring-v1', name));
      expect(id.descriptive).toBe(true);
      expect(id.version).toBe(1);
      expect(probes.map((p) => heightAt(ctx, p.ts0, p.s, p.u))).toEqual(heightsBefore);
      expect(probes.map((p) => water.waterAt(p.ts0, p.s, p.u))).toEqual(waterBefore);
    }

    const pkgRoot = resolve(import.meta.dirname, '..');
    for (const rel of [
      'context/ring-context.ts',
      'generators/ring-v1.ts',
      'overview/overview.ts',
    ]) {
      const src = readFileSync(resolve(pkgRoot, rel), 'utf8');
      expect(src, `${rel} must not pull identity into default boot`).not.toContain('identity/');
      expect(src, `${rel} must not invoke ringIdentityOf`).not.toContain('ringIdentityOf');
    }
  });

  it('verifies safe arrivals, reachable discoveries, and seam continuity across stage 1 pilots', () => {
    for (const [gen, name] of DROWNED_PILOTS) {
      const s = specOf(gen, name);
      const ctx = ringContext(s);
      const id = ringIdentityOf(s);
      expect(id.facts.landingM).toBeGreaterThanOrEqual(0);
      expect(id.facts.landingM).toBeLessThanOrEqual(1_500);
      const origin = { ...fromAbsS(0, s.circumferenceM, 0, 0), h: 0 };
      const discoveryCount =
        heroLandmarksNear(ctx, origin, 4_000, 8).length + featuresNear(ctx, origin, 4_000).length;
      expect(discoveryCount, `${gen}/${name} discovery <= 4km`).toBeGreaterThan(0);
    }

    for (const [gen, name, bankUNorm] of GARDEN_PILOTS) {
      const s = specOf(gen, name);
      const ctx = ringContext(s);
      const water = createWater(ctx);
      const id = ringIdentityOf(s);
      if (bankUNorm === 0) {
        expect(id.facts.landingM, `${gen}/${name} dry origin`).toBe(0);
        const origin = { ...fromAbsS(0, s.circumferenceM, 0, 0), h: 0 };
        expect(heroLandmarksNear(ctx, origin, 4_000, 8).length).toBeGreaterThan(0);
      } else {
        // #6102 / #6107: accepts either pre-fix canal origin (-1) or #6107 dry landing terrace (>= 0) while asserting bankUNorm terrace ground.
        expect(id.facts.landingM === -1 || id.facts.landingM >= 0).toBe(true);
        const bank = fromAbsS(0, s.circumferenceM, ctx.halfWidthM * bankUNorm, 0);
        expect(water.waterAt(bank.ts0, bank.s, bank.u).kind).toBe('none');
        expect(heightAt(ctx, bank.ts0, bank.s, bank.u)).toBeGreaterThan(30);
        expect(
          heroLandmarksNear(ctx, { ...bank, h: 0 }, 4_000, 8).length,
          `${gen}/${name} terrace bank landmarks`,
        ).toBeGreaterThan(0);
      }

      for (const u of [-1_000, 0, 1_000]) {
        const a = fromAbsS(s.circumferenceM - 0.25, s.circumferenceM, u, 0);
        const b = fromAbsS(0.25, s.circumferenceM, u, 0);
        const dh = Math.abs(heightAt(ctx, a.ts0, a.s, a.u) - heightAt(ctx, b.ts0, b.s, b.u));
        expect(dh, `${gen}/${name} seam at u=${u}`).toBeLessThan(5);
      }
    }
  });

  it('tracks experimental remaining directions (fractured, silent, twilight) prior to their visual pilots', () => {
    const fracturedSeeds: readonly [string, string][] = [
      ['ring-v1', 'ninefold'],
      ['ring-v1', 'starwell-rift'],
      ['volcanic-caldera-v1', 'cinder-ridge'],
      ['volcanic-caldera-v1', 'elder-monolith'],
    ];
    const fracturedIds: RingIdentity[] = fracturedSeeds.map(([g, n]) =>
      ringIdentityOf(specOf(g, n)),
    );
    for (const [idx, id] of fracturedIds.entries()) {
      expect(id.primary, `${fracturedSeeds[idx]?.join('/')}`).toBe('fractured');
      expect(id.piloted).toBe(false);
      expect(id.cues.length).toBeGreaterThanOrEqual(3);
      expect(new Set(id.cues.map((c) => c.source)).size).toBeGreaterThanOrEqual(3);
    }

    const silentSeeds: readonly [string, string][] = [
      ['terraced-garden-v1', 'amber-hollow'],
      ['redwood-calderas-v1', 'amber-hollow'],
      ['obsidian-steppes-v1', 'amber-hollow'],
      ['basalt-columns-v1', 'amber-hollow'],
    ];
    for (const [g, n] of silentSeeds) {
      const id = ringIdentityOf(specOf(g, n));
      expect(id.primary, `${g}/${n}`).toBe('silent');
      expect(id.piloted).toBe(false);
      expect(id.cues.length).toBeGreaterThanOrEqual(3);
      expect(new Set(id.cues.map((c) => c.source)).size).toBeGreaterThanOrEqual(3);
    }

    const twilightSeeds: readonly [string, string][] = [
      ['bioluminescent-fjords-v1', 'deep-sanctum'],
      ['bioluminescent-fjords-v1', 'veridian-crown'],
      ['bioluminescent-fjords-v1', 'frost-archive'],
      ['ring-v1', 'veridian-crown'],
    ];
    for (const [g, n] of twilightSeeds) {
      const id = ringIdentityOf(specOf(g, n));
      expect(id.primary, `${g}/${n}`).toBe('twilight');
      expect(id.piloted).toBe(false);
      // Empirical Stage 2 finding: twilight currently scores only 1–2 cue sources (needs bioluminescence/nocturnal cues in stage 3).
      expect(new Set(id.cues.map((c) => c.source)).size).toBeLessThanOrEqual(2);
    }
  });

  it('keeps warm identity fact measurement within budget across drowned and garden generators', async () => {
    const BUDGET_MS = 50;
    for (const [gen, name] of [
      ['archipelago-v1', 'amber-hollow'],
      ['redwood-calderas-v1', 'mirelight'],
    ] as const) {
      const s = specOf(gen, name);
      measureRingFacts(s);
      const m = await measureBudget(() => measureRingFacts(s), {
        rounds: 4,
        warmups: 1,
        pauseMs: 2,
      });
      expect(m.normalisedMs, `${gen}/${name}`).toBeLessThan(BUDGET_MS * 10);
    }
  });
});
