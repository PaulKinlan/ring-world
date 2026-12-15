# Log: 2026-12-15 — Lazy-load non-Tile-0 job handlers in `@arcward/worldgen` worker (#6433)

- **Issue:** Closes #6433 (Refs #5374 #3)
- **Branch:** `antigravity/perf-6433-worldgen-lazy-jobs` (from `origin/main@e05c6dead`)
- **Author:** `[antigravity render-taa]`

## Context

`packages/worldgen/src/worker.ts` previously called `discoverJobHandlers()` (`import.meta.glob('./**/job.ts', { eager: true })`) directly inside `startWorldgenWorker`, pulling all 8 job handlers into `worldgen-boot` (`411,057 B` raw / `156,702 B` gz9, `4.62 ms` V8 `SourceTextModule` parse) before any worldgen worker could start generating Terrain Tile 0 (`genTile`).

Of those 8 handlers, 5 (`genPlants`, `genTreeMesh`, `genGrovePlants`, `genSectorFeatures`, `genTelescopePatch`) account for `808.8 KB` of `1,046.5 KB` (`77.3%`) of `worldgen-boot` source and are not needed for Frame-1 Tile-0 terrain generation (`trees` and `groundcover` are Stage-2 async after #6422, and `genTelescopePatch` is `?flags=arch-telescope` opt-in only).

## Changes

1. **Lazy non-Tile-0 job dispatch (`packages/worldgen/src/worker.ts`, `worker-registry.ts`, `worker-handlers-eager.ts`):**
   - Extracted shared `JobModule`, `WorldgenJobHandler`, `extractJobHandler`, and `registerJobHandlers` into `worker-registry.ts`.
   - Moved the eager `import.meta.glob('./**/job.ts', { eager: true })` (`discoverJobHandlers`) into `worker-handlers-eager.ts` (re-exported from `worker.ts` so existing callers and direct tests remain unchanged while `worldgen-boot` tree-shakes eager globs out completely).
   - Added `discoverLazyJobHandlers()` in `worker.ts` and wired it as the default registry in `startWorldgenWorker`:
     - Eager: `./terrain/job.ts` (`genTile`), `./water/job.ts` (`genWaterNetwork`), `./overview/job.ts` (`genOverview`).
     - Lazy on first dispatched job (single cached `import()` promise shared across concurrent calls, cleared on transient rejection, zero-overhead direct call once resolved): `genPlants` (`./life/placement/job.ts`), `genTreeMesh` (`./life/shapes/job.ts`), `genGrovePlants` (`./groves/job.ts`), `genSectorFeatures` (`./features/job.ts`), `genTelescopePatch` (`./telescope/job.ts`).
2. **Worker shared chunk isolation (`apps/web/vite.config.ts`):**
   - Extended `WORLDGEN_OPTIN_SHARED_GROUP` (`priority: 8`) with `life/(placement|shapes|wasm)` and `weather` so deferred life/groves helpers stay isolated out of `worldgen-shared` (`worldgen-boot` static closure) and do not spill onto `render-boot`.
3. **Tests (`packages/worldgen/src/terrain/worker.test.ts`):**
   - Added 1:1 `kind` parity check between `discoverLazyJobHandlers()` and `discoverJobHandlers()`, synchronous execution verification for `genTile` / `genWaterNetwork`, end-to-end async resolution of all 5 lazy handlers, concurrent-call load deduplication (`loadCalls === 1`), cached post-load fast path, and retry recovery after transient load rejection.

## Measurements (`pnpm --filter @arcward/web build`, Node `vm.SourceTextModule` median over 21 cold parses)

| Chunk | Before raw / gz9 | Before parse | After raw / gz9 | After parse | Delta |
| --- | --- | --- | --- | --- | --- |
| `worldgen-boot` | `411,057 B` / `156,702 B` | `4.62 ms` | `113,515 B` / `43,076 B` | `1.28 ms` | **`-297,542 B` (`-72.4%`) / `-113,626 B` (`-72.5%`) gz9 / `-3.34 ms` (`-72.3%`)** |
| `layers` | `182,494 B` / `72,385 B` | `2.09 ms` | `182,504 B` / `72,346 B` | `1.79 ms` | `-39 B` gz9 / `-0.30 ms` |
| `worldgen-shared` | `47,519 B` / `19,778 B` | `0.79 ms` | `47,856 B` / `20,040 B` | `0.42 ms` | `+262 B` gz9 |
| Worker entry + `core-shared` | `60,455 B` / `25,317 B` | — | `75,958 B` / `30,976 B` | `0.79 ms` | `detmath/wasm` consolidated into `core-shared` |
| **Total `worldgen-boot` worker closure** | **`701,525 B` / `274,182 B`** | — | **`419,833 B` / `166,438 B`** | **`4.28 ms`** | **`-281,692 B` (`-40.2%`) / `-107,744 B` (`-39.3%`) gz9 per worker** |

- Deferred chunks (`worldgen-optin-shared` `103,342 B` / `39,371 B` gz9 + 5 `job-*` chunks `307 B`–`77,436 B`) load strictly on demand when their job `kind` is first dispatched.
- `worklet-dist.test.ts`: `worklets=34`, `jsAssets=823 <= 825`, `preloads=8`, `bootClosure=72 <= 80`.

## Checks

- `pnpm --filter @arcward/worldgen exec vitest run src/terrain/worker.test.ts`: `4/4` passed.
- `pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`jsAssets=823`, `bootClosure=72`).
- Stage-1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` recorded on PR.
