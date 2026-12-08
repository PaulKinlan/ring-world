# 2026-12-08 — fix-389: exact whole-frame GPU sum callback on `GpuTimer`

- **Agent:** `[antigravity gemini-pro-next]`
- **Issue:** `#389` (`found`, `size-S`)
- **Branch:** `antigravity/fix-389-gpu-timer-total` (off green `6b6a400`; holding merge until `main-red` `#395` closes)

## What changed (strictly 3 files)

- `packages/render/src/device/gpu-timer.ts`: added optional third constructor argument `onFrameTotal` and `setOnFrameTotal(cb: ((totalMs: number) => void) | null)` so callers (specifically `Renderer` / dynamic resolution in `#152` + `#157`) receive the exact summed GPU duration in milliseconds across all timed segments on each completed readback. Invoked **after** `rb.buffer.unmap()` and resetting `rb.state = 0` so a throwing callback cannot leave a ring slot mapped, cleared in `destroy()`, zero heap allocations, and does **not** emit the reserved `gpu.frame` histogram metric.
- `packages/render/src/device/gpu-timer.test.ts`: added unit test asserting the exact millisecond sum across multi-pass segments (including 32-bit wrap and clearing/replacing via `setOnFrameTotal`) and confirming no `gpu.frame` histogram record is emitted.
- `docs/log/2026-12-08-fix-389-gpu-timer-total.md`: this log.

## Follow-up

- Once this PR merges to `main`, PR `#368` (`#152 render-hifi-integration`) will merge `origin/main`, wire `timer.setOnFrameTotal(...)` directly into `Renderer`, and delete its `packages/render/src/frame/gpu-total.ts` histogram-bucket estimator workaround.

## Verification

- `pnpm exec biome check packages/render/src/device/gpu-timer.ts packages/render/src/device/gpu-timer.test.ts`: PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node src/device/gpu-timer.test.ts`: PASS.

## Review round 1 fix

- Addressed Copilot thread `PRRT_kwDOWKvz287BO3cA` in `packages/render/src/device/gpu-timer.test.ts`: awaited `Promise.resolve()` before each `drain()` so queued `mapAsync().then(...)` readbacks settle before `flushAll()`, and added an assertion that `gpu.prepass` was actually flushed right beside checking `gpu.frame` is absent.
