// Per-ring biosphere, FloraGrammar palette, and RingProvinceMutation PBR surface bridge for
// the render worker (`apps/web/src/integration/worldgen-link.ts`, #6342).
import type { RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
// Type-only: tree-of-life runtime comes from the lazy render-worker worldgen surface (#6538).
import type { FloraGrammar, RingProvinceMutation } from '@arcward/worldgen';
import { lazyRenderWorldgen, type RenderWorldgen, type WorldgenSource } from './worldgen-lazy.ts';

interface SurfaceProvinceTarget {
  setSurfaceProvince(
    styleOrId?: string,
    opts?: {
      readonly mutation?: RingProvinceMutation | null;
      readonly provinceMutations?: boolean;
    },
  ): void;
}

interface FloraGrammarTarget {
  setFloraGrammars(
    grammars: readonly FloraGrammar[] | Readonly<Record<string, FloraGrammar>> | null,
  ): void;
}

interface GroundCoverBiosphereTarget {
  setBiospherePalette(
    grammars: readonly FloraGrammar[] | null,
    mutation?: RingProvinceMutation | null,
    provinceStyleId?: string,
  ): void;
}

interface RingBiosphereProfile {
  readonly styleId: string;
  readonly mutation: RingProvinceMutation | null;
  readonly grammars: readonly FloraGrammar[];
}

const CACHE_MAX_RINGS = 2;

interface RingBiosphereSync {
  setFlags(flags: readonly string[] | undefined): void;
  setRing(spec: RingSpec, key: RingKey): void;
  setPasses(passes: readonly unknown[]): void;
  sync(): void;
}

const takesSurfaceProvince = (p: unknown): p is SurfaceProvinceTarget =>
  p !== null &&
  typeof p === 'object' &&
  typeof (p as Partial<SurfaceProvinceTarget>).setSurfaceProvince === 'function';

const takesFloraGrammars = (p: unknown): p is FloraGrammarTarget =>
  p !== null &&
  typeof p === 'object' &&
  typeof (p as Partial<FloraGrammarTarget>).setFloraGrammars === 'function';

const takesGroundCoverBiosphere = (p: unknown): p is GroundCoverBiosphereTarget =>
  p !== null &&
  typeof p === 'object' &&
  typeof (p as Partial<GroundCoverBiosphereTarget>).setBiospherePalette === 'function';

function safeApply(fn: () => void, kind: string): void {
  try {
    fn();
  } catch (err) {
    obs.error(err, { kind });
  }
}

/**
 * Derives and caches per-ring `FloraGrammar` palettes and `RingProvinceMutation` 19-layer PBR
 * surface settings, pushing updates to `TreesPass`, `GroundCoverPass`, and `TerrainPass` on ring
 * switch or pass re-attachment while keeping canonical `amber-hollow` defaults untouched unless
 * `?flags=tree-of-life`.
 */
export function createRingBiosphereSync(
  source: WorldgenSource = lazyRenderWorldgen,
): RingBiosphereSync {
  const cache = new Map<RingKey, RingBiosphereProfile>();
  let flagList: readonly string[] = [];
  let noBiosphereFlag = false;
  let noProvinceMutationsFlag = false;
  let spec: RingSpec | null = null;
  let key: RingKey | null = null;
  let surfaceTargets: readonly SurfaceProvinceTarget[] = [];
  let floraTargets: readonly FloraGrammarTarget[] = [];
  let groundCoverTargets: readonly GroundCoverBiosphereTarget[] = [];

  let loading = false;
  const resolveProfile = (wg: RenderWorldgen, s: RingSpec, k: RingKey): RingBiosphereProfile => {
    const hit = cache.get(k);
    if (hit) {
      cache.delete(k);
      cache.set(k, hit);
      return hit;
    }
    const tree = wg.generateTreeOfLife(s);
    const floraLineages = tree.lineages.filter(
      (l) => l.kingdom === 'flora' && (l.habitat === 'land' || l.habitat === 'wall'),
    );
    const poolL = floraLineages.length > 0 ? floraLineages : tree.lineages;
    const grammars: FloraGrammar[] = [];
    for (let i = 0; i < poolL.length; i++) {
      const lineage = poolL[i];
      if (lineage) grammars.push(wg.deriveFloraGrammar(tree.biosphere, lineage, s));
    }
    const mutMap = wg.deriveRingProvinceMutations(s, tree.biosphere);
    const styleIds = Object.keys(mutMap).sort();
    const rawSeed = typeof s.seed === 'bigint' ? (s.seed < 0n ? -s.seed : s.seed) : 0n;
    const fallbackIdx = Number(rawSeed % BigInt(Math.max(1, styleIds.length)));
    const styleId = styleIds.includes(s.name) ? s.name : (styleIds[fallbackIdx] ?? 'bloom-downs');
    const mutation = mutMap[styleId] ?? null;
    const entry: RingBiosphereProfile = { styleId, mutation, grammars };
    cache.set(k, entry);
    while (cache.size > CACHE_MAX_RINGS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return entry;
  };

  const applyCanonical = (): void => {
    for (const t of floraTargets) safeApply(() => t.setFloraGrammars(null), 'render.floraGrammars');
    for (const t of groundCoverTargets) {
      safeApply(() => t.setBiospherePalette(null, null, undefined), 'render.groundCoverBiosphere');
    }
    for (const t of surfaceTargets) {
      safeApply(
        () => t.setSurfaceProvince(undefined, { mutation: null }),
        'render.surfaceProvince',
      );
    }
  };

  const sync = (): void => {
    if (
      !spec ||
      !key ||
      (surfaceTargets.length === 0 && floraTargets.length === 0 && groundCoverTargets.length === 0)
    ) {
      return;
    }
    if (noBiosphereFlag) {
      applyCanonical();
      return;
    }
    const canonicalRing = spec.name === 'amber-hollow';
    const wg = source.now();
    if (!wg) {
      // Worldgen loads lazily (#6538). The canonical ring shows the canonical look at once; a
      // non-canonical ring keeps it until worldgen lands. Either way, re-sync once it has
      // (the tree-of-life flag id lives in worldgen, so an opted-in canonical ring needs it too).
      if (canonicalRing) applyCanonical();
      if (!loading && (!canonicalRing || flagList.length > 0)) {
        loading = true;
        source.load().then(
          () => {
            loading = false;
            sync();
          },
          (err: unknown) => {
            loading = false;
            obs.error(err, { kind: 'worldgen.lazy-load' });
          },
        );
      }
      return;
    }
    if (canonicalRing && !flagList.includes(wg.TREE_OF_LIFE_FLAG)) {
      applyCanonical();
      return;
    }
    const prof = resolveProfile(wg, spec, key);
    const pOpts = noProvinceMutationsFlag
      ? { mutation: null, provinceMutations: false }
      : { mutation: prof.mutation, provinceMutations: true };
    for (const t of floraTargets) {
      safeApply(() => t.setFloraGrammars(prof.grammars), 'render.floraGrammars');
    }
    for (const t of groundCoverTargets) {
      safeApply(
        () =>
          t.setBiospherePalette(
            prof.grammars,
            noProvinceMutationsFlag ? null : prof.mutation,
            prof.styleId,
          ),
        'render.groundCoverBiosphere',
      );
    }
    for (const t of surfaceTargets) {
      safeApply(() => t.setSurfaceProvince(prof.styleId, pOpts), 'render.surfaceProvince');
    }
  };

  return {
    setFlags(flags) {
      const list = Array.isArray(flags) ? flags : [];
      flagList = list;
      noBiosphereFlag = list.includes('no-tree-of-life');
      noProvinceMutationsFlag = list.includes('no-province-mutations');
    },
    setRing(nextSpec, nextKey) {
      spec = nextSpec;
      key = nextKey;
    },
    setPasses(passes) {
      const nextSurface: SurfaceProvinceTarget[] = [];
      const nextFlora: FloraGrammarTarget[] = [];
      const nextGroundCover: GroundCoverBiosphereTarget[] = [];
      for (const p of passes) {
        if (takesSurfaceProvince(p)) nextSurface.push(p);
        if (takesFloraGrammars(p)) nextFlora.push(p);
        if (takesGroundCoverBiosphere(p)) nextGroundCover.push(p);
      }
      surfaceTargets = nextSurface;
      floraTargets = nextFlora;
      groundCoverTargets = nextGroundCover;
    },
    sync,
  };
}
