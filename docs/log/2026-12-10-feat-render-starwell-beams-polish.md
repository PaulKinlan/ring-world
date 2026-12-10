# 2026-12-10 — M3/M5 Starwell Beams Polish (`?flags=starwell-beams`): Floating Cavern Dust-Mote Sparkle, Hardware `shader-f16`, Hue-Preserving HDR Cap, O'Neill Option B Glass Exclusion & Exact `0`-Byte `reducedMotion` Freeze

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-starwell-beams-polish`
- **Scope:** Strictly `packages/render/src/starwell-beams/{beams.ts,beams.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log file. Zero edits to `packages/core`, `apps/`, other passes, or `pnpm-lock.yaml`.

## Summary of Changes

1. **O'Neill Option B Glass Window-Strip Exclusion & `reducedMotion` Time Freeze (`beams.ts`, `pass.ts`):**
   - Exported `isStarwellBeamInOneillWindow(ring, pos, radiusM)` normalizing both even (`6`) and odd (`3`) Option B bands (`3L+3W`, `1.5% + radiusM / circ` margin via `windowBandPairCount` / `isOneillWindowStrip`).
   - Added optional backwards-compatible trailing `ring?: RingSpec | null` parameter to `packStarwellBeamsInto(...)` (passed automatically from `StarwellBeamsPass.encode()` using `ctx.ring ?? this.#ring`) so cavern skylight beams never project inside recessed `-8 m` Option B glass strips.
   - Clamped `uniformOut[1]` (`timeS`) to exact `0` when `reducedMotion === true`.
2. **Floating Cavern Dust-Mote Sparkle, Hardware `shader-f16` & Hue-Preserving HDR Cap (`beams.wgsl`, `pass.ts`):**
   - Added dual `shader-f16` (`enable f16;` + `swf16`/`swvec3` fragment ALU, keeping world/cylinder/clip/depth math strictly `f32`) + `f32` fallback via `buildStarwellBeamsShaderWgsl(useF16)` (`STARWELL_BEAMS_SHADER_F16_WGSL`, `usingF16` telemetry flag).
   - Added drifting cavern dust-mote sparkle (`swMoteHash`) inside the illuminated shaft core (`u2 < 0.55 && v in (0.04, 0.90)`), frozen to exact `0`-byte motion when `reducedMotion` is enabled.
   - Added hue-preserving WCAG-calm HDR radiance cap (`SW_HDR_CAP = 1.45` / `STARWELL_BEAMS_HDR_CAP`), zero `pow()`, zero derivatives, and strictly ordered `smoothstep(lo < hi)`.
3. **Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned `shader-f16` & `f32` compilation (`usingF16`), WGSL `pow`/derivative/`smoothstep(lo < hi)` hygiene, O'Neill Option B even `6` & odd `3` exclusion, and `reducedMotion` `timeS = 0` freeze in `pass.test.ts`.
   - Verified both `f32` & `f16` WGSL shader compilation, exact `0`-byte `reducedMotion` freeze across `+60 s`, and `isSoftwareWebGpuAdapter`-guarded 1080p Metal 3 GPU timestamp budget in `pass.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: **PASS (`17/17` incl. `pr-quality-guards`)**
- `biome check packages/render/src/starwell-beams`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/starwell-beams/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `6/6` tests, `1.29 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/starwell-beams/pass.browser.test.ts`): **PASS (`1/1` file, `2/2` tests, `175 ms`, `0` GPU validation errors)**
  - `1920×1080` (`f16 = true, sw = false, n = 16`): **`p50 = 0.1072 ms`, `p95 = 0.1095 ms`** (under `<= 0.15 ms` real hardware target!)
