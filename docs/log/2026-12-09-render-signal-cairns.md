# 2026-12-09 — render-signal-cairns (`#1684`)

- **Tool & model:** `[antigravity gemini-flash-next]` (`render-sky` worker)
- **Issue:** `#1684` (`feat(render/signal-cairns): WebGPU stacked stone signal cairns & subtle warm beacon lanterns (?flags=signal-cairns)`)
- **Task Spec:** `docs/tasks/render-signal-cairns.md`
- **Branch:** `antigravity/feat-render-signal-cairns`

## What I did

Implemented Wave M4-B **`render-signal-cairns`** behind `?flags=signal-cairns` (`SIGNAL_CAIRNS_FLAG = 'signal-cairns'`, `SIGNAL_CAIRNS_PASS_ORDER = 328`), strictly inside `packages/render/src/signal-cairns/**` + `docs/tasks/render-signal-cairns.md` (`0` edits to `packages/render/src/index.ts`, `frame/**`, `packages/core`, or `pnpm-lock.yaml`):

1. `packages/render/src/signal-cairns/types.ts`:
   - `SIGNAL_CAIRN_MAX_DISTANCE_M = 20_000`, `SIGNAL_BEACON_MAX_DISTANCE_M = 500_000`, `SIGNAL_CAIRN_MAX_INSTANCES = 64`, `SIGNAL_CAIRN_WCAG_PULSE_HZ = 0.25`.
   - Zero-alloc `packSignalCairnsInto`: `deltaPosS` toroidal seam wrap across `s = 0`, `cylinderCamRelPos` local curvature projection, nearest-64 selection + back-to-front insertion sort for clean premultiplied alpha blending.
2. `packages/render/src/signal-cairns/cairns.wgsl`:
   - Renders 4-tier stacked stone Trail Cairns and taller Signal Beacons crowned by subtle warm lantern halos under premultiplied alpha blending (`one / one-minus-src-alpha`), explicit `depthDims > 0` bounds & reversed-Z `depthTex` testing, `centerClip.w <= 1e-6` culling, `safeNorm3`, zero `pow(0, y)` UB, and `prefers-reduced-motion` stationary luminescence (`pulseHz = 0`).
3. `packages/render/src/signal-cairns/pass.ts`:
   - Auto-discovered via `discoverPasses()`, zero-draw skips (`inactive`, `empty`, `none-in-range`, `zero-viewport`), `#initToken` async preemption fence, sync pipeline fallback, post-compile `paramsBuffer` + OOM cleanup, finite `targets` fallback, `try/finally` standalone pass view cleanup, and depthless `sharedColorPass` coalescing.
4. `packages/render/src/signal-cairns/{pass.test.ts,pass.browser.test.ts}`:
   - Pure Node (`discoverPasses`, seam wrap, `20 km`/`500 km` culling, lifecycle guards, Rule-9 `measureBudget`) and Chromium WebGPU verification (`empty` skip, cairns/beacons lighting, `reducedMotion`, reversed-Z near occlusion, depthless coalescing).

## Verification & measurements

- `pnpm biome check --write packages/render/src/signal-cairns/`: `4/4` clean (`0` errors/warnings)
- `pnpm --filter @arcward/render exec vitest run --project node`: `121/121` files (`773/773` tests) PASS
  - `[render-signal-cairns] encode(80->64)`: `0.0636 ms` (`factor 1.00`, real budget `0.30 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/signal-cairns/pass.browser.test.ts`: `1/1` file (`2/2` tests) PASS in `1.80 s` (`frame CPU+submit = 0.165 ms`, `10x` CI cap `30 ms`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: `4/4` PASS (`450/450` `@arcward/render` files, `322/322` `@arcward/web` files)
- `pnpm --filter @arcward/web build`: PASS (`619 ms`)
