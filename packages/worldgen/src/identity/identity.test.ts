// Tests for deterministic ring identities (#5980, stage 1): reproducible facts independent of
// sampling order; two contrasting piloted families (Drowned, Garden) across several seeds, each
// with at least three cues from independent systems including one visible with the sound off;
// variation inside each family; safe arrivals, a reachable discovery and seam continuity; and
// no change to generated content.
import { fromAbsS, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { featuresNear } from '../features/walking.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { heroLandmarksNear } from '../landmarks/index.ts';
import { heightAt } from '../terrain/layers.ts';
import { measureRingFacts, sampleIdentityLattice, summariseSamples } from './facts.ts';
import { ringIdentityOf } from './score.ts';
import type { IdentityFamily, RingIdentity } from './types.ts';

/** The pilot worlds in the log: four seeds per family, under generators that suit it. */
const PILOTS: Readonly<Record<'drowned' | 'garden', readonly (readonly [string, string])[]>> = {
  drowned: [
    ['archipelago-v1', 'amber-hollow'],
    ['archipelago-v1', 'glass-veil'],
    ['archipelago-v1', 'cold-meridian'],
    ['archipelago-v1', 'saltmarch'],
  ],
  garden: [
    ['cloud-forest-v1', 'glass-veil'],
    ['terraced-garden-v1', 'verdant-reach'],
    ['redwood-calderas-v1', 'mirelight'],
    ['cloud-forest-v1', 'willowmere'],
  ],
};

function spec(generator: string, name: string): RingSpec {
  return ringSpecFromName(name, { generator } as never).spec;
}

beforeAll(() => {
  registerAllWorldGenerators();
});

describe('worldgen ring identity', () => {
  it('reproduces the same facts and identity from independently built specs, in any sampling order', () => {
    const a = measureRingFacts(spec('archipelago-v1', 'glass-veil'));
    measureRingFacts(spec('cloud-forest-v1', 'saltmarch')); // another ring in between changes nothing
    const b = measureRingFacts(spec('archipelago-v1', 'glass-veil'));
    expect(b).toEqual(a);
    const samples = sampleIdentityLattice(ringContext(spec('cloud-forest-v1', 'glass-veil')));
    const forward = summariseSamples(samples);
    expect(summariseSamples([...samples].reverse())).toEqual(forward);
    const shuffled = samples.map((x, i) => ({ x, k: (i * 7919) % samples.length }));
    shuffled.sort((p, q) => p.k - q.k);
    expect(summariseSamples(shuffled.map((p) => p.x))).toEqual(forward);
    const id = ringIdentityOf(spec('archipelago-v1', 'glass-veil'));
    expect(id.descriptive).toBe(true);
    expect(id.version).toBe(1);
    expect(id.facts).toEqual(a);
  });

  for (const family of ['drowned', 'garden'] as const) {
    it(`reads every ${family} pilot as ${family}, with three or more independent cues`, () => {
      const other: IdentityFamily = family === 'drowned' ? 'garden' : 'drowned';
      for (const [gen, name] of PILOTS[family]) {
        const id = ringIdentityOf(spec(gen, name));
        const label = `${gen}/${name}`;
        expect(id.primary, label).toBe(family);
        expect(id.piloted).toBe(true);
        expect(id.weights[family] - id.weights[other], `${label} contrast`).toBeGreaterThan(0.3);
        expect(id.cues.length, `${label} cues`).toBeGreaterThanOrEqual(3);
        expect(
          new Set(id.cues.map((c) => c.source)).size,
          `${label} sources`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          id.cues.some((c) => c.channel !== 'audio'),
          `${label} visible with sound off`,
        ).toBe(true);
        for (const c of id.cues) {
          expect(c.family).toBe(family);
          expect(c.strength).toBeGreaterThanOrEqual(0.25);
          expect(c.evidence.length).toBeGreaterThan(8);
        }
      }
    });

    it(`keeps ${family} worlds distinct from each other (not a tint change)`, () => {
      const ids: RingIdentity[] = PILOTS[family].map(([gen, name]) =>
        ringIdentityOf(spec(gen, name)),
      );
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = ids[i] as RingIdentity;
          const b = ids[j] as RingIdentity;
          const differs = [
            a.signature.terrain !== b.signature.terrain,
            a.signature.ecology !== b.signature.ecology,
            a.signature.history !== b.signature.history,
          ].filter(Boolean).length;
          expect(differs, `${PILOTS[family][i]} vs ${PILOTS[family][j]}`).toBeGreaterThanOrEqual(2);
        }
      }
    });
  }

  it('gives drowned pilots a dry landing and a reachable discovery, and keeps the seam continuous', () => {
    for (const [gen, name] of [...PILOTS.drowned, ...PILOTS.garden]) {
      const s = spec(gen, name);
      const ctx = ringContext(s);
      const id = ringIdentityOf(s);
      if (id.primary === 'drowned') {
        expect(id.facts.landingM, `${gen}/${name} landing`).toBeGreaterThanOrEqual(0);
        expect(id.facts.landingM).toBeLessThanOrEqual(1_500);
        const origin = { ...fromAbsS(0, s.circumferenceM, 0, 0), h: 0 };
        // Hero landmarks already stand on dry, gentle ground; terrain features are the fallback.
        const heroes = heroLandmarksNear(ctx, origin, 4_000, 8).length;
        const near = heroes > 0 ? heroes : featuresNear(ctx, origin, 4_000).length;
        expect(near, `${gen}/${name} discovery`).toBeGreaterThan(0);
      }
      // The seam: the last metre of the ring meets the first.
      for (const u of [-1_000, 0, 1_000]) {
        const a = fromAbsS(s.circumferenceM - 0.25, s.circumferenceM, u, 0);
        const b = fromAbsS(0.25, s.circumferenceM, u, 0);
        const dh = Math.abs(heightAt(ctx, a.ts0, a.s, a.u) - heightAt(ctx, b.ts0, b.s, b.u));
        expect(dh, `${gen}/${name} seam at u=${u}`).toBeLessThan(5);
      }
    }
  });

  it('describes without changing generated content', () => {
    const s = spec('archipelago-v1', 'saltmarch');
    const ctx = ringContext(s);
    const probes = [0, 1_234.5, 98_765].map((m) => fromAbsS(m, s.circumferenceM, 250, 0));
    const before = probes.map((p) => heightAt(ctx, p.ts0, p.s, p.u));
    ringIdentityOf(spec('archipelago-v1', 'saltmarch'));
    expect(probes.map((p) => heightAt(ctx, p.ts0, p.s, p.u))).toEqual(before);
  });

  it('measures a ring within budget (one-off, on demand; never on default boot)', async () => {
    // Real budget: 50 ms per ring for the facts (cache bypassed). Rule 9: assert under 10x.
    const BUDGET_MS = 50;
    const s = spec('cloud-forest-v1', 'glass-veil');
    measureRingFacts(s); // warm the ring's terrain caches
    const m = await measureBudget(() => measureRingFacts(s), { rounds: 4, warmups: 1, pauseMs: 2 });
    console.log(`measureRingFacts: ${m.normalisedMs.toFixed(2)} ms (budget ${BUDGET_MS} ms)`);
    expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10);
  });
});
