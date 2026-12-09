# 2026-12-09 — `perf-736-render-reflections` (`Refs #736`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/perf-736-render-reflections` (`Refs #736`)

## Summary

Optimized the WebGPU water & wet-opaque reflections pipeline inside `packages/render/src/reflections/` (`ssr.wgsl`, `ssr.ts`, `hiz.wgsl`, `pass.test.ts`) to cut Apple Metal 3 frame time across `laptop` (`1920x1080`), `hero` (`2560x1440`), and `hero wet-shore` (`2560x1440`) with zero visual regressions and zero WebGPU validation errors.

## Changes

1. **Duplicate `waterSurface` fetch elimination (`packages/render/src/reflections/ssr.wgsl`):**
   - Extracted `evalWaterSsrSample(reflPx, outPx, scenePx, ws)` so `traceQuarterWaterTexel` passes the already-sampled `scenePx` and `ws` (`waterSurface`) straight into shading/tracing without re-sampling `waterSurface`.
2. **Trace loop & Hi-Z build micro-optimizations (`packages/render/src/reflections/ssr.wgsl`, `packages/render/src/reflections/hiz.wgsl`):**
   - Hoisted `hizSize` and `hizMax` invariants outside the inner step loop in `traceSsr`.
   - Added an unclamped interior `4x4` `textureLoad` fast path in `csHiZQuarter` when `base.x + 3 <= maxCoord.x && base.y + 3 <= maxCoord.y`.
3. **Opaque wet-shore probe-fallback early-out (`packages/render/src/reflections/ssr.wgsl`):**
   - Computed `roughFade` and `facingFade` before marching wet opaque rays in `csWetOpaqueSsr` so pixels whose effective contribution (`scale * roughFade * facingFade <= 0.025`) or `probeOnly` flag fall back directly to `sampleProbe(reflDir, roughness)` without running `traceSsr`.
4. **Discard-free TBDR composite & 8-frame dry-poll throttle (`packages/render/src/reflections/ssr.ts`):**
   - Removed the fragment `discard` branch from `OPAQUE_COMPOSITE_WGSL` (`fsAdd`), since additive `one`/`one` color blending already treats `vec4(0.0)` as a no-op without disabling Metal TBDR early-Z / tile fast paths.
   - Added `#wetClassifyRan` gating (`this.#wetDryStreak < 2 || (safeFrameIdx & 7) === 0`) so steady dry hero scenes skip `normalRoughness` wet classification (`p[27] = 0`), `clearWetFlag`, `clearWetPipe`/`opaquePipe` indirect dispatches, and `readbackWetFlag` staging copies on 7 of 8 frames while continuing periodic polling every 8 frames.
5. **Unit regression coverage (`packages/render/src/reflections/pass.test.ts`):**
   - Added assertions verifying steady dry scenes (`wetDrySkipped === true`) skip `readbackWetFlag` staging copies on non-modulo-8 frames and re-poll cleanly on modulo-8 frames.

## Files Changed

- `packages/render/src/reflections/hiz.wgsl`
- `packages/render/src/reflections/ssr.wgsl`
- `packages/render/src/reflections/ssr.ts`
- `packages/render/src/reflections/pass.test.ts`
- `docs/log/2026-12-09-perf-736-render-reflections.md`

## Hardware GPU Verification (Apple Metal 3)

Run headless on `darwin arm64` (`Chrome 159.0.8154.6`, adapter `apple metal-3`, `0` console/WebGPU errors, `0` probe rebuilds):

- **Baseline (`origin/main`, `--headless --channel=chromium --no-shots --seconds=2`, `count = 30`):**
  - `laptop (1920x1080, 1/2 res)`: `p50 = 0.196 ms`, `p95 = 0.349 ms`
  - `hero (2560x1440, full res)`: `p50 = 0.493 ms`, `p95 = 0.655 ms`
  - `hero wet-shore (2560x1440)`: `p50 = 0.694 ms`, `p95 = 0.842 ms`
- **Post-edit (`node tools/bench/gpu-checks/render-reflections.ts --headless --channel=chromium --seconds=3`, `count = 45`, screenshots captured outside repo & visually inspected clean across `ref-first-light-on`, `wet-shore-on`, `flat-mirror-on`, `into-the-star-on`):**
  - `laptop (1920x1080, 1/2 res)` (budget `0.20 ms`): **`p50 = 0.159 ms`** (`-18.9%`), `p95 = 0.230 ms` (`-34.1%`), `p99 = 0.249 ms`, `max = 0.253 ms` (`59.9 fps`, PASS)
  - `hero (2560x1440, full res)` (budget `0.50 ms`): **`p50 = 0.447 ms`** (`-9.3%`), `p95 = 0.672 ms`, `p99 = 0.955 ms`, `max = 0.955 ms` (`60.0 fps`, PASS)
  - `hero wet-shore (2560x1440)` (budget `0.50 ms`): **`p50 = 0.519 ms`** (`-25.2%`), `p95 = 0.807 ms`, `p99 = 0.860 ms`, `max = 0.872 ms` (`60.0 fps`)
- **Browser WebGPU tests:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts --reporter=dot` -> **`1 passed (1), 4 passed (4)` in `1.18s`**.

## Static, Unit & Build Checks

Run cleanly after merging `origin/main` (`9183fda0`):

- `pnpm -s biome check packages/render/src/reflections/` -> `Checked 8 files in 34ms. No fixes applied.`
- `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/render typecheck` -> PASS
- `pnpm --filter @arcward/render lint` -> `Checked 446 files in 158ms. No fixes applied.`
- `pnpm --filter @arcward/render exec vitest run --project node --reporter=dot` -> **`120 passed (120), 769 passed (769)` in `4.87s`**
- `pnpm --filter @arcward/web build` -> `✓ built in 619ms`
