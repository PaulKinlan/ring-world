# Session Log — 2026-12-09 — Nocturnal Deep-Sky Gegenschein Antisolar Counterglow (`?flags=gegenschein`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-gegenschein`
- **Feature Flag:** `?flags=gegenschein` (default OFF; zero impact on `main` when flag is unset)
- **Pass Order:** `GEGENSCHEIN_PASS_ORDER = PASS_ORDER.clouds + 13` (`323`, strictly unused; note `322` is occupied by `UNDERGROUND_CAVES_PASS_ORDER`)
- **Owned Files:** `packages/render/src/gegenschein/**` + this session log (zero edits to `packages/core`, `zodiacal-band/`, `galactic-rift/`, `airglow-limb/`, or other passes)

## Summary

Implemented an opt-in nocturnal deep-sky render pass (`GegenscheinPass`, `?flags=gegenschein`) rendering the subtle, ethereal **`~14° × 8°` elliptical antisolar interplanetary dust counterglow (Gegenschein)** directly opposite the sun in deep clear night skies and during shadow-square eclipses:

- **Astronomical Geometry & Appearance (`model.ts`, `gegenschein.wgsl`):**
  - Anchored directly on the antisolar point (`antiDir = normalize(-sunDirLocal)`) with an orthonormal ecliptic-plane basis `(eclTan, eclPerp)` aligned to the `~14°` major × `~8°` minor elliptical opposition-surge core and broader gossamer counterglow halo.
  - Warm ivory-silver core transitioning smoothly into a dusty slate-indigo outer halo, capped gently at `GEGENSCHEIN_MAX_HDR = 0.16`.
  - **Airless-crisp vs dense-attenuated clarity:** vacuum/airless rings (`density === 0`) achieve maximum `1.0` deep-sky clarity (never skipped for vacuum!), smoothly attenuating toward `0.42` in thick sea-level atmospheres.
  - Activates in deep night (`sunElevRad < -0.10`) or during shadow-square eclipses (`sunVisible <= 0.05` & `skyLight <= 0.22`).
- **Dual-Habitat Support (`open-ring` + `oneill-option-b`):**
  - `open-ring`: renders above the horizon (`ray.z >= 0.01`, smooth horizon fade) with fast early-out BEFORE `textureLoad(depthTex)`.
  - `oneill-option-b`: normalizes both even (`6`) and odd (`3`) bands via `windowBandPairCount` and applies an analytic `O(1)` barrel Window Strip mask (`gegenscheinWindowMask` / `gg_oneill_window_mask`) strictly BEFORE `textureLoad(depthTex)`, returning exact `0` on solid Land Strips and opaque end-cap discs.
  - Strict `0`-draw CPU skips: `option-a`, `wrecked`, `daylight`, `away` (conservative antisolar frustum cone check `isGegenscheinInFrustum`), `disabled`, `zero-viewport`, `invalid-view`, `uninitialized`.
- **Shader & GPU Performance Hygiene:**
  - Fast antisolar-cone (`cosAnti < 0.88`), horizon, and Option B barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
  - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` discarded) guarantees exact `0` foreground bleed.
  - Dual `shader-f16` (`gg_f`/`gg_vec3`) + `f32`, zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), strictly monotonic `smoothstep(lo < hi)`.
  - Exact `0`-byte uniform & framebuffer `reducedMotion` freeze (`animPhase = 0`).
  - Coalesces into `SharedColorPassContext` (`createSharedColorPipelines` / `resolveSharedColorPipeline` / `applySharedColorViewport`) for HiFi-TAA internal resolution compatibility, stale `#initToken` guard, clean `destroy()`.

## Verification & Measurements

- **Biome lint/format:** `pnpm exec biome check packages/render/src/gegenschein/` — **PASS (`5` files, `0` issues)**
- **TypeScript check:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo architectural checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` checks)**
- **Node unit & discovery tests:** `pnpm --filter @arcward/render exec vitest run src/gegenschein/pass.test.ts src/frame/passes.test.ts` — **PASS (`2/2` files, `8/8` tests)**
  - CPU `packGegenscheinInto` normalised budget (`measureBudget`): **`0.02992 ms/frame`** (budget `<= 0.05 ms`)
- **Real GPU browser test (Apple Metal 3 Chromium WebGPU):** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/gegenschein/pass.browser.test.ts` — **PASS (`1/1` file, `2/2` tests, `321 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0350 ms`**, **`p95 = 0.0750 ms`** (`f16 = true`, `software = false`, strictly under `<= 0.05 ms` real hardware budget)
  - Verified open-ring antisolar counterglow, airless brighter than dense atmosphere, exact `0`-byte `reducedMotion` freeze (`+420 s`), O'Neill Option B Window Strip glow vs exact `0` on end-cap disc, reversed-Z foreground occlusion (`0` leak), and strict `0`-draw skips (`daylight`, `away`, `option-a`).

## Left Unfinished

- None. Ready for `@verifier` pre-verification, issue/PR creation, CI, and auto-merge.
