# 2026-12-10 — `perf-4765-worldgen-lazy-generators` (`Refs #4765`)

- **Tool / Model:** Antigravity (`render-post`, `auto` / Gemini Pro Next)
- **Issue:** Refs `#4765` (Lazy non-default `@arcward/worldgen` generators + `"sideEffects": false` + narrow worker shims)
- **Branch:** `antigravity/perf-4765-worldgen-lazy-generators` (off green `origin/main` `e94ac091e`)

## Problem

Every browser worker and main-thread bundle touching `@arcward/worldgen` duplicated all **26 non-default world generators** (`~650 kB` TS + `11` embedded WASM kernels) even on bare `/` (`ring-v1`) because:
1. `packages/worldgen/package.json` lacked `"sideEffects": false`.
2. `packages/worldgen/src/generators/registry.ts` statically imported all 27 generators and mutated `worldGeneratorStore` at module top level.
3. `terrain/job.ts`, `overview/job.ts`, and `life/placement/job.ts` carried bare side-effect imports (`import '.../generators/registry.ts'`).
4. `worldgen.ts`, `world-probe.worker.ts`, and `site-worker.ts` used dynamic namespace `await import('@arcward/worldgen')`, defeating Rolldown tree-shaking.
5. UI panels (`world-lab`, `ring-minimap`, `photo-studio`, `mcp-connect`) imported `listWorldGenerators()` even though they only needed lightweight `{ id, label, summary, supportsEnds }` catalog metadata.

## What Changed

### 1. `@arcward/worldgen` (`"sideEffects": false` + pure lazy generator loading)
- **`packages/worldgen/package.json`:** Added `"sideEffects": false` (verified 0 top-level side effects across all 479 non-test source files).
- **`packages/worldgen/src/generators/oneill-banded-math.ts`:** Extracted pure Option B strip-phase helpers (`resolveCylinderBandPairs`, `isWindowStrip`, `sampleWindowBand`, `stripPhaseAt`, constants) from `oneill-banded-v1.ts` so callers checking strip geometry never drag in the 25 kB generator.
- **`packages/worldgen/src/generators/dispatch.ts`:** Added pure `resolveGeneratorIdForSpec(spec)` returning `null` on canonical `ring-v1` fast path and the canonical non-default id for explicit generators or closed cylinders (`ends === 'caps'`).
- **`packages/worldgen/src/generators/store.ts`:** Pure, side-effect-free registry operations (`registerWorldGenerator`, `unregisterWorldGenerator`, `hasWorldGenerator`, `getWorldGenerator`, `generatorForSpec`, `listRegisteredWorldGenerators`) importing only `ringV1Generator` (~1 kB).
- **`packages/worldgen/src/generators/lazy.ts`:** Non-eager `import.meta.glob(['./*-v1.ts', '!./ring-v1.ts'])` single-generator loader (`ensureWorldGenerator`, `ensureGeneratorForSpec`, `needsWorldGeneratorLoad`, `isBuiltinWorldGeneratorId`, `loadAllWorldGenerators`) + lightweight `listWorldGeneratorMeta()` (0 non-default generators instantiated, 0 `#8544` IP hits). Deduplicates concurrent loads per id and clears failed entries so retries succeed cleanly.
- **`packages/worldgen/src/generators/registry.ts`:** Removed all top-level `worldGeneratorStore.set(...)` mutations; exports explicit synchronous `registerAllWorldGenerators()` and `listWorldGenerators()` (idempotent first-call seed) for `@arcward/collector` / Node tools / tests while keeping module evaluation 100% side-effect-free.
- **`packages/worldgen/src/generators/public.ts`:** Exports pure store ops from `./store.ts`, lazy loader & metadata from `./lazy.ts`, `resolveGeneratorIdForSpec` from `./dispatch.ts`, and Option B math helpers from `./oneill-banded-math.ts` while preserving every existing public export.
- **`packages/worldgen/src/{terrain/job.ts, overview/job.ts, life/placement/job.ts}`:** Removed the 3 bare side-effect `import '.../generators/registry.ts'` statements.
- **`packages/worldgen/src/worker.ts`:** On `setRing(spec)`, keeps bare `/` `ring-v1` 100% synchronous (`0` Promises allocated) and lazily pre-warms + awaits `ensureGeneratorForSpec(spec)` before executing jobs when `needsWorldGeneratorLoad(spec)` is true.
- **`packages/worldgen/src/generators/lazy.test.ts`:** Unit tests verifying cold empty store, single-generator on-demand loading & deduplication, 1:1 `listWorldGeneratorMeta()` parity with all 27 live generators, and end-to-end `startWorldgenWorker` lazy loading on `topopolis-v1`.

