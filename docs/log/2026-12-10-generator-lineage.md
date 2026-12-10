# 2026-12-10: generators inherit from a parent

Tool: Claude (Sonnet 5.5), working with the fork owner.

Registering a derived generator costs an entry in every per-generator map, each a copy of the parent's that then drifts. `packages/worldgen/src/generators/lineage.ts` holds `GENERATOR_PARENTS` (the one place a derived generator names its parent) and the lookups every map uses: `resolveByLineage` returns a generator's own entry, else its nearest ancestor's re-tagged with the derived id (cached, frozen), `hasByLineage` says whether any of the lineage has an entry, and `lineageKeys` and `lineageValues` list derived generators in the maps' exported lists.

Fourteen worldgen maps (caves, climate, ecology, fauna, features, life placement, tree of life, lore, model sites, overview, transit, volume, water, weather) resolve through it, so a derived generator needs an entry only where it differs. `GENERATOR_PARENTS` ships empty: the change that registers a derived generator adds its one line (the topopolis does, `'topopolis-v1': 'oneill-habitat-v1'`) and can then drop its copied entries. Every helper takes an optional parents map, which is how the tests exercise a synthetic lineage. The `apps/web` and `apps/collector` maps hold display text and need delta entries, a separate step.

Checked locally: `tsc` and `biome` clean, and the profile, option-b and lineage test files pass.
