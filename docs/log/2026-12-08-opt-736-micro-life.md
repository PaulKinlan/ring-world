# Log: Coalesce post-opaque `ctx.colorView` passes for `gpu.micro-life` (`Refs #736`, PR 1/2)

- **Author:** `[antigravity hydrogen-l-tf-xhigh]`
- **Date:** 2026-12-08
- **Issue:** `Refs #736` (Item 1: `gpu.micro-life`, PR 1/2 — zero overlap with `PR #757`)
- **Scope:** `packages/render/src/frame/{coalesce.ts,coalesce.test.ts,hifi-hooks.ts,renderer.ts,renderer.browser.test.ts}`

## Root-Cause Measurement on Apple Metal 3 (`apple · metal-3`)

1. Baseline 12-flag M1.5 `hifi` + M2 stack (`ref-high-day`, `durationS=4`, `Chrome 159.0.8154.6`, `disable_timestamp_query_quantization`):
   - `hero (2560x1440, high)`: `gpu.micro-life` = **`1.706 ms p50 / 3.009 ms p95`** (`max 3.749 ms`, `n=321`)
   - `laptop (1920x1080, low)`: `gpu.micro-life` = **`0.829 ms p50 / 2.450 ms p95`** (`max 2.820 ms`, `n=343`)
2. Diagnostic `rp.draw(6, 0)` (zero vertices, zero fragments, still opening `ctx.colorView` `loadOp: 'load', storeOp: 'store'` + `ctx.depthView` `depthReadOnly: true`) on `hero`:
   - `gpu.micro-life` STILL measured **`2.548 ms p50 / 3.741 ms p95`** (`n=312`), matching the ratio to `gpu.clouds` (`0.756` vs `0.785`), proving ~96%+ of the cost is TBDR pass load/store + attachment transition overhead rather than billboard vertex/fragment ALU.
3. External Ready `PR #757` (`packages/render/src/micro-life/**`) eliminates the `depthStencilAttachment` `depth32float` load (`1.816/2.415 ms -> 0.433/1.018 ms`), leaving the extra full-res `rgba16float` `loadOp: 'load' / storeOp: 'store'` pass after `CloudsPass.compPass`.

## Changes (PR 1/2 — Disjoint Frame Infrastructure)

1. **`packages/render/src/frame/hifi-hooks.ts`**:
   - Added `SharedColorPass` (`{ encoder: GPURenderPassEncoder; hasDepth: boolean }`) and `HifiFrameContext.sharedColorPass`.
2. **`packages/render/src/frame/coalesce.ts`**:
   - Added zero-per-frame-allocation `ColorPassCoalescer` that keeps eligible (`PASS_ORDER.water`..`< resolve`, single `ctx.colorView` target, `storeOp: 'store'`, no MSAA resolve/occlusion, no depth discard) render passes open across adjacent passes after the owner calls `.end()`, exposing `ctx.sharedColorPass` and flushing `.end()` automatically before any compute pass, copy operation, non-matching `beginRenderPass`, `resolve`, or frame end, and dropping cleanly via `abandon()` on throw.
3. **`packages/render/src/frame/renderer.ts`**:
   - Wired `ColorPassCoalescer` around the main ordered pass loop (`PASS_ORDER.water`..`< resolve`), flushing cleanly before `resolve` / `post` / `tonemap` and abandoning safely on pass errors.
4. **Tests (`coalesce.test.ts`, `renderer.browser.test.ts`)**:
   - Added pure-Node unit tests for deferred `.end()`, `hasDepth` propagation, auto-flushing on compute/copy/non-matching passes, unended-pass recovery, and `abandon()` on error.
   - Added real WebGPU Metal 3 test in `renderer.browser.test.ts` verifying both `hasDepth: false` (`CloudsPass` pattern) drawing directly into the deferred pass and `hasDepth: true` (`Atmosphere` pattern) propagation.

## Verification (`origin/main@a39367a` merged, `0` edits in `packages/render/src/micro-life/**`)

- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (**81/81 files, 480/480 tests in `2.78 s`**, including `src/frame/coalesce.test.ts` `3/3`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/frame/hifi.browser.test.ts src/frame/capture.browser.test.ts src/frame/worker.browser.test.ts src/frame/worker-light.browser.test.ts src/device/vram.browser.test.ts src/clouds/pass.browser.test.ts src/atmosphere-hifi/pass.browser.test.ts` (Apple M4 Pro Metal 3): **8/8 files, 25/25 tests PASS in `7.33 s`**, `0` WebGPU validation errors (captured right before final `origin/main` merge, zero conflicting files in `src/frame/`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm exec biome check packages/render/src/frame/ docs/log/2026-12-08-opt-736-micro-life.md`: PASS (`30` files, `0` issues)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run build`: PASS (`313 ms`)

## Next Step (PR 2/2)

Once `PR #757` merges onto `main`, wire `MicroLifePass` (`packages/render/src/micro-life/pass.ts`) to draw directly into `ctx.sharedColorPass` (`!shared.hasDepth`) so `gpu.micro-life` drops the remaining `0.433 / 1.018 ms` full-res `rgba16float` TBDR `loadOp: 'load' / storeOp: 'store'` pass down to `0.000 ms`.