### 2. Browser Workers, UI Metadata & Collector
- **`apps/web/src/workers/{worldgen,worldgen-boot}.ts`**, **`apps/web/src/audio/{world-probe.worker,world-probe-worldgen-boot}.ts`**, **`apps/web/src/models/{site-worker,site-worker-boot}.ts`:** Replaced dynamic namespace `import('@arcward/worldgen')` traps with narrow static-import boot shims inside `bootstrapSeededWorker` (preserving `@arcward/detmath` seeding order) and added `needsWorldGeneratorLoad` / `ensureGeneratorForSpec` on-demand loading on ring changes.
- **`apps/web/src/integration/{start-view-worker,worldgen-link}.ts`:** Added `needsWorldGeneratorLoad` / `ensureGeneratorForSpec` on-demand loading for non-default generators while keeping bare `/` `ring-v1` synchronous.
- **`apps/web/src/{world-lab/boot,ring-minimap/diagram,photo-studio/model,mcp-connect/boot}.ts`:** Switched `listWorldGenerators()` -> `listWorldGeneratorMeta()`.
- **`apps/web/src/skeleton/bundle-diet.test.ts`:** Locked `packages/worldgen/package.json` `"sideEffects": false`.
- **`apps/collector/src/mcp/world-session.ts`:** Added explicit `registerAllWorldGenerators()` in `resolveRingRuntime` so cold Cloudflare Worker requests hitting `world-session` directly before `catalog.ts` have all 27 built-in generators available synchronously.
- **`packages/sim/src/worker.ts` & `worker.test.ts` (post-`#4786` merge):** Added `needsWorldGeneratorLoad` / `ensureGeneratorForSpec` on `channel.on('setRing')` with a stale-sequence `ringLoadSeq` guard and 100% synchronous fast path on bare `/` `ring-v1`, plus unit test verifying lazy `topopolis-v1` loading and exact ground parity.

## Exact Bundle Impact (`apps/web/dist/assets`, `420abfdb1` vs branch, `pnpm --filter @arcward/web build`)

