# 2026-12-08 · fix(transport): guard Channel.send and JobPool.broadcast after close(), clear handlers, and reject frozen requests asynchronously (`Closes #885`)

- **Tool / model:** Antigravity (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-885-transport-guards`
- **Issue:** `Closes #885`

## Changes

- `packages/transport/src/channel.ts`:
  - Guarded `Channel.send()` and `Channel.on()` with `if (this.#closed) return ...` matching `request()`, `reply()`, `#replyValue()`, and `#replyError()`.
  - Cleared `this.#handlers` inside `Channel.close()` so listener closures are not retained after shutdown.
  - Wrapped `(msg as Out & { rid: number }).rid = id` inside `try/catch` in `Channel.request()`, returning `Promise.reject(e)` asynchronously on frozen/non-extensible message objects without allocating timers, abort listeners, or pending entries.
- `packages/transport/src/job-pool.ts`:
  - Guarded `JobPool.broadcast()` with `if (this.#closed) return;` so broadcasts after `JobPool.close()` are safe no-ops.
- `packages/transport/src/lifecycle.test.ts`:
  - Added TDD regression tests covering frozen `Channel.request()` async rejection, `Channel.send()` / `Channel.on()` after `close()`, `#handlers.clear()` verification via a sticky port, and `JobPool.broadcast()` after `close()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/transport run typecheck`: PASS
- `pnpm --filter @arcward/transport run lint`: PASS (`0` issues)
- `pnpm --filter @arcward/transport exec vitest run --project node`: PASS
- `pnpm --filter @arcward/transport exec vitest run --project chromium-isolated`: PASS
