import { plantSpecies } from '@arcward/content';
import { TREE_VARIANTS } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import * as biospheres from '../tree-of-life/biosphere.ts';
import * as flora from '../tree-of-life/flora-grammar.ts';
import { deriveAllLineages } from '../tree-of-life/lineages.ts';
import { fingerprintTreeMesh } from './golden-cases.ts';
import { growTree } from './grow.ts';
import { jobHandler } from './job.ts';

function meshHash(ctx: RingContext, species: number, variant: number): string {
  const out = jobHandler.handle(ctx, {
    kind: 'genTreeMesh',
    ringKey: ctx.ringKey,
    species,
    variant,
  });
  if (out instanceof Promise) throw new Error('expected synchronous genTreeMesh handler');
  return fingerprintTreeMesh(out.result.data);
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('keeps every amber-hollow tree variant bit-identical to terrestrial growth', () => {
  const ctx = ringContext(ringSpecFromName('amber-hollow').spec);
  for (const [index, species] of plantSpecies().entries()) {
    if (species.kind !== 'tree') continue;
    for (let variant = 0; variant < TREE_VARIANTS; variant++) {
      expect(meshHash(ctx, index, variant)).toBe(
        fingerprintTreeMesh(growTree(species, index, ctx.spec.seed, variant)),
      );
    }
  }
});

it('reuses native flora lineages across species and variants, isolated by ring context', () => {
  const rings = ['tree-job-test', 'verdant-arch'].map((name) => {
    const { spec } = ringSpecFromName(name);
    const bio = biospheres.generateBiosphere(spec);
    const grammars = deriveAllLineages(bio)
      .lineages.filter((lineage) => lineage.kingdom === 'flora')
      .map((lineage) => flora.deriveFloraGrammar(bio, lineage, spec));
    return { ctx: ringContext(spec), grammars };
  });
  const generate = vi.spyOn(biospheres, 'generateBiosphere');
  const derive = vi.spyOn(flora, 'deriveFloraGrammar');
  for (const [index, species] of plantSpecies().entries()) {
    if (species.kind !== 'tree') continue;
    for (const variant of [2, 0]) {
      for (const { ctx, grammars } of rings) {
        const grammar = grammars[index % grammars.length];
        if (!grammar) throw new Error('missing flora lineage');
        const expected = growTree(species, index, ctx.spec.seed, variant, grammar);
        expect(meshHash(ctx, index, variant)).toBe(fingerprintTreeMesh(expected));
      }
    }
  }
  expect(generate).toHaveBeenCalledTimes(rings.length);
  expect(derive).toHaveBeenCalledTimes(rings.reduce((sum, ring) => sum + ring.grammars.length, 0));
});
