# 2026-12-09 — Galactic Dust-Lane, Nebula Wisps & Deep-Space Starfield (`?flags=galactic-band`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-galactic-band`
- **Flag:** `?flags=galactic-band` (default OFF; zero impact on default frames)
- **Owned files:** `packages/render/src/galactic-band/**` + this log file (100% file-disjoint; zero edits to `packages/core`, `index.ts`, `sky/`, `atmosphere-hifi/`, `arch-optics/`, `valley-mist/`, `shore-glow/`, or `pnpm-lock.yaml`).

## What was built

Added a self-contained, auto-discovered fullscreen sky enhancement pass (`GalacticBandPass`, `order = 263`, right after `SkyPass`/`HifiSkyPass` at `260` & `ArchOpticsPass` at `262`, before `SkyDelightersPass` at `265` and `SceneCopyPass` at `270`):

1. **Per-Ring Oblique Galactic Orientation (`model.ts`):**
   - `galacticBandOrientationFromSeed(ring.seed)` deterministically constructs a right-handed orthonormal basis `(galX, galY, galN)` with oblique inclination in `[28°, 72°]` plus a ring-seeded nebula palette blend `hueMix ∈ [0, 1)`, so every ring seed has a unique sky crossing angle and nebula accent.
   - Rotates sky rays into the inertial deep-space frame (`cosInertial`/`sinInertial` from `makeSkyCameraSetup` with `clampSkyBasinHeightM` below-datum safety) so the galactic band stays fixed against the rotating ring.
2. **Seamless Procedural Galactic Band, Dark Dust Rifts, Nebula Wisps & Multi-Spectral Starfield (`galactic-band.wgsl`):**
   - Uses infinite reversed-Z near-plane ray reconstruction (`frame.invViewProj * vec4(ndc, 1.0, 1.0)`), matching `SkyPass`, at clip `z = 0.0` with `depthCompare: 'equal'`, `depthWriteEnabled: false`, and additive blending (`src: one, dst: one`), coalescing directly into `ctx.sharedColorPass` (with a `depthReadOnly: true` standalone fallback).
   - Evaluates the galactic band directly in smooth 3D unit-sphere coordinates `(gx, gy, gn)` — **zero `atan2` wrap seams**, **zero textures**, **zero `pow()`**, and **zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`)**.
   - Carves absorbing dark dust rifts along the galactic equator, overlays faint star-forming rose-magenta / cyan-teal nebula wisps, and adds two cube-face-projected multi-spectral pinpoint star layers (`O/B` blue-white to `K/M` warm amber) with calm atmospheric scintillation frozen cleanly under `reducedMotion`.
   - Masks solid overhead Ringworld arches, closed O'Neill end-caps, and Option B opaque land strips (`gbOpenSpaceMask`) while shining cleanly through Option B window bands and open deep space; caps additive emission at `GALACTIC_BAND_MAX_HDR = 0.35`.
3. **Strict 0-Draw Fast-Skip Gates:**
   - Bright daylight (`sunVisible > 0.28`) on atmospheric rings (`density > 0.02`): `0` draws.
   - Option A continuous-land O'Neill cylinders (`ends === 'caps'` with `bands <= 1`): `0` draws.
   - Always active on airless/space rings (`density <= 0.02`) even at noon, as well as night, twilight, eclipse totality, and Option B windowed cylinders at night.

## Verification & Measurements

- **Biome check:** `pnpm exec biome check packages/render/src/galactic-band/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo static checks:** `node tools/check/src/cli.ts` — 15/15 checks passed (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `content-manifest`).
- **Node unit tests:** `pnpm --filter @arcward/render exec vitest run src/galactic-band/pass.test.ts src/frame/passes.test.ts` — 2/2 files, 8/8 tests PASS (`packGalacticBandUniforms` = `301.2 ns/frame` vs `< 0.05 ms` budget).
- **Real Apple Metal 3 Chromium WebGPU tests:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/galactic-band/pass.browser.test.ts` — 1/1 file, 2/2 tests PASS in `160 ms`:
  - Night open sky renders oblique galactic dust-lane, nebula wisps & multi-spectral stars (`total > 250`, `litPixels > 80`).
  - `reducedMotion = true` freezes frames across `+60 s` to exact `0`-byte diff.
  - Bright atmospheric noon fast-skips (`lastDrawn === false`, `0` pixels).
  - Airless ring at noon (`density = 0`) draws deep-space galaxy & stars (`lastDrawn === true`, `total > 250`).
  - Option A O'Neill cylinder fast-skips (`lastDrawn === false`).
  - Reversed-Z hardware early-Z occlusion (`depth = 0.5`) leaks exact `0` pixels.
  - `1080p high` warm encode CPU `p50 = 0.0200 ms` (vs `< 0.10 ms` real Metal 3 budget), `0` WebGPU validation errors.
