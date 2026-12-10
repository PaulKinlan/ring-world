# Session Log — 2026-12-09 — Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim (`?flags=eclipse-corona`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-eclipse-corona`
- **Feature Flag:** `?flags=eclipse-corona` (default OFF; zero impact on `main` when flag is unset)
- **Pass Order:** `ECLIPSE_CORONA_PASS_ORDER = PASS_ORDER.clouds + 21` (`331`, strictly unused)
- **Owned Files:** `packages/render/src/eclipse-corona/**` + this session log (zero edits to `packages/core`, `solar-corona/`, `green-flash/`, `sky/`, or other passes)

## Summary

Implemented an opt-in Ringworld shadow-square & O'Neill shutter occultation render pass (`EclipseCoronaPass`, `?flags=eclipse-corona`) celebrating Larry Niven's iconic Ringworld shadow-square eclipses:

- **Three Distinct Eclipse Optics Layers (`model.ts`, `eclipse-corona.wgsl`):**
  1. **Ruby-Rose Chromospheric Prominence Arc:** luminous H-alpha magenta-crimson arc hugging the emerging solar limb with delicate sculpted prominence tongues.
  2. **Pearlescent Golden Diamond-Ring Bead:** incandescent pearl-gold contact jewel with soft tangential diffraction flare wings spiking sharpest near grazing contact (`sunVisible ~ 0.02..0.16`).
  3. **Delicate Radial Coronal Streamers:** silky silver-blue equatorial helmet streamers & fine harmonic radial rays fanning outward around the eclipsed disc, capped cleanly at `ECLIPSE_CORONA_MAX_HDR = 0.36`.
- **Occultation & Dual-Habitat Support (`open-ring` + `oneill-option-b`):**
  - Activates strictly during partial/near-total occultation (`0.01 <= sunVisible <= 0.45`, `sunElevRad > 0.02`) across BOTH atmospheric and airless/vacuum rings alike (never skipped for vacuum!).
  - `oneill-option-b`: normalizes both even (`6`) and odd (`3`) bands via `windowBandPairCount` and applies an analytic `O(1)` barrel Window Strip mask (`eclipseCoronaWindowMask` / `ec_oneill_window_mask`) strictly BEFORE `textureLoad(depthTex)`, returning exact `0` on solid Land Strips and opaque end-cap discs.
  - Strict `0`-draw CPU skips: `option-a`, `wrecked`, `full-sun` (`sunVisible > 0.45`), `total-night` (`sunElevRad <= 0.02` or `sunVisible < 0.01`), `away` (conservative solar-cone frustum check `isEclipseCoronaInFrustum`), `disabled`, `zero-viewport`, `invalid-view`, `uninitialized`.
- **Shader & GPU Performance Hygiene:**
  - Fast solar-cone (`cosSun < 0.94`), horizon, and Option B barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
  - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` discarded) guarantees exact `0` foreground bleed.
  - Dual `shader-f16` (`ec_f`/`ec_vec3`) + `f32`, zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), strictly monotonic `smoothstep(lo < hi)`.
  - Exact `0`-byte uniform & framebuffer `reducedMotion` freeze (`animPhase = 0`).
  - Coalesces into `SharedColorPassContext` (`createSharedColorPipelines` / `resolveSharedColorPipeline` / `applySharedColorViewport`) for HiFi-TAA internal resolution compatibility, stale `#initToken` guard, clean `destroy()`.

## Verification & Measurements

- **Biome lint/format:** `pnpm exec biome check packages/render/src/eclipse-corona/` — **PASS (`5` files, `0` issues)**
- **TypeScript check:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo architectural checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` checks)**
- **Node unit & discovery tests:** `pnpm --filter @arcward/render exec vitest run src/eclipse-corona/pass.test.ts src/frame/passes.test.ts` — **PASS (`2/2` files, `8/8` tests)**
  - CPU `packEclipseCoronaInto` normalised budget (`measureBudget`): **`0.05879–0.06533 ms/frame`** (under 10x CI cap `0.50 ms`)
- **Real GPU browser test (Apple Metal 3 Chromium WebGPU):** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/eclipse-corona/pass.browser.test.ts` — **PASS (`1/1` file, `2/2` tests, `285 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0350 ms`** (`f16 = true`, `software = false`, strictly under `<= 0.05 ms` real hardware budget)
  - Verified ruby-rose chromospheric rim, Diamond-Ring bead & silver-blue coronal streamers on both atmospheric and airless open rings, exact `0`-byte `reducedMotion` freeze (`+420 s`), O'Neill Option B Window Strip glow vs exact `0` on end-cap disc, reversed-Z foreground occlusion (`0` leak), and strict `0`-draw skips (`full-sun`, `total-night`, `away`, `option-a`).

## Left Unfinished

- None. Ready for `@verifier` pre-verification, issue/PR creation, CI, and auto-merge.
