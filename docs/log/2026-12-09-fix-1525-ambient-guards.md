# 2026-12-09 — Fix #1525: Ambient HorizonBaker compute guard, AmbientPass blit beginRenderPass view cleanup, and gtao.wgsl normalize/pow/dims guards

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** #1525
- **Branch:** `antigravity/fix-1525-ambient-guards`

## What changed

1. **`packages/render/src/ambient/horizon.ts`**
   - Wrapped `HorizonBaker.encode()`'s `encoder.beginComputePass({ label: 'ambient horizon bake' })` in `try / finally { cpass.end(); }`.
2. **`packages/render/src/ambient/pass.ts`**
   - Moved `ctx.encoder.beginRenderPass(this.#blitPassDesc)` inside `try` (`let rpass: GPURenderPassEncoder | null = null`) so `#blitAttachment.view` is cleared in `finally` even when `beginRenderPass` throws.
3. **`packages/render/src/ambient/gtao.wgsl`**
   - Added `safeNormalize3(v, fallback)` (`inverseSqrt(max(l2, 1e-12))` + `select(..., l2 > 1e-10)`) for `V` and `N`, and guarded `orthoDir` and `sliceAxis` against zero-length vectors (`continue` on degenerate slice) so `NaN` cannot poison `r32uint` half-float AO or persist in temporal `historyPrev`.
   - Replaced eager `select(pow(rawAo, cfg.grading.x), ...)` with `select(0.0, pow(max(rawAo, 1e-6), max(cfg.grading.x, 0.01)), rawAo > 1e-6)` to eliminate WGSL undefined behavior when `rawAo <= 0.0`.
   - Clamped `maxFull` and `maxHalf` via `max(... - vec2<i32>(1), vec2<i32>(0))` and floored reciprocal `dims` denominators with `max(..., 1.0)`.
4. **Tests**
   - `packages/render/src/ambient/horizon.test.ts`: verified `HorizonBaker.encode()` closes its compute pass via `try/finally` on `dispatchWorkgroups` throw.
   - `packages/render/src/ambient/gtao.test.ts`: verified `AmbientPass` clears `#blitAttachment.view` in `finally` across both draw throws and `beginRenderPass` throws, plus `gtao.wgsl` static guard assertions.

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render run typecheck` — PASS
- `pnpm --filter @arcward/render run lint` — PASS (`428` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/` — PASS (`3/3` files, `20/20` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts` — PASS (`1/1` file, `7/7` tests, `flat-plane warm encode CPU = 0.013 ms`, `0` WebGPU errors)
