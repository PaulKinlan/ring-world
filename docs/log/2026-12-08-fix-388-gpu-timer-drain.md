# Fix #388: Replace fixed 10 ms sleep in `gpu-timer.test.ts` with a `MessagePort` FIFO barrier

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #388 (`packages/render/src/device/gpu-timer.test.ts`)
- **Branch:** `antigravity/fix-388-gpu-timer-drain`
- **Contracts changed:** None.

## Changes
- `packages/render/src/device/gpu-timer.test.ts`: verified `flushAll()` (`packages/obs/src/recorder.ts:180-194`) calls `port.postMessage(msg)` synchronously onto `channel.port1`. Replaced `await new Promise((r) => setTimeout(r, 10))` inside `drain()` with a sequential `{ __drain: id }` sentinel posted immediately after `flushAll()` and resolved inside `channel.port2.onmessage` without recording it into `records`. Strict `MessagePort` FIFO ordering guarantees every flushed `ObsPortMessage` has landed — for both positive and empty/negative assertions (such as checking `gpu.frame` is absent) — regardless of host CPU load, with zero timer sleep.

## Verification
- `pnpm --filter @arcward/render exec biome check src/device/gpu-timer.test.ts`: PASS
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/device/gpu-timer.test.ts`: PASS (5/5)
- `node tools/check/src/cli.ts`: PASS
- Full affected suite verified on GitHub Actions CI `check` (zero Mac GPU usage).
