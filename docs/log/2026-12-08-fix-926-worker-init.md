# Clean up `startRenderWorker` init failures and pre-start throws (PR 1/2, Refs #926)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** #926 (PR 1/2 — `packages/render/src/worker.ts`; `frame/renderer.ts` follows in PR 2/2 once PR #925 merges)
- **Branch:** `antigravity/fix-926-worker-init`

## What changed

- **`packages/render/src/worker.ts`**
  - Wrapped the full `init()` body (`initObs`, `hooks.onInit`, `SnapshotReader`, `view.listen`, `new Renderer`, and `await r.start()`) inside a single `try / catch` so synchronous pre-start throws no longer produce unhandled promise rejections and still post `{ type: 'fatal', reason }` and clean up resources.
  - Added an early `if (stopped)` guard right after `hooks.onInit` so synchronous `stop()` inside `onInit` skips allocating readers, listeners, and `Renderer`.
  - Assigned `snapshotPort = m.snapshotPort ?? null` before `SnapshotReader` / `view.listen` so even pre-start throws close the snapshot port cleanly.
  - Always calls `r?.destroy()` on `init()` failure (even when `!stopped`), marks terminal `failed = true`, detaches the scope `message` listener, clears `early`, unsubscribes `stopViewListen`, nulls `input`, and closes `snapshotPort` via shared `detachMessageListener()` and `releaseInitResources()` helpers.
  - Guarded `onMessage` with `if (stopped || failed) return;` so post-fatal messages can never keep pushing into `early` or firing `hooks.onRing`.
- **`packages/render/src/worker.test.ts`**
  - Added regression tests covering `r.start()` failure while `!stopped` (verifies `Renderer.destroy()`, `snapshotPort` listener removal & close, scope listener detach, single `{ type: 'fatal' }` post, and ignored post-fatal messages) and synchronous pre-start `view.listen()` throw (zero unhandled rejections, `snapshotPort.close()`, scope listener detach, `{ type: 'fatal' }` post).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 337 files)
- `pnpm --filter @arcward/render exec vitest run --project node src/worker.test.ts`: 1/1 file, 3/3 tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/worker.browser.test.ts src/frame/worker-light.browser.test.ts`: 2/2 files, 2/2 tests PASS
