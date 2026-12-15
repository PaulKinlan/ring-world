# 2026-12-15: Lazy `@arcward/worldgen` in the render worker (#6538)

- **Issue:** #6538 (Refs #5374; proposal #2 of the post-diet bundle audit)
- **Branch:** `antigravity/perf-6538-lazy-render-worldgen`

## Problem
`apps/web/src/workers/render-boot.ts` statically imports `integration/worldgen-link.ts`, which statically imported `@arcward/worldgen` (height sampler, inland water, waterfall networks, overview helpers, generator loading), `ring-biosphere.ts` (tree of life, flora grammars, province mutations) and `seed-carrying/arch-groves.ts` (grove patches). The render worker's Frame-1 static closure therefore carried the `layers`, `worldgen-shared` and `worldgen-optin-shared` chunks plus inlined worldgen code, although no Stage-1 pass takes a worldgen sampler and the overview itself is generated in the worldgen workers.

## Changes
- `apps/web/src/integration/worldgen-render-lazy.ts` (new): the only module naming worldgen runtime values for the render worker; reached only through a dynamic `import()`.
- `apps/web/src/integration/worldgen-lazy.ts` (new): `lazyRenderWorldgen` (one cached dynamic import, retryable after a failed fetch), plus worldgen-free `renderOverviewSize` / `renderOverviewRows`, parity-tested against worldgen's `overviewSize` / `splitOverviewRows`, so overview band dispatch stays synchronous (no added overview latency).
- `apps/web/src/integration/worldgen-height-sampler.ts` (new): `createWorldgenHeightSampler` moved out of `worldgen-link.ts` (re-exported from there), reading worldgen from the source; answers `NaN` (its existing "no answer" value) while not loaded.
- `apps/web/src/integration/worldgen-link.ts`: every worldgen use goes through the source.
  - Ground/height samplers are handed to passes only once worldgen has loaded (never a `NaN` window for consumers); until then passes keep the stand-in ground they already use before their first `onPasses`.
  - Inland water starts once worldgen lands (a newer ring or overview run cancels the deferred start); waterfall focus waits for it; grove patches are applied once it lands (the plain band is uploaded first); non-default ring generators load once it lands.
  - The load starts on first need (sampler takers, waterfalls, inland water, groves, non-canonical biosphere), or one task after the first pass list when nothing needs it yet.
  - `worldgen-link.ts`: `1648 -> 1625` lines; god-file cap tightened `1650 -> 1625`.
- `apps/web/src/integration/ring-biosphere.ts`: the tree-of-life profile waits for worldgen. The canonical `amber-hollow` look is applied at once, with no worldgen, as before; a non-canonical ring (or `?flags=tree-of-life` on the canonical ring) gets its biosphere once worldgen lands. The flag id is still read from worldgen's `TREE_OF_LIFE_FLAG`. A local copy tripped `flag-registry-single-source.test.ts`, which showed the flag was never registered in the Flag Hub; filed as #6543 rather than changed here.
- Tests: `worldgen-lazy.test.ts` (parity, single load, sampler `NaN` until load, deferred sampler wiring, post-pass-list fetch, overview dispatch without worldgen then inland water on landing, dropped deferred inland start on ring change, deferred non-canonical biosphere, immediate canonical look and deferred `?flags=tree-of-life`); `worldgen-link.test.ts` preloads worldgen so the existing suites keep exercising the loaded path; `dev/worklet-dist.test.ts` asserts the built `render-boot` static closure contains no `layers` / `worldgen-shared` / `worldgen-optin-shared` / `worldgen-render-lazy` chunk.

## Measurements
`pnpm --filter @arcward/web build`, then the static-import closure of `render-boot-*.js` in `apps/web/dist/assets`, gzip level 9 per chunk:

| | `20b60d74a` (before) | this branch |
| --- | --- | --- |
| `render-boot` closure | 8 chunks, 438,031 B (427.8 KiB) gz | 5 chunks, 282,896 B (276.3 KiB) gz |
| `render-boot` chunk itself | 89.2 KiB gz | 46.8 KiB gz |
| `layers` / `worldgen-shared` / `worldgen-optin-shared` in closure | 68.6 / 25.2 / 15.3 KiB gz | none |

- Saving: **-155,135 B gz (-151.5 KiB, -35.4%)** off the render worker's Frame-1 static closure ("this branch" measured on the PR head with the latest `main` merged).
- The deferred lazy chunk closure (`worldgen-render-lazy` 44.1 + `layers` 68.6 + `worldgen-shared` 24.9 + `worldgen-optin-shared` 15.3 KiB gz; `core-shared` is already loaded) is fetched after the first pass list or on first need.
- `render-boot` sourcemap sources: `0` files under `packages/worldgen`.
- `dev/worklet-dist.test.ts`: `jsAssets=825` (`<= 830`), `bootClosure=68` (`<= 80`).
