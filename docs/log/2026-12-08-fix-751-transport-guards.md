# 2026-12-08 — Harden `@arcward/transport` bounds, priority ordering, and teardown (`Closes #751`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/fix-751-transport-guards`
- **Issue:** `#751` (`bug, found, size-S`)

## Changes

- `packages/transport/src/job-pool.ts`:
  - `JobPool` constructor normalizes non-finite / `<= 0` `maxInFlightPerWorker` (`Number.isFinite(v) ? Math.max(1, Math.floor(v)) : 1`) so `NaN` cannot lock `this.#max` and stall `#pump()` indefinitely.
  - `JobPool.submit` and `JobPool.reprioritise` coerce non-number / `NaN` priorities via `sanitizePriority` to `Number.POSITIVE_INFINITY` (preserving `-Infinity` / `+Infinity` strict weak ordering) so `IndexedHeap` comparator invariants never break.
  - `JobPool.cancel` wraps in-flight worker `postMessage` cancellation in `try/catch`, and `JobPool.close` uses `try/finally` so dead/detached worker ports never prevent remaining jobs from rejecting with `CancelledError`, `#unlisten` detaching, or `#entries`/`#inFlight` resetting.
  - `serveJobs` guards `jobSkipped` and `jobFailed` error fallback `postMessage` calls via `safePost` so a detached port does not produce an unhandled rejection from `tick.port1.onmessage`.
- `packages/transport/src/channel.ts`:
  - `Channel.request` validates `timeoutMs` (`Number.isFinite(timeoutMs) && timeoutMs >= 0`) before mutating `msg.rid` or `#pending`, rejecting invalid timeouts (`NaN`, negative, `Infinity`) cleanly with `RangeError`.
  - `Channel.reply` early-returns when closed, and `Channel.#replyError` wraps `postMessage` in `try/catch` for detached ports during async `handle()` errors.
- `packages/transport/src/snapshot.ts`:
  - `createSnapshotBuffer` and `SnapshotReader` validate `bytes` as a non-negative safe integer (`RangeError` on `NaN`, negative, fractional, or `Infinity`).
  - `SnapshotReader.receive` guards `null`/non-object payloads cleanly; `SnapshotWriter` copies `opts.ports` in the constructor.
- `packages/transport/src/lifecycle.test.ts`:
  - Added pure-Node regression tests covering `NaN` `maxInFlightPerWorker`, `NaN` priority heap ordering (`submit` & `reprioritise`), throwing `cancel`/`close`/`serveJobs` `postMessage` paths, invalid `Channel.request` `timeoutMs`, post-`close()` `Channel.reply`, throwing `#replyError`, `createSnapshotBuffer`/`SnapshotReader` byte-length validation, `SnapshotReader.receive(null)`, and `SnapshotWriter` ports slice isolation.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm exec turbo run typecheck lint --affected`: **12/12 tasks PASS** (`@arcward/audio`, `@arcward/render`, `@arcward/sim`, `@arcward/transport`, `@arcward/web`, `@arcward/worldgen`).
- `pnpm --filter @arcward/transport test`:
  - Cross-origin isolated (`vitest run`): **8/8 files, 36/36 tests PASS in 1.77 s** (`0` skipped).
  - Copy fallback (`vitest run -c vitest.copy.config.ts --passWithNoTests`): **4/4 files, 25/25 tests PASS in 1.38 s** (`0` skipped).
- `pnpm --filter @arcward/web build` & `pnpm biome check docs/log/2026-12-08-fix-751-transport-guards.md packages/transport/src/`: PASS (`0` errors).
