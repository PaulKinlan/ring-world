# Web layout script sandbox (`#7196`, Design 77 §6)

Contributor: `[antigravity sidekick-sandbox]`

## Goal

Run model-generated layout scripts safely off the main thread in an ephemeral per-script Web Worker
with frozen site inputs, hard resource limits (`<= 24 KB` UTF-8 source, `<= 1.5 s` wall time,
`<= 32 MB` memory, `<= 512` blueprint parts), and strict blueprint validation before returning any
data to the caller.

## Parallel Staging Note

`#7196` depends on `#7187` (`contract-sidekick-build`, draft PR `#7210`) and `#7193`
(`dependency-quickjs-wasm`, draft PR `#7211`). Following `AGENTS.md` parallel staging rules:

- Zero edits outside `apps/web/src/sidekick/sandbox/**` and this log file (no changes to
  `packages/core`, `package.json`, or `pnpm-lock.yaml`).
- `apps/web/src/sidekick/sandbox/contract-mirror.ts` mirrors the `@arcward/core` `Blueprint` v1
  contract (`BLUEPRINT_GRID_M`, `BLUEPRINT_STEP_H_M`, `BLUEPRINT_MAX_PARTS`,
  `BLUEPRINT_MAX_FOOTPRINT_M`, `BLUEPRINT_MAX_HEIGHT_M`, `BUILDING_PART_KINDS`, `isBlueprint`) and
  adds defense-in-depth `validateSandboxBlueprint`. Delete this mirror and switch imports to
  `@arcward/core` once `#7187` merges.
- `apps/web/src/sidekick/sandbox/runtime.ts` defines `SandboxRuntimeAdapter` and
  `createQuickJsRuntimeAdapter` against structural FFI interfaces matching
  `quickjs-emscripten-core` `0.32.0`. Once `#7193` merges, replace `defaultLayoutRuntimeLoader` in
  `layout.worker.ts` with a lazy dynamic import of `quickjs-emscripten-core` and
  `@jitl/quickjs-wasmfile-release-sync`. Never falls back to host `eval` or `new Function`.

## What Was Built

- `apps/web/src/sidekick/sandbox/contract-mirror.ts`: v1 blueprint contract mirror and strict
  plain-object/bounds/part-cap validator (`validateSandboxBlueprint`, `isBlueprint`).
- `apps/web/src/sidekick/sandbox/limits.ts`: hard caps (`24 KiB` UTF-8 source, `1500 ms` wall time,
  `32 MiB` memory, `512 KiB` stack, `512` parts, `256 KiB` JSON output), `prepareSandboxInput`
  validation + `deepFreeze`, and worker request/response message shapes.
- `apps/web/src/sidekick/sandbox/runtime.ts`: 3-step guest isolation (`buildGuestLockdownScript` ->
  independent strict-mode user source evaluation -> `buildGuestFinalizeScript`) stripping
  network/timer/DOM/worker/eval globals, installing deterministic Mulberry32 `Math.random` seeded
  from `site.seed`, freezing intrinsic prototypes and `JSON`/`Object`/`Array`/`Math`, plus
  `createQuickJsRuntimeAdapter` with memory limit, stack limit, interrupt handler, and
  unconditional disposal.
- `apps/web/src/sidekick/sandbox/layout.worker.ts`: single-shot dedicated Web Worker host
  (`createLayoutWorkerHost`) measuring `coldStartMs` and `runMs`, validating output JSON and
  blueprint schema inside the worker, and never using host `eval`.
- `apps/web/src/sidekick/sandbox/runner.ts`: main-thread ephemeral worker harness
  (`runLayoutScript`) checking `AbortSignal`, UTF-8 source cap, and site input BEFORE spawning a
  worker via `createTrustedModuleWorker(new URL('./layout.worker.ts', import.meta.url), 'sidekick-layout-sandbox')`,
  arming a wall-clock timer + abort listener, re-validating blueprints on the host, and
  unconditionally calling `worker.terminate()` on every exit path. Note: `apps/web/dev/shared-workers.ts`
  is outside `#7196` owns (`dev/shared-workers.test.ts` asserts every `?worker&url` import is
  registered in `SHARED_ES_WORKER_ENTRIES`), so wave 60 (`#7205`) should register or allowlist the
  lazy sandbox worker when switching to `?worker&url` for production bundle emission.
