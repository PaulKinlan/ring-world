# 2026-12-10 — M3 Ringworld Shadow-Square Terminator Microclimate Polish (`?flags=terminator-weather`, order `325`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `@waterfalls`
- **Branch:** `antigravity/feat-render-weather-terminator-polish`
- **Scope (`6` files, strictly inside `packages/render/src/weather-terminator/**` + this log):**
  - `packages/render/src/weather-terminator/config.ts`
  - `packages/render/src/weather-terminator/weather-terminator.wgsl`
  - `packages/render/src/weather-terminator/pass.ts`
  - `packages/render/src/weather-terminator/pass.test.ts`
  - `packages/render/src/weather-terminator/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-weather-terminator-polish.md`

## Summary of Changes

1. **Hardware `shader-f16` (`twf16`/`twvec3`) + Automatic `f32` Fallback (`weather-terminator.wgsl`, `pass.ts`):**
   - Added `buildTerminatorWeatherShaderWgsl(useF16)`, `TERMINATOR_WEATHER_SHADER_WGSL`, and `TERMINATOR_WEATHER_SHADER_F16_WGSL`, selecting `shader-f16` automatically via `deviceHasShaderF16(device)` and exposing `usingF16` / `lastUsedF16` (both reset cleanly in `destroy()`).
   - Replaced global `GPUShaderStage`/`GPUBufferUsage` references with safe numeric WebGPU bitflags.
   - Kept vertex fullscreen triangle, reversed-Z depth unprojection, height-slab exponential integration, value noise, and grazing half-vector specular strictly in `f32`, scoping `twf16`/`twvec3` strictly to bounded final color blending and HDR capping.
2. **Hue-Preserving HDR Cap & WGSL Safety (`weather-terminator.wgsl`, `config.ts`, `pass.test.ts`):**
   - Exported `TERMINATOR_WEATHER_HDR_CAP = 2.6` and added `twClampHdr(rawCol, cap)` in `weather-terminator.wgsl` with `[0, 64]` pre-cast clamp so bright dawn mist and specular dewdrop micro-glints remain strictly finite and hue-preserving in `rgba16float`.
   - Pinned zero `pow()`, zero derivative calls (`dpdx`/`dpdy`/`fwidth`), zero `meta:`, and strictly ordered numeric `smoothstep(lo < hi)` across both `f32` and `f16` WGSL variants.
3. **Exact `0`-Byte `reducedMotion` Freeze (`config.ts`, `pass.ts`, `pass.browser.test.ts`):**
   - Added `TerminatorWeatherOptions`, `createTerminatorWeatherPass(opts?)`, `reducedMotion` getter, and `setReducedMotion(enabled)` on `TerminatorWeatherPass`.
   - Extended `packTerminatorVisualUniforms(..., reducedMotion = false)` to freeze `wrappedTimeS = 0`, producing exact `0`-byte pixel-identical frames across `+40 s`.
4. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Glass-Bay Honesty (`config.ts`, `pass.ts`):**
   - Added `terminatorWeatherOneillBandPairCount(ring)` (normalizing even `bands: 6`, odd `bands: 3`, and omitted `bands` on `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on open rings and Option A) + multi-tile `isTerminatorWeatherOnOneillWindow(ring, pos)` wired into `TerminatorWeatherPass.encode()` so structural glass bays fast-skip with `0` GPU draws while land strips remain active.
5. **5-Arg `applySharedColorViewport` on Coalesced & Standalone + Nested `try/finally` & Metal 3 Hardening (`pass.ts`, `pass.browser.test.ts`):**
   - Unified coalesced and standalone passes onto shared 5-arg `applySharedColorViewport` and wrapped standalone `rp?.end()` inside nested `try/finally` so `#colorAttachment.view` always clears even if `rp.end()` throws.
   - Hardened `pass.browser.test.ts` with `device.pushErrorScope('validation') === null`, `usingF16`/`lastUsedF16` parity, exact `0`-byte `reducedMotion` freeze (`+40 s`), live Option B glass-bay skip + land draw, and `isSoftwareWebGpuAdapter`-guarded budget.

## Verification & Measurements

- `pnpm biome check packages/render/src/weather-terminator/`: **7 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/weather-terminator/`): **3/3 files, 8/8 PASS (`1.70 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/weather-terminator/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`273 ms`)**
  - `0` WebGPU validation errors, exact `0`-byte `reducedMotion` freeze (`+40 s`), Option B glass-bay `0`-draw skip + land-strip active draw, 2x TAA dynres bit-exact projection, exact solar opposition finite guarantee
  - Warm frame CPU: `best = 0.220 ms`, `normalised = 0.220 ms` (`factor = 1.00`, `f16 = true`, `sw = false`)
