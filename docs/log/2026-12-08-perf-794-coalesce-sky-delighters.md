# 2026-12-08 — Coalesce pre-`sceneCopy` sky passes (`260..< 270`) in `Renderer` (`Refs #794`)

- **Tool / model:** `[antigravity]` (`@render-taa`)
- **Branch:** `antigravity/perf-794-coalesce-sky-delighters` (from `origin/main` `6bbb61b`)
- **Scope:** `packages/render/src/frame/{hifi-hooks.ts,renderer.ts,renderer.browser.test.ts}` + this log (`0` edits outside `packages/render/src/frame/`, `0` `core` edits).

## What was slow and what changed

After `PR #796` (`baa9277`) localized `SkyDelightersPass` (`order = 265`) to frustum-culled instanced quads with `ctx.sharedColorPass?.hasDepth` support, `SkyDelightersPass` still opened a standalone full-resolution `rgba16float` (`loadOp: 'load'`, `storeOp: 'store'`) render pass on Apple Metal 3 (~`0.84–1.14 ms` standalone pass cost on dusk scenes) because `Renderer` only enabled `ColorPassCoalescer` for `[PASS_ORDER.water, PASS_ORDER.resolve)`.

- **`packages/render/src/frame/renderer.ts`**: Added `SKY_COALESCE_START_ORDER = 260` (`SKY_PASS_ORDER` / `HIFI_SKY_PASS_ORDER`) and widened `coalesceHere` to include `[260, PASS_ORDER.sceneCopy)`. `SkyPass` (`260`) or `HifiSkyPass` (`260`) now keeps its `rgba16float` + `depth32float` (`depthReadOnly: true`) pass open for `SkyDelightersPass` (`265`, which resets `setScissorRect` cleanly after drawing) and flushes via `coalescer.flush()` right before `SceneCopyPass` (`270`).
- **`packages/render/src/frame/hifi-hooks.ts`**: Updated `SharedColorPass` JSDoc to document both coalesced bands (`260..< sceneCopy` and `PASS_ORDER.water..< resolve`).
- **`packages/render/src/frame/renderer.browser.test.ts`**: Added `coalesces pre-sceneCopy sky passes (260..269) and flushes before sceneCopy (#794)` WebGPU integration test verifying `sharedColorPass.hasDepth === true` at `265`, flush (`undefined`) at `PASS_ORDER.sceneCopy`, single host `beginRenderPass`, and rendered pixel output.

## Checks (post final code edit)

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint --affected`: **PASS** (`4/4` tasks)
- `pnpm --filter @arcward/render exec vitest run --project node`: **PASS** (`83/83` files, `500/500` tests in `3.12 s`)
- `pnpm --filter @arcward/web build`: **PASS** (`376 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/sky-delighters/pass.browser.test.ts src/sky/pass.browser.test.ts src/atmosphere-hifi/pass.browser.test.ts` (`apple · metal-3`): **PASS** (`4/4` files, `27/27` tests in `2.74 s`)

## Apple Metal 3 Measurements (`1920x1080`, 11-flag stack, `errors: []`)

| Scene | `gpu.sky-delighters` before (`PR #796`) | `gpu.sky-delighters` after | CPU `render.frame` p50 | Errors |
| --- | ---: | ---: | ---: | ---: |
| `ref-long-dusk` | `0.893–1.137 ms` (p50) | **`0.000 ms`** (`p95 0.000`, `max 0.000`, `count: 72`) | `1.817 ms` | `0` |
| `under-the-plate-edge` | `0.000 ms` (p50) | **`0.000 ms`** (`p95 0.000`, `max 0.000`, `count: 65`) | `1.309 ms` | `0` |
