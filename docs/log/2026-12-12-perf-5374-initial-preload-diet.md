# Initial HTML Preload Diet — `layout` / `wire` / `detmath` / `light` Decoupling (`Refs #5374, Refs #4765`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/perf-5374-initial-preload-diet`
- **Base:** `origin/main` @ `7ad178d16` (includes `PR #5540` & `PR #5541`; measurements compared against `39bc97826` pre-work baseline)
- **Scope:** Deep Sweep Cold-Boot Win Rank #4 (`layout-*.js`, `wire-*.js`, `transform-*.js`, `@arcward/light` clock isolation, `@arcward/detmath` per-module Wasm runtime/payload split) while remaining 100% disjoint from `PR #5540` (`packages/ui/src/panels/*`), `PR #5542` (`workers/worldgen*`, `offline-cache/*`, `models/boot.ts`), and `PR #5547` (`README.md`, `default-flags.ts`, `preferences*`, 21 Bucket-5.3 flags).

## Root Causes Removed from `apps/web/dist/index.html` Preloads

1. **`@arcward/light` WASM & fault modules pulled by `dayFractionAt` / `timeForDayFraction` (`~23.1 kB` min shaved):**
   - `apps/web/src/world.ts` only needed `dayFractionAt` and `timeForDayFraction`, but importing them from `packages/light/src/light.ts` pulled `light/wasm/{bytes,runtime}.ts`, `light/faults/{compile,eval}.ts`, `light/artificial/artificial.ts`, `squares.ts`, and `orbital.ts`.
   - Extracted shared pure finite/object guards into `packages/light/src/guard.ts` and pure day-clock arithmetic (`dayLengthS`, `dayFractionAt`, `timeForDayFraction`, and scheme clock helpers) into `packages/light/src/clock.ts`, exported directly from `packages/light/src/index.ts` and re-exported by `light.ts`/`squares.ts`/`orbital.ts`/`artificial.ts`.
2. **`@arcward/detmath` eager worker-seed & monolithic Wasm payloads (`~29 kB` min shaved):**
   - `apps/web/src/app.ts` statically imported `seedWorkerDetmath` (`./integration/detmath-seed.ts`), forcing all four compiled Wasm payloads (`elem`, `pow`, `rempio2`, `trig`) and all fdlibm TS modules onto the initial HTML preload chunk. Moved worker pre-seeding behind lazy background loading in `apps/web/src/skeleton/lazy-detmath-seed.ts` (workers already fall back seamlessly to self-compilation via `bootstrapSeededWorker` and reuse the pre-compiled seed once loaded).
   - Split `packages/detmath/src/wasm/runtime.ts` and `packages/detmath/wasm/build.ts` per module (`wasm/common.ts`, `wasm/batch-common.ts`, `wasm/elem.ts`, `wasm/elem-batch.ts`, `wasm/pow.ts`, `wasm/trig.ts`, `wasm/bytes-{elem,pow,rempio2,trig}.ts`) so `@arcward/ringspec`'s `{ dexp, dlog }` import only bundles `elem.wasm` (`1` Wasm header instead of `4`), dropping `pow`, `rempio2`, `trig`, and batch runner buffers from `layout-*.js`.
3. **Eager `bare-launchers.ts`, `craft/bridge.ts`, `instant-class-switch/transform.ts`, `gpu-help/text.ts`, and `wire.ts -> world.ts` (`~18 kB` min shaved):**
   - Extracted `BARE_ROOT_LAZY_WORKER_FLAGS` and launcher port/ID types into `apps/web/src/skeleton/bare-launcher-flags.ts` and moved `attachBareRootLaunchers` (`14.6 kB` min) in `apps/web/src/skeleton/wire.ts` behind a dynamic `import('./bare-launchers.ts')` inside `app.started.then(...)`, plus moved `craftUiApi` in `apps/web/src/skeleton/bare-launchers.ts` behind `await import('../craft/bridge.ts')`.
   - Deferred `addressFromView` (`../world.ts`) in `wire.ts` `statusLine` behind `import('../world.ts')` when the skeleton status line mounts.
   - Extracted `appendKeptQueryExtras` into `apps/web/src/skeleton/query-extras.ts` (eliminating `transform-*.js` preload from `index.html`) and extracted `gpuHelpPlatform` / `classifyRenderFatal` / `needsGpuHelp` / `GPU_HELP_NOTE` into `apps/web/src/gpu-help/classify.ts`.

## Measurements (`pnpm --filter @arcward/web build`)

- **Baseline (`origin/main` @ `39bc97826`):** `12` initial JS preload chunks = **`489,335 B` raw / `159,442 B` gz** (`layout-BubP6JRD.js` `164,471 B` raw / `61,648 B` gz, `wire-CoyOCk2Q.js` `37,821 B` raw / `13,019 B` gz, `transform-CGMf2yGn.js` `2,439 B` raw / `1,166 B` gz).
- **After (`antigravity/perf-5374-initial-preload-diet`):** `12` initial JS preload chunks = **`419,903 B` raw / `134,055 B` gz** (`delta: -69,432 B raw / -25,387 B gz`, **`-15.9%` gzip**; `layout-*` `116,726 B` raw / `42,630 B` gz, `wire-*` `12,844 B` raw / `5,150 B` gz, `transform-*` eliminated; HTML (`1,285 B` gz) + JS preload total **`135,340 B` gz** <= `170,000 B` ratchet; embedded `AGFzbQ` Wasm headers in emitted initial HTML JS preloads reduced `4 -> 1`).

## Checks

- Added `apps/web/src/skeleton/initial-preload.test.ts` (`6` tests verifying static import boundaries via Vite `?raw` globs, `@arcward/light` clock round-trip parity, re-export identity, lazy detmath seed behavior, and early `skeleton.stop()` teardown).
- `pnpm --filter @arcward/detmath wasm:check` — passed (`wasm check passed: committed .wasm and src/wasm/bytes*.ts match .wat sources`).
- `pnpm --filter @arcward/web typecheck` + `pnpm --filter @arcward/web lint` (`1424` files) + `vitest run src/skeleton/initial-preload.test.ts` (`6/6`) — passed (`TOTAL_WASM_HEADERS_IN_PRELOADS=1`).
- Pending final commit off-GPU strict check (`TURBO_FORCE=true pnpm check --strict --browser=none`) & Part-2 Chromium check on `[chromium-slot]` (results recorded in PR body & `pnpm check passed` comment on the exact commit SHA).
