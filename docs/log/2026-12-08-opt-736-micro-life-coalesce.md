# Log: Coalesce `MicroLifePass` onto `ctx.sharedColorPass` (`Refs #736`, PR 2/2)

- **Author:** `[antigravity hydrogen-l-tf-xhigh]`
- **Date:** 2026-12-08
- **Issue:** `Refs #736` (Item 1: `gpu.micro-life`, PR 2/2 layering on `#757` + `#744`)
- **Scope:** `packages/render/src/micro-life/{pass.ts,pass.test.ts,pass.browser.test.ts}`

## Changes

1. **`packages/render/src/micro-life/pass.ts`**:
   - Added `lastCoalesced` diagnostic flag (`false` when fast-path skipped or standalone pass used; `true` when drawing onto `ctx.sharedColorPass`).
   - When `(ctx as HifiFrameContext).sharedColorPass` is present with `!shared.hasDepth` (e.g. `CloudsPass` composite), reset viewport/scissor cleanly to `(0, 0, ctx.width, ctx.height)` and emit `draw(4, instances)` directly into `shared.encoder` without opening a second full-resolution `rgba16float` TBDR `loadOp: 'load' / storeOp: 'store'` render pass.
   - When `shared.hasDepth` is true or no shared pass is active, cleanly falls back to opening `MicroLifePass`'s own depthless `#passDesc` pass (`ctx.depthView` stays bound as `texture_depth_2d`).
2. **`packages/render/src/micro-life/{pass.test.ts,pass.browser.test.ts}`**:
   - Added Node unit tests asserting zero `beginRenderPass` calls + viewport/scissor reset when `sharedColorPass.hasDepth === false` and fallback when `hasDepth === true`.
   - Added Apple Metal 3 WebGPU integration test verifying `MicroLifePass` coalesces into a `PASS_ORDER.clouds` depthless host (`lastCoalesced === true`), draws particles, preserves `0.99` reversed-Z near occlusion via `texture_depth_2d`, and safely skips coalescing when `hasDepth === true`.

## Apple Metal 3 Measurements (`ref-high-day`, `10-flag` w/o pre-`#771`/`#761` `ambient`/`reflections`, `Chrome 159.0.8154.6`, `--headless`, `errors: 0`)

| Tier | Baseline (`origin/main` pre-`#757`) | Post-`#757` (`#757` log) | After PR 1/2 (`#744`) + PR 2/2 |
| --- | ---: | ---: | ---: |
| `hero (2560×1440, high)` | `1.706 / 3.009 ms` (`n=321`) | `0.433 / 1.018 ms` | **`0.000 / 0.000 ms` (`n=309`, `clouds 2.275/3.977 ms`)** |
| `laptop (1920×1080, low)` | `0.829 / 2.450 ms` (`n=343`) | `0.148 / 0.486 ms` | **`0.000 / 0.000 ms` (`n=326`, `clouds 0.740/1.372 ms`)** |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (**81/81 files, 488/488 tests in `2.56 s`**)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/micro-life/pass.browser.test.ts src/frame/renderer.browser.test.ts src/clouds/pass.browser.test.ts` (Apple M4 Pro Metal 3): **3/3 files, 13/13 tests PASS (`1.91 s`)**, warm CPU median `0.060 ms`, `0` WebGPU validation errors
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm exec biome check packages/render/src/micro-life/ docs/log/2026-12-08-opt-736-micro-life-coalesce.md`: PASS (`5` files, `0` issues)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run build`: PASS (`301 ms`)
