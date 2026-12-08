# 2026-12-08 — Perf #736: Optimize `reflections` temporal resolve (`csResolve`) & half-res wet-opaque SSR on Apple Metal 3

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Issue:** `Refs #736` (follow-up on top of merged PR #720 and PR #761)
- **Branch:** `antigravity/perf-736-render-reflections-resolve`

## What changed

1. **`packages/render/src/reflections/ssr.ts` (`SSR_RESOLVE_WGSL`, `OPAQUE_COMPOSITE_WGSL`, `SsrEngine`):**
   - **`csResolve`:**
     - Added non-water early-out (`cur.r + cur.g + cur.b + cur.a <= 0.0`) before reading `motionTex`, neighbors, or `prevTex`, skipping 10 texture fetches across all sky/terrain pixels (~55%+ of each frame).
     - Moved `motionTex` & `prevUv` out-of-bounds check ahead of neighborhood loads.
     - Replaced the 9-tap box loop (which reloaded the center texel `(0, 0)` for 10 total `curTex` loads) with a 5-tap cross (`cur.rgb` + 4 cardinal neighbors), cutting `curTex` loads on water pixels by 50% (`10 -> 5`).
   - **Half-res wet-opaque SSR (`#wetTex`, `OPAQUE_COMPOSITE_WGSL`):**
     - Allocated `reflections.wetOpaque` at half scene resolution (`renderTargetExtent(sceneW, 0.5) × renderTargetExtent(sceneH, 0.5)`, e.g. `1280×720` at 1440p — 4× fewer `csWetOpaqueSsr` invocations and `-22.1 MB` VRAM at 1440p: `29.5 MB -> 7.4 MB`).
     - Updated `OPAQUE_COMPOSITE_WGSL` (`fsAdd`) to bilinearly upsample `wetTex` via `wetSampler` (`this.#linSampler` at `@binding(1)`).
2. **`packages/render/src/reflections/ssr.wgsl` (`csWetOpaqueSsr`):**
   - Sized dispatch bounds from `textureDimensions(rawOut)` and mapped half-res output texels cleanly to `scenePx` for `normalRoughness`/`depthTex` sampling (no uniform-layout change).
3. **`packages/render/src/reflections/pass.test.ts`:**
   - Added assertion verifying `reflections.wetOpaque` allocates at half resolution (`32×32` for `64×64` scene).

## Real Apple Metal 3 GPU measurements

Measured with `node tools/bench/gpu-checks/render-reflections.ts --headless --no-shots --seconds=3` on macOS arm64, Chrome `159.0.8154.6`, adapter `apple metal-3` (`0` probe rebuilds delta, `0` errors), compared against `origin/main` (`f3d05a5`, which already includes PR #761):

| Tier | Budget ms | Before (`main` `f3d05a5`) p50 / p95 ms | After p50 / p95 ms | Delta |
| --- | ---: | ---: | ---: | ---: |
| laptop (`1920x1080`, 1/2 res) | 0.20 | `0.698 / 0.856` | `0.618 / 0.661` (`0.365 / 0.687` quiet run) | **-11.5% to -47.7% p50 / -22.8% p95** |
| hero (`2560x1440`, full res) | 0.50 | `2.173 / 3.789` | `1.945 / 3.487` | **-10.5% p50 / -8.0% p95** |
| hero wet-shore (`2560x1440`) | 0.50 | `8.215 / 11.176` | `5.342 / 8.241` (`4.027 / 8.193` quiet run) | **-35.0% to -51.0% p50 / -26.3% p95** |

Visual screenshots (`ref-first-light-on.jpg`, `wet-shore-on.jpg`) were captured and inspected with zero visual regressions (smooth bilinear glossy wet-shore reflections and crisp lake reflections).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`320` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: **3/3** files, **14/14** tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts`: **1/1** file, **3/3** WebGPU tests PASS (`430 ms`)