All 6 bare-`/` browser worker static closures now leak **`0`** non-default generators (`156` = `26 × 6` tiny per-generator lazy chunks emitted on demand; `0` new `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings):

| Worker / Bundle (Bare `/` Static Closure) | Before (`420abfdb1`) | After (Lazy Generators) | Delta |
| --- | --- | --- | --- |
| **`world-probe` worker** (`world-probe.worker` + boot) | `1,109.3 kB` raw / `385.9 kB` gz | **`409.8 kB` raw / `152.2 kB` gz** | **`-699.5 kB` raw / `-233.7 kB` gz (`-60.6%`)** |
| **`sim` worker** (`sim` + boot) | `1,328.8 kB` raw / `449.5 kB` gz | **`959.0 kB` raw / `337.4 kB` gz** | **`-369.8 kB` raw / `-112.1 kB` gz (`-24.9%`)** |
| **`start-view` worker** (`start-view` + `start-view-worker`) | `622.4 kB` raw / `206.3 kB` gz | **`270.2 kB` raw / `103.6 kB` gz** | **`-352.2 kB` raw / `-102.7 kB` gz (`-49.8%`)** |
| **`site-worker`** (`site-worker` + boot) | `626.9 kB` raw / `206.9 kB` gz | **`275.2 kB` raw / `105.1 kB` gz** | **`-351.7 kB` raw / `-101.8 kB` gz (`-49.2%`)** |
| **`render` worker** (`worldgen-link` + `tinter` static closure) | `767.8 kB` raw / `261.1 kB` gz | **`427.5 kB` raw / `162.8 kB` gz** | **`-340.3 kB` raw / `-98.3 kB` gz (`-37.6%`)** |
| **`worldgen` worker** (`worldgen` + `worldgen-boot`) | `745.3 kB` raw / `253.3 kB` gz | **`422.3 kB` raw / `159.0 kB` gz** | **`-323.0 kB` raw / `-94.3 kB` gz (`-37.2%`)** |
| **Total across all 6 bare-`/` workers** | **`5,200.5 kB` raw / `1,763.0 kB` gz** | **`2,764.0 kB` raw / `1,020.1 kB` gz** | **`-2,436.5 kB` (`-2.38 MB`) raw / `-742.9 kB` gz (`-42.1%`)** |
| Main-thread `@arcward/worldgen` lazy chunk (`src-*.js`) | `1,018.5 kB` raw / `356.6 kB` gz | **`565.5 kB` raw / `206.3 kB` gz** | **`-453.0 kB` raw / `-150.3 kB` gz (`-42.1%`)** |

## Verification

### Off-GPU Checks (Draft Push / Part-1 Audit)
- `packages/worldgen/src/generators/lazy.test.ts --repeats 10`: **`4/4` × 10 PASS** (`728 ms`, `0` flakes).
- Full off-GPU `pnpm check --browser=none --no-shared-browser`: **`19/19` repo checks** (incl. `ip-hygiene`, `exports`, `imports`, `layers`, `determinism`, `wasm-budget`, `test-hygiene`, `pr-quality-guards`), **`14/14` affected Turbo tasks**:
  - `@arcward/worldgen`: `lint` (`479` files), `typecheck`, `test:node` **`127 passed | 1 skipped (128)` / `689 passed | 1 skipped (690)`**
  - `@arcward/sim`: `lint` (`362` files), `typecheck`, `test:node` **`84 passed | 1 skipped (85)` / `640 passed | 1 skipped (641)`**
  - `@arcward/collector`: `lint` (`107` files), `typecheck`, `build` (`collector dry-run build passed`), `test:node` **`37/37` / `291/291`**
  - `@arcward/web`: `lint` (`992` files), `typecheck`, `build`, `test:node` **`278/278` / `1,565/1,565`**
- Queued in `[chromium-slot QUEUE]` for full uncached `pnpm check` (`@arcward/worldgen:test:browser`, `@arcward/sim:test:browser`, `@arcward/web:test:browser`).

### Full `[chromium-slot]` Verification (Post-`origin/main` `8afa40e16` Merge)
- Merged cleanly through latest `origin/main` `8afa40e16` (post-`#4784`, `#4786`, `#4789`, `#4791`, `#4795`, `#4803`, `#4815`, `#4816`, `#4819`, `#4821`) with `0` conflicts and `0` non-log code/test delta vs audited `ed5c769a3`.
- Full uncached `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on **`88e5afe5e`**: **`pnpm check passed on 88e5afe5e in 87 s`**:
  - `19/19` repo checks PASS in `2.9 s`.
  - `14/14` affected Turbo tasks PASS in `44.0 s`:
    - `@arcward/worldgen:test:node`: **`128 passed | 1 skipped (129)` files / `694 passed | 1 skipped (695)` tests**
    - `@arcward/sim:test:node`: **`85 passed | 1 skipped (86)` files / `650 passed | 1 skipped (651)` tests**
    - `@arcward/collector:test:node`: **`38/38` files / `304/304` tests** + `collector dry-run build`
    - `@arcward/web:test:node`: **`279/279` files / `1,574/1,574` tests** + `vite build`
  - **`0 cached` across all `3/3` browser suites (`39.6 s`):**
    - `@arcward/worldgen:test:browser`: **`22/22` files / `33/33` tests PASS**
    - `@arcward/sim:test:browser`: **`1/1` file / `3/3` tests PASS**
    - `@arcward/web:test:browser`: `chromium-isolated` **`97/97` files / `258/258` tests PASS** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests PASS**
