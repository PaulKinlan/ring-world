# 2026-12-09 — Pulse-Drive Peripheral Speed-Lines & Relativistic Star-Streaks (`?flags=warp-streaks`, `Refs #736`)

- **Tool / Model:** Antigravity (`@render-trees`, `auto`)
- **Branch:** `antigravity/feat-render-warp-streaks`
- **Flag / Order:** `?flags=warp-streaks`, `PASS_ORDER.clouds + 48` (`358`)
- **Refs:** `#736`

## What I Did

1. **Pure Model & Zero-Alloc Uniform Packer (`packages/render/src/warp-streaks/model.ts`):**
   - `packWarpStreaksUniformsInto`: packs `64 B` (`4 x vec4f`, 16B-aligned) with `0` per-frame heap allocations.
   - Strict `0`-draw fast-skip gates:
     - `reducedMotion === true` -> `'reduced-motion'` (`0` draws, `0`-byte pixel diff).
     - `enabled === false` -> `'disabled'` (`0` draws).
     - `mode === 'walk' | 'swim'` -> `'walking'` (`0` draws).
     - `underground === true` or `viewH < -1.5` -> `'underground'` (`0` draws).
     - `NaN` / `±Infinity` on `speedMps`, `boost`, `viewH`, `timeS`, or `aspect <= 0` -> `'invalid-input'` (`0` draws, `0` NaNs).
     - `speedMps <= 90 && boost <= 0.25` -> `'slow'` (`0` draws).
   - Smooth transonic & boost overdrive ramps (`speedRamp`, `boostRamp`, `overdriveMix`), wrapped `animPhase` (`[0, 256)`) for float32 `fract()` stability, and inner radius `>= 0.46` (`> 0.42` hard central exclusion zone).
2. **Vertex-Instanced Procedural Streak Shader (`packages/render/src/warp-streaks/warp-streaks.wgsl`):**
   - Conditional `shader-f16` (`buildWarpStreaksShaderWgsl(useF16)` via `wsf16`/`wsvec*` aliases, pure-`f32` fallback).
   - Generates **96 tapered radial streak blades** (`64` fine electric-cyan peripheral velocity filaments + `32` broader relativistic cyan-white-amber overdrive star-streaks) purely from `@builtin(vertex_index)` (`0..3`) and `@builtin(instance_index)` (`0..95`) with `topology: 'triangle-strip'` and `0` vertex/index buffers.
   - Every blade tail is clamped to `rTail >= innerR + 0.01 >= 0.47 > 0.42` with an exact orthogonal NDC perpendicular vector (`dot(dir, perp) == 0`), so `|ndc| = sqrt(r^2 + w^2) >= 0.47 > 0.42` mathematically guarantees **zero rasterized fragments or TBDR tile traffic inside `r < 0.42`**.
   - Ultra-lean `f16` fragment shader (`core`, `halo`, `taper`) with `0` `atan2`, `0` `sqrt`, `0` `pow()`, `0` `dpdx`/`dpdy`/`fwidth`, `0` barriers, strictly ascending `smoothstep` bounds, and additive premultiplied HDR output (`one` / `one`).
3. **Render Pass (`packages/render/src/warp-streaks/pass.ts`):**
   - Auto-discovered via `export const flag = WARP_STREAKS_FLAG` and default `RenderPassFactory`.
   - Dual pipelines via `createSharedColorPipelines` (`depthless` + `readOnlyDepth` companion), allowing safe coalescing into BOTH depthless and depth-attached `ctx.sharedColorPass` hosts with `applySharedColorViewport`, plus standalone fallback inside nested `try/finally { rp?.end(); }` view clear.
   - `#initToken` overlap preemption, OOM `catch` buffer cleanup, `device.features?.has('shader-f16')` detection, dirty-checked uniform uploads, idempotent `destroy()`, and `0` per-frame `encode()` heap allocations.
4. **Unit & Metal 3 Browser Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Node unit suite (`4/4` tests): auto-discovery, WGSL `f32`/`f16` hygiene, threshold/walk/underground/reduced-motion/`NaN`/Infinity skip gates, `#initToken`/OOM/coalescing/`try-finally`/`destroy` lifecycle, and Rule-9 `measureBudget` CPU cap.
   - Real Metal 3 browser suite (`2/2` tests, `0` `isSoftwareWebGpuAdapter` skips): verifies `f32` + `shader-f16` compilation (`0` errors), peripheral overdrive streak brightness, exact `0`-RGB sum across the `r < 0.42` central exclusion zone, `0`-draw skips (slow/walk/underground/`NaN`/disabled/`prefers-reduced-motion: reduce` `0`-byte diff), `sharedColorPass` coalescing, and `1920x1080` `timestamp-query` GPU timing.

## Measurements

- **CPU (`@arcward/perfkit` `measureBudget`, `packWarpStreaksUniformsInto` x 64 frames):**
  - `norm = 0.0433 ms` (`raw = 0.0433 ms`, `factor = 1.00`, real budget `<= 0.10 ms`, Rule-9 CI 10x cap `1.0 ms`).
- **Real Metal 3 GPU (`pass.browser.test.ts`, `chromium-isolated`, `1920x1080`, `shader-f16 = true`):**
  - Baseline fullscreen-triangle polar prototype: `p50 = 0.1812 ms` (exceeded `0.12 ms` due to full-frame TBDR bandwidth + per-pixel `atan2`).
  - Final 96-instance radial blade strip: **`p50 = 0.0246 ms` (`24.6 µs`, `7.36x` faster!)**, `p95 = 0.1394 ms` (`<= 0.12 ms` p50 hardware cap / `25.0 ms` software cap), **`0` WebGPU validation errors**.

## Verification

- `pnpm exec biome check packages/render/src/warp-streaks/` — passed (`4` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — passed.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/warp-streaks/` — passed (`1/1` file, `4/4` tests).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/warp-streaks/pass.browser.test.ts` — passed (`1/1` file, `2/2` Metal 3 tests).
- `node tools/check/src/cli.ts` — passed (all 15 repo checks).
- `pnpm --filter @arcward/web build` — passed.

## What I Learned

- Replacing a fullscreen-triangle polar fragment shader (`0.1812 ms` at `1080p` on Apple Metal 3) with 96 vertex-instanced radial triangle-strip blades cut `1080p` GPU time by **`7.36x`** down to **`0.0246 ms`** by eliminating `atan2` in fragments, skipping central TBDR tiles completely, and reducing rasterized area to `< 9%` of the viewport while producing sharper anti-aliased streaks with zero polar aliasing.

## Left Unfinished

- None (ready for coordinator audit and PR landing).
