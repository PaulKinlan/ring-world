# 2026-12-08 — Feature #287: per-class stellar temperature & atmospheric scattering signatures

**Tool / model:** `[antigravity auto]` (swarm worker `render-sky`)  
**Issue:** `#287` (`Visuals & Atmosphere: Per-Class Stellar Temperature & Atmospheric Scattering Signatures (D1 Identity)`)  
**Branch:** `antigravity/feat-287-class-atmosphere-signatures` (off `origin/main`)  
**Flag:** `?flags=class-atmosphere` (`CLASS_ATMOSPHERE_FLAG = 'class-atmosphere'`)

## What was done

Added strictly data-driven, optional per-class stellar and atmospheric scattering profiles
with **zero `packages/core` changes** and **zero `switch (ringClass)` branching** (honouring
decision `2026-12-08-open-ring-classes`), gated behind `?flags=class-atmosphere` so default
`ringSpecFromSeed()` / `ringSpecFromName()` outputs, M1 golden fingerprints
(`packages/ringspec/golden/ringspec.json`), `@arcward/worldgen` goldens, and `ref-*` visual
regression baselines stay bit-for-bit intact while Paul compares all 5 presets for Decision D1.

### Changes

- **`packages/content/src/{types,index,load}.ts` & `packages/content/src/schemas/ring-class.schema.json`:**
  - Added and exported optional `RingAtmosphereProfile` (`starClass?`, `starTint?`,
    `artificialStarTint?`, `tintRGB`, `density?`, `haze?`) on `RingClassData`.
  - Added schema validation (`$defs.rgb`, `$defs.positiveRange`, `$defs.unitRange`) and
    cross-file/bounds validation in `validateContent()` rejecting unknown `starClass` ids,
    all-zero RGB triples, and out-of-bounds or inverted `density` / `haze` ranges, while
    allowing custom ring classes that omit `atmosphereProfile`.
- **`packages/content/src/ring-classes/*.json`:** curated distinct scattering & spectral signatures:
  - `great.json`: `starClass: "yellow"`, `starTint: [1, 0.97, 0.9]`, `tintRGB: [0.13, 0.37, 1]`, `density: [0.85, 1.25]`, `haze: [0.14, 0.48]` (crisp white-gold G2V star, deep Rayleigh-blue arch band).
  - `orbital.json`: `starClass: "orange"`, `starTint: [1, 0.89, 0.72]`, `tintRGB: [0.27, 0.47, 1]`, `density: [0.8, 1.28]`, `haze: [0.22, 0.62]` (warmer K-type amber grazing light and warmer valley haze).
  - `tuned.json`: `starClass: "yellow"`, `starTint: [1, 0.95, 0.86]`, `tintRGB: [0.18, 0.48, 1]`, `density: [0.76, 1.24]`, `haze: [0.16, 0.5]` (balanced golden-azure horizon scatter framing the mid-scale arch).
  - `small.json`: `starClass: "yellow"`, `starTint: [0.98, 0.96, 0.91]`, `artificialStarTint: [0.86, 0.96, 1]`, `tintRGB: [0.15, 0.52, 1]`, `density: [0.72, 1.15]`, `haze: [0.11, 0.38]` (crisp teal-shifted scatter and subtle cool-cyan luminaire hue under `light.kind === 'artificial'`).
  - `bishop.json`: `starClass: "white"`, `starTint: [0.9, 0.94, 1]`, `artificialStarTint: [0.89, 0.95, 1]`, `tintRGB: [0.11, 0.29, 1]`, `density: [0.64, 1]`, `haze: [0.06, 0.24]` (crisp high-altitude indigo scatter showing steep rim curvature cleanly against deep space).
- **`packages/ringspec/src/{generate,index}.ts`:**
  - Exported `CLASS_ATMOSPHERE_FLAG = 'class-atmosphere'` and `RingSpecOptions` (`{ classAtmosphere?: boolean }`).
  - Threaded `options` through `ringSpecFromSeed()` and `ringSpecFromName()` (default off).
    When enabled and `rc.atmosphereProfile` is present: prefers `profile.starClass` unless
    the caller passed an explicit `starClass` override (and passes it into `fitting()` when
    `starInside && radiusGiven` so physics constraints at extreme radii always win), tints
    `star.colorRGB` using `artificialStarTint` for artificial luminaires or `starTint` for
    implicit natural stars (renormalised to peak channel `1` with zero-product fallback),
    and draws `atmosphere.tintRGB`, `density`, and `haze` from the profile's ranges using
    the existing deterministic RNG streams.
- **`apps/web/src/world.ts`, `apps/web/src/app.ts`, `apps/web/src/flags/class-atmosphere.ts`:**
  - Forwarded optional `RingSpecOptions` through `buildRing()`.
  - Evaluated `linkFlags` before `buildRing()` in `app.ts` so activating
    `?flags=class-atmosphere` passes `{ classAtmosphere: true }` before frame 0 (ensuring
    render, sky, light, and worldgen all share the identical `RingSpec` and `ringKey`).
  - Registered the declarative flag file `apps/web/src/flags/class-atmosphere.ts`.
- **Tests:** added `packages/content/src/atmosphere-profile.test.ts` (3 tests) and
  `packages/ringspec/src/class-atmosphere.test.ts` (4 tests).

## Verification

- `biome check` on all 16 modified/added files — passed (`0` errors, `0` warnings).
- `pnpm --filter @arcward/content --filter @arcward/ringspec --filter @arcward/web typecheck` — passed.
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- `@arcward/content` Vitest — **4/4 files, 45/45 tests PASS (`258 ms`)**.
- `@arcward/ringspec` Node Vitest (`ringspec.test.ts`, `golden.test.ts`, `class-atmosphere.test.ts`) — **3/3 files, 26/26 tests PASS (`705 ms`)** (all M1 golden fingerprints bit-for-bit unchanged; 10,000 random names satisfy all physics invariants).
- `@arcward/web` Node Vitest (`src/world.test.ts`) — **1/1 file, 8/8 tests PASS (`321 ms`)**.
- `@arcward/web` production build (`vite build`) — passed (`260 ms`).

## Left unfinished / follow-up

- Preview URL visual verification across the 5 presets (`?class=great|orbital|tuned|small|bishop&t=0.4&flags=class-atmosphere`) once Cloudflare Workers Builds deploys the PR preview.
- Flipping `classAtmosphere` to default-on (with refreshed `ringspec` goldens and `ref-*` baselines) awaits Paul's D1 visual sign-off across the preview URLs.
