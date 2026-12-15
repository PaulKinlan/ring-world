import { plantSpecies } from '@arcward/content';
import type { GenJob, GenResult, RingKey, Seed } from '@arcward/core';
import type { RingContext } from '../../context/ring-context.ts';
import type { WorldgenJobHandler } from '../../worker.ts';
import { type Biosphere, generateBiosphere } from '../tree-of-life/biosphere.ts';
import { deriveFloraGrammar, type FloraGrammar } from '../tree-of-life/flora-grammar.ts';
import { deriveAllLineages } from '../tree-of-life/lineages.ts';
import { growTree } from './grow.ts';

type TreeMeshJob = Extract<GenJob, { kind: 'genTreeMesh' }>;
type TreeMeshResult = Extract<GenResult, { kind: 'treeMesh' }>;

/** Canonical ring name preserved on terrestrial tree meshes so reference views & goldens stay 0.00% unchanged. */
export const CANONICAL_TERRESTRIAL_RING_NAME = 'amber-hollow';

const MAX_CACHED_RINGS = 16;

const ALL_SPECIES = plantSpecies();
const TREE_SLOT_BY_SPECIES_INDEX = new Map<number, number>();
{
  let slot = 0;
  for (let i = 0; i < ALL_SPECIES.length; i++) {
    if (ALL_SPECIES[i]?.kind === 'tree') {
      TREE_SLOT_BY_SPECIES_INDEX.set(i, slot++);
    }
  }
}

export interface RingFloraGrammars {
  readonly ringKey: RingKey;
  readonly seed: Seed;
  readonly name: string;
  readonly starClass: string;
  readonly gravityG: number;
  readonly oceanFraction: number;
  readonly biosphere: Biosphere;
  readonly grammars: readonly FloraGrammar[];
}

const ctxGrammarCache = new WeakMap<RingContext, RingFloraGrammars>();
const ringGrammarLru = new Map<string, RingFloraGrammars>();

function cacheKeyFor(ctx: RingContext): string {
  const { spec } = ctx;
  return `${ctx.ringKey}|${spec.seed}|${spec.name}|${spec.star.starClass}|${spec.gravityG}|${spec.oceanFraction}`;
}

function matchesEntry(ctx: RingContext, entry: RingFloraGrammars): boolean {
  const { spec } = ctx;
  return (
    entry.ringKey === ctx.ringKey &&
    entry.seed === spec.seed &&
    entry.name === spec.name &&
    entry.starClass === spec.star.starClass &&
    entry.gravityG === spec.gravityG &&
    entry.oceanFraction === spec.oceanFraction
  );
}

/**
 * Derives and caches the per-ring `Biosphere` and terrestrial/wall `FloraGrammar[]` for a ring
 * context so repeated `genTreeMesh` jobs never recompute phylogeny per species or variant.
 * Returns `undefined` for canonical `amber-hollow` to keep reference views bit-exact terrestrial.
 */
export function getRingFloraGrammars(ctx: RingContext): RingFloraGrammars | undefined {
  if (ctx.spec.name === CANONICAL_TERRESTRIAL_RING_NAME) return undefined;

  const ctxHit = ctxGrammarCache.get(ctx);
  if (ctxHit && matchesEntry(ctx, ctxHit)) return ctxHit;

  const key = cacheKeyFor(ctx);
  const lruHit = ringGrammarLru.get(key);
  if (lruHit) {
    // Refresh LRU order and bind to this RingContext instance.
    ringGrammarLru.delete(key);
    ringGrammarLru.set(key, lruHit);
    ctxGrammarCache.set(ctx, lruHit);
    return lruHit;
  }

  const biosphere = generateBiosphere(ctx.spec);
  const { lineages } = deriveAllLineages(biosphere);
  const landFlora = lineages.filter(
    (l) => l.kingdom === 'flora' && (l.habitat === 'land' || l.habitat === 'wall'),
  );
  const floraLineages =
    landFlora.length > 0 ? landFlora : lineages.filter((l) => l.kingdom === 'flora');
  const grammars = floraLineages.map((l) => deriveFloraGrammar(biosphere, l, ctx.spec));

  const entry: RingFloraGrammars = {
    ringKey: ctx.ringKey,
    seed: ctx.spec.seed,
    name: ctx.spec.name,
    starClass: ctx.spec.star.starClass,
    gravityG: ctx.spec.gravityG,
    oceanFraction: ctx.spec.oceanFraction,
    biosphere,
    grammars,
  };
  if (ringGrammarLru.size >= MAX_CACHED_RINGS) {
    const oldest = ringGrammarLru.keys().next().value;
    if (oldest !== undefined) ringGrammarLru.delete(oldest);
  }
  ringGrammarLru.set(key, entry);
  ctxGrammarCache.set(ctx, entry);
  return entry;
}

/** Resolves the deterministic `FloraGrammar` for a tree `job.species` index on non-canonical rings. */
export function floraGrammarForTreeSpecies(
  ctx: RingContext,
  speciesIndex: number,
): FloraGrammar | undefined {
  const cached = getRingFloraGrammars(ctx);
  if (!cached || cached.grammars.length === 0) return undefined;
  const slot = TREE_SLOT_BY_SPECIES_INDEX.get(speciesIndex) ?? speciesIndex;
  return cached.grammars[slot % cached.grammars.length];
}

/** Worldgen worker job handler for procedural multi-LOD tree meshes (`genTreeMesh`). */
export const jobHandler: WorldgenJobHandler<TreeMeshJob, TreeMeshResult> = {
  kind: 'genTreeMesh',
  handle(ctx, job) {
    const species = ALL_SPECIES[job.species];
    if (species?.kind !== 'tree') {
      throw new RangeError(
        `genTreeMesh: invalid tree species index ${job.species} (expected kind === 'tree')`,
      );
    }
    const grammar = floraGrammarForTreeSpecies(ctx, job.species);
    const data = growTree(species, job.species, ctx.spec.seed, job.variant, grammar);
    return {
      result: { kind: 'treeMesh', data },
      transfer: [
        data.positions.buffer,
        data.normals.buffer,
        data.attrs.buffer,
        data.indices.buffer,
      ],
    };
  },
};