- `apps/web/src/sidekick/sandbox/index.ts`: lazy-only public barrel (never imported on default boot).
- `apps/web/src/sidekick/sandbox/sandbox.test.ts`: comprehensive Vitest suite covering limits,
  multi-byte UTF-8 24 KB cap, frozen input, infinite loops, stack blowup, prototype pollution,
  brace-injection, globals probing, oversized outputs, QuickJS FFI adapter mocking, ephemeral
  worker termination, default-page isolation, and a deterministic 54-part village layout script on
  sloped terrain with stream water avoidance.
- `apps/web/src/sidekick/sandbox/sandbox.browser.test.ts`: live Chromium dedicated-worker lifecycle
  test verifying real module worker spawn, timing capture, and clean termination.

## Checks & Measurements

- Node unit suite (`apps/web/src/sidekick/sandbox/sandbox.test.ts`): 16/16 passed in 113 ms
  (including the 54-part deterministic village layout script, infinite-loop timeout, recursive stack
  limit, prototype-pollution & brace-injection defenses, globals-probing check, multi-byte UTF-8
  24 KiB cap, QuickJS FFI mock, and ephemeral worker termination).
- Live Chromium dedicated-worker test (`apps/web/src/sidekick/sandbox/sandbox.browser.test.ts`):
  1/1 passed in 11 ms (real module worker spawn via `createTrustedModuleWorker`, pre-spawn 24 KiB
  rejection, clean `engine_unavailable` response until `#7193` lands, and worker termination).
- Biome check (`apps/web/src/sidekick/sandbox`): 8 files checked, 0 errors.
- `@arcward/web` typecheck: 0 errors.
- Full `pnpm check` result recorded on PR `#7328` for the latest commit SHA.

## 2026-12-21: real QuickJS wired, mirror removed

Merged `main` (contract #7187 via #7347) and #7211 (QuickJS 0.32.0 pin).

- `contract-mirror.ts` became `blueprint-output.ts`: the sandbox's strict output validator and
  cloner, now built on `@arcward/core` limits and types, with core's `isBlueprint` as a last
  gate. The part-kind list is core's 20 kinds with a compile-time check that it matches core
  (not imported from `@arcward/sim`, to keep the worker small).
- The worker is split: `host.ts` (pure, engine-agnostic message handler), `quickjs-engine.ts`
  (static import of `quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`), and
  `layout.worker.ts` (entry that mounts the host with the engine). The engine is imported only
  by the worker entry, so nothing on the page pulls in the Wasm.
- Node test now runs real layout scripts through the real Wasm engine: a valid blueprint, a
  `for (;;) {}` stopped by the interrupt handler as `timeout`, and stripped globals.
- Vitest's browser runner rewrites dynamic `import()` to a helper that does not exist inside
  module workers, and QuickJS loads its FFI that way, so the Chromium test accepts
  `engine_unavailable` there and documents why.
- Production smoke (throwaway, not committed): Vite production build of a page that runs
  `runLayoutScript` with the worker bundled via `?worker&url`, served with
  `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`, in Chromium. Valid script: ok,
  24 ms run (cold). `for (;;) {}` with a 100 ms limit: `timeout`. Page bundle 19 KB; the
  503 KB Wasm and engine glue were emitted only as worker assets. Bundling the worker in the
  game itself stays with #7205.

## 2026-12-21: fixes after independent review

- QuickJS 0.32 aborts its Wasm module in `JS_FreeRuntime` after any stack overflow. The
  adapter now swallows a failing `dispose()` (keeping the result already computed) and drops
  the cached module; the worker entry also posts an `engine_unavailable` result if the handler
  ever rejects, so the host never waits out its timer. New real-engine tests: caught and
  uncaught deep recursion both return `memory_limit` promptly (the Wasm engine can run out of
  host stack before the guest's own catch runs).
- The host-side backstop timer is now `timeoutMs + 2.5 s` (`SANDBOX_COLD_START_GRACE_MS`) so
  fetching and compiling the engine on a cold start is not reported as "too big"; the script's
  own `timeoutMs` is still enforced inside the worker by the interrupt handler.
