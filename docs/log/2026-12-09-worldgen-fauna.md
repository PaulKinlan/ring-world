# Session log — Issue #1267 (`worldgen-fauna`): Procedural fauna lineages, body plans, and deterministic herd/flock tile placement

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-1267-worldgen-fauna`
- **Closes:** `#1267`

## What I built

Implemented `worldgen-fauna` (`docs/tasks/worldgen-fauna.md`, Wave-16 M3 pure Layer-4 API) inside `packages/worldgen/src/fauna/**` + `packages/worldgen/golden/1-dev/fauna.json` + additive alphabetical re-exports strictly between `./ecology/` and `./features/` in `packages/worldgen/src/index.ts`:

- `packages/worldgen/src/fauna/types.ts`:
  - `FAUNA_FLAG = 'fauna'`, `FAUNA_CELL_SIZE_M = 512`, `FAUNA_CELL_CAP = 16`.
  - `FaunaBodyPlan` (`'grazer' | 'glider' | 'shoaler' | 'burrower' | 'construct'`), `FaunaSurface` (`'fur' | 'scale' | 'chitin' | 'feather' | 'ceramic'`), `ActivityCycle`, `FaunaSpecies`, `FaunaCatalog`, `HerdTile` (compact SoA typed arrays `Float64Array`/`Float32Array`/`Uint16Array`/`Uint8Array`/`Uint32Array` with zero per-instance object allocations).
- `packages/worldgen/src/fauna/catalog.ts`:
  - `generateFaunaCatalog(spec, opts?)` descends directly from `generateTreeOfLife(spec, opts)`, uses physical numeric fields only (zero string branching on `ringClass`/`starClass`), scales anatomical `shoulderHeightM` once via `gravityHeightScale(spec.gravityG)` (`(g / g_0)^(-1/3)`), clamps all base & accent linear PBR albedos into `[0.02, 0.65]`, pairs deterministic uint32 `nameSeed`s for `@arcward/address`, ensures every habitat body plan is populated, and emits condition-tied builder `'construct'` variants (`spec.condition`).
- `packages/worldgen/src/fauna/place.ts`:
  - `placeFaunaCell(ctx, catalog, cellS, cellU, seasonPhase, ecology?)` wraps `cellS` modulo `tilesAround(3, spec.circumferenceM)` cleanly across great-ring `s = 0` seams (`9.6e11 m`), sanitizes non-finite `seasonPhase`, blends climate (`climateInto`) + seasonal cycle (`@arcward/detmath` `dcos`) + optional `EcologyGrid` species abundance (`sampleEcologyInto`), and enforces strict habitat invariants (`'grazer'`/`'burrower'`/`'construct'` on dry standable terrain `h >= ctx.waterLevelM`, `'shoaler'` in water `h < ctx.waterLevelM`, `'glider'` aloft with `altAglM >= 15 m`).
- `packages/worldgen/src/fauna/{fauna.test,golden-cases,golden.test,golden.browser.test}.ts` + `packages/worldgen/golden/1-dev/fauna.json`:
  - Unit, gravity scaling, habitat, great-ring seam, `EcologyGrid` depletion, deterministic golden parity (`Node` + `Chromium`), and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Measurements (`measureBudget`, Apple M4 Pro, `runnerFactor = 1.00`)

| Routine | Real budget | Measured Node | Measured Chromium | Notes |
| --- | ---: | ---: | ---: | --- |
| `generateFaunaCatalog` | `< 1.0 ms` | **`0.3047 ms`** (norm `0.3047 ms`) | — | **3.3× under budget** |
| `placeFaunaCell` | `< 1.5 ms` | **`0.2039 ms`** (norm `0.2039 ms`) | **`0.0800 ms`** (norm `0.0800 ms`) | **7.4×–18.7× under budget** |

## Checks run

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm turbo run typecheck lint --affected`: **PASS** (`6/6` tasks, `@arcward/worldgen` `146` files `0` errors)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **PASS** (`34/35` passed, `1` pre-existing skip; `217/218` tests, `29.43 s`, `0` raw `performance.now()`)
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/fauna/golden.browser.test.ts`: **PASS** (`1/1` test in `2.24 s`, bit-exact `golden/1-dev/fauna.json`)
