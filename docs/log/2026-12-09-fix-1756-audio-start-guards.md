# 2026-12-09 — Fix audio/start pending override coalescing, detached-port stats rejection & setVolume fallback (#1756)

**Tool / model:** Antigravity (`gemini-4-neon`), worker `@water-border`
**Issue:** #1756
**Branch:** `antigravity/fix-1756-audio-start-guards`

## What changed
- `packages/audio/src/start.ts`:
  - Coalesced pending `{ type: 'override' }` messages in-place during `ctx.audioWorklet.addModule()` startup (resetting index in `teardown()` and before flush) while preserving all `{ type: 'stats' }` requests.
  - Guarded `node.port.postMessage()` in `send()` (returning `boolean`) and during pending queue flush so detached-port `stats()` deletes its `waiting` entry and rejects cleanly instead of leaking an unresolved Promise.
  - Wrapped `output.gain.value = safe` fallback in `try/catch` inside `setVolume()`.
- `packages/audio/src/start.test.ts`:
  - Added regression test verifying pending `override` coalescing preserving the final value and queued `stats()`, plus clean rejection when `node.port.postMessage()` throws on a detached port.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/audio lint`: PASS (`biome check .`, `122` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run src/start.test.ts`: PASS (`6/6` tests)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/start.browser.test.ts`: PASS (`7/7` tests, `5.71 s`)
