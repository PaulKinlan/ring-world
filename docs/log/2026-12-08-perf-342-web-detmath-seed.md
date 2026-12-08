# Closes #342 (part 2): Forward pre-compiled `@arcward/detmath` Wasm modules to `apps/web` workers

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #342 (follows merged PR #407 `47f5b3b` in `@arcward/detmath` and PR #423 `9d9d126` workspace link in `apps/web/package.json`)
- **Branch:** `antigravity/perf-342-web-detmath-seed`
- **Contracts changed:** None (`packages/core` untouched; strictly inside `apps/web/`).

## Changes
- `apps/web/src/integration/detmath-seed.ts`:
  - `seedWorkerDetmath(worker)`: compiles the four `<= 4 KiB` `@arcward/detmath` modules at most once in the caller thread via `getDetmathWasmModules()` (without instantiating unused modules or allocating batch scratch views; memoized in `cachedModules`) and posts `{ __arcwardDetmathSeed: true, modules }` via structured-clone `postMessage` before the worker receives its protocol `init` message. Catches compile/clone failures cleanly so workers fall back to lazy self-compilation.
  - `isDetmathSeedMessage(value)`: verifies the sentinel marker and checks all four entries (`elem`, `pow`, `rempio2`, `trig`) are `WebAssembly.Module` instances so malformed payloads cannot occupy module slots.
  - `installDetmathSeedListener(scope)`: attaches a one-shot `message` listener before each worker's protocol startup handler. If the first message is a valid seed payload, installs the modules with `seedDetmathWasmModules`, stops immediate propagation, and detaches; if unseeded, leaves the message propagating untouched and detaches immediately (zero steady-state dispatch overhead).
- Spawn sites updated: `defaultWorkers` in `apps/web/src/app.ts`, `benchWorkers` in `apps/web/src/bench/entry.ts`, and `runInWorker` in `apps/web/src/integration/start-view-client.ts` (seeding right inside real worker creation avoids sending unexpected non-protocol messages to fake `WorkerFactory` stubs injected in tests).
- Worker entries updated (calling `installDetmathSeedListener()` prior to `start*Worker`): `apps/web/src/workers/{render,sim,worldgen,start-view}.ts` and `apps/web/src/bench/workers/{render,sim}.ts`.
- Tests: added `apps/web/src/integration/detmath-seed.test.ts` (5 tests covering cached reuse, throwing `postMessage` fallback, malformed payload rejection, `MessageChannel` seed consumption + follow-up passthrough, and unseeded first-message passthrough + detach) and updated `apps/web/src/integration/start-view.test.ts` to assert `start-view` worker seeding arrives strictly before the search request.

## Measurements (Node v25.3.0)
- `getDetmathWasmModules()` once per page lifetime: `0.425 ms` cold (all 4 modules compiled, 0 instantiated), `0.0028 ms` cached for each subsequent spawned worker.
- Production bundle (`pnpm --filter @arcward/web build`, `1.15 s`): shared `@arcward/detmath` runtime chunk `15.23 kB` (`7.04 kB` gzip), `start-view-client` `1.95 kB` (`0.93 kB` gzip), `wire` `117.48 kB` (`42.82 kB` gzip).

## Verification
- `pnpm --filter @arcward/web lint`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/web exec vitest run src/integration/detmath-seed.test.ts src/integration/start-view.test.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
- `node tools/check/src/cli.ts`: PASS
- Full browser suite (isolated + copy fallback) verified on GitHub Actions CI `check` (keeping the Mac GPU lock free for rendering tasks).

## Round 2 (Copilot review feedback)
- `apps/web/src/integration/detmath-seed.ts` & all 6 worker entries (`apps/web/src/workers/{render,sim,worldgen,start-view}.ts`, `apps/web/src/bench/workers/{render,sim}.ts`): replaced `installDetmathSeedListener()` + static worker imports with `bootstrapSeededWorker(loadAndStart, scope)` calling dynamic `import(...)` only after the first message arrives, so `seedDetmathWasmModules` populates all four slots (`elem`, `pow`, `rempio2`, `trig`) *before* `packages/noise/src/lattice.ts:33-37` evaluates `dcos`/`dsin` at module load time (Copilot thread `PRRT_kwDOWKvz287BQNZk`). Protocol messages arriving during unseeded start or while dynamic imports resolve are buffered (preserving `ports`) and replayed via synchronous `dispatchEvent(new MessageEvent('message', ...))` in strict FIFO order once startup completes.
- `apps/web/src/integration/detmath-seed.test.ts`: verified `seedDetmathWasmModules` fires strictly before `loadAndStart`, buffered + subsequent messages replay in FIFO order with `ports` intact, unseeded workers still start cleanly and replay from message 0, and none of the 6 worker entry files contain static runtime imports of worldgen/sim/render/noise/worldgen-link/start-view-worker.
