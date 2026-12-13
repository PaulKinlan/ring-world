---
id: render-ring-native-micro-ecologies
title: "Upgrade kelp-forest, reef-shoals, and 6 terrestrial/air passes to TreeOfLife-driven ring-native micro-ecosystems"
milestone: M4
wave: 40
package: packages/render
owns:
  - packages/render/src/micro-ecology/**
  - packages/render/src/kelp-forest/**
  - packages/render/src/reef-shoals/**
  - packages/render/src/meadow-fireflies/**
  - packages/render/src/meadow-butterflies/**
  - packages/render/src/river-dragonflies/**
  - packages/render/src/canyon-swifts/**
  - packages/render/src/sky-flocks/**
  - packages/render/src/thermal-eagles/**
depends_on: [render-micro-ecology-serenity-director, worldgen-tree-of-life]
critical_path: true
size: L
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 12-living-world.md, 15-province-themes.md, 34-rendering-pipeline.md]
---

## Goal

Transform all 8 ambient micro-ecology render passes (`kelp-forest`, `reef-shoals`, `meadow-fireflies`, `meadow-butterflies`, `river-dragonflies`, `canyon-swifts`, `sky-flocks`, `thermal-eagles`) from hardcoded Earth-look presets into `TreeOfLife`-driven, ring-native alien micro-ecosystems inheriting per-ring palettes, silhouettes, dusk bioluminescence, and gravity/air-density kinematics — wired cleanly to `MicroEcologySerenityDirector`'s `setSerenityGain(gain, densityScale)` hook (`#5672`) so at most `<= 2` active micro-ecologies run per vista in default `Serene` mode within `<= 0.35 ms` combined Metal 3 GPU time (tracked in `#5676`, decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

> **Coordination note:** Requires restoration of `packages/render/src/kelp-forest/**` and `packages/render/src/reef-shoals/**` from `#5374` on `main` before merging those two folders; the 6 terrestrial/air passes and shared `ring-native-profile.ts` may start immediately once `#5672` merges (or in parallel using the `setSerenityGain` interface mirror).

## Consumes

- `MicroEcologyPassControl` (`setSerenityGain(gain, densityScale)`) from `packages/render/src/frame/micro-ecology-director.ts` (`#5672`)
- `generateTreeOfLife`, `Biosphere`, `Lineage`, `Species`, `gravityHeightScale`, `DuskResponse` from `@arcward/worldgen` (`worldgen-tree-of-life`)
- Existing pass contracts and WGSL shaders across `kelp-forest` (order `282`), `reef-shoals` (`285`), `sky-flocks` (`238`), `meadow-fireflies` (`308`), `canyon-swifts` (`376`), `meadow-butterflies` (`383`), `river-dragonflies` (`386`), and `thermal-eagles` (`389`)
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§5.3 ring-native transformation matrix & budgets)

## Produces

- `packages/render/src/micro-ecology/ring-native-profile.ts` (`<= 600` LOC) + `ring-native-profile.test.ts`:
  - `deriveRingMicroEcologyProfile(ring: RingSpec): RingMicroEcologyProfile`: computed **once per `setRing(ring)`** (cached by `ringKey`, `0` per-frame allocations) from `generateTreeOfLife(ring)` + `ring.gravityG` + `ring.atmosphere.density` + `ring.star`:
    - Per-niche linear RGB palettes (`aquaticFlora`, `aquaticShoal`, `duskLantern`, `pollinator`, `littoralSkimmer`, `cliffDart`, `skyFlock`, `thermalSoarer`) grounded in `[0.02, 0.72]` plus dusk bioluminescent accents (`biolumRgb`, `biolumGain` modulated by `biosphere.duskResponse`).
    - Silhouette morph factors (`wingAspectMul`, `frondWidthMul`, `tailForkFactor`, `splitWingFactor`, `biolumPulseHz`) smoothly driven by `biosphere.strangeness` `[0, 1]` so familiar rings stay subtle while alien rings display unmistakable ring-native forms.
    - Physics kinematics: `flapRateMul` (`~ sqrt(gravityG / airDensity)`), `soarSpanMul` (`~ sqrt(gravityG / airDensity)` clamped `[0.7, 1.8]`), `soarRadiusMul`, and `kelpSwayStiffness` (`~ gravityHeightScale`).
  - Shared helper `applySerenityPassGate(gain, densityScale, maxInstances)` returning exact effective instance count (`0` when `gain <= 0.005`) and fade alpha so all 8 passes stay concise and strictly within their frozen god-file allowlist caps!
- Upgraded passes (each preserving `shader-f16` + `f32`, reversed-Z, `prefers-reduced-motion` freeze, O'Neill Option B window skip, `0` per-frame heap allocations, and frozen allowlist LOC caps!):
  1. `packages/render/src/kelp-forest/`: submarine ribbon/spiral kelp fronds inheriting `aquaticFlora` palette, dusk bioluminescent nodes, and `kelpSwayStiffness`.
  2. `packages/render/src/reef-shoals/`: sea-lineage shoalers inheriting `aquaticShoal` palette, fin/body silhouette morphs, and star-tinted specular glints.
  3. `packages/render/src/meadow-fireflies/`: dusk spore-lanterns & bioluminescent pollinators driven by `duskLantern` glow hue and `duskResponse` pulse timing.
  4. `packages/render/src/meadow-butterflies/` (`pass.ts <= 696`, `placement.ts <= 711` LOC): gossamer/chitin wing-gliders with `pollinator` palette, `splitWingFactor`, and `flapRateMul`.
  5. `packages/render/src/river-dragonflies/` (`pass.ts <= 663`, `placement.ts <= 706` LOC): twin-vane littoral skimmers with `littoralSkimmer` palette and iridescent star glints.
  6. `packages/render/src/canyon-swifts/` (`pass.ts <= 644`, `placement.ts <= 827` LOC): swept cliff-draft darts with `cliffDart` lineage palette and gravity-coupled banking cadence.
  7. `packages/render/src/sky-flocks/` (`pass.ts <= 621` LOC): high-altitude air-lineage murmurations with `skyFlock` hues and `flapRateMul`.
  8. `packages/render/src/thermal-eagles/` (`pass.ts <= 644` LOC): wide-span ring-native thermal soarers scaled by `soarSpanMul` and `soarRadiusMul`.

## Steps

1. Write unit tests first in `packages/render/src/micro-ecology/ring-native-profile.test.ts` verifying:
   - Determinism per `RingSpec`, distinct palettes/silhouettes across two different ring seeds & strangeness levels (`0.1` vs `0.9`), physical monotonicity for `flapRateMul` / `soarSpanMul` across gravity (`0.3 g` vs `1.6 g`) and air density (`0.4x` vs `2.0x`), and `duskResponse === 'sharp'` bioluminescence boost.
   - `applySerenityPassGate` returning `0` draws when `gain <= 0.005` and scaling cleanly across `minimal / serene / rich`.
2. Implement `packages/render/src/micro-ecology/ring-native-profile.ts` (`<= 600` LOC, zero external IP terms per `tools/check/src/ip-hygiene.ts`).
3. Upgrade all 8 passes to compute their `RingMicroEcologyProfile` slice once on `setRing(ring)`, pass tint/morph/biolum/gain uniforms to their WGSL shaders (updating both `f32` and `shader-f16` paths cleanly), and implement `setSerenityGain(gain, densityScale)` with `0`-draw early skip at `gain <= 0.005`. Keep every frozen file strictly at or below its `god-files-allowlist.json` cap!
4. Add/extend pass unit tests verifying: `0` draws when `setSerenityGain(0, 0)` is called, distinct uniform tint values across two contrasting ring seeds, `prefers-reduced-motion` freeze, and `0` per-frame allocations.
5. Run `pnpm --filter @arcward/render test:node`, `pnpm --filter @arcward/render test:browser` (micro-ecology pass suites), and `TURBO_FORCE=true pnpm check --strict`.
6. Record measurements and visual notes in `docs/log/YYYY-MM-DD-render-ring-native-micro-ecologies.md`.

## Definition of done

- All 8 micro-ecologies render ring-native palettes, alien-capable silhouettes, dusk bioluminescence, and physics-coupled kinematics derived from `TreeOfLife` + `RingSpec`, reacting smoothly to `setSerenityGain(gain, densityScale)`.
- Every pass executes `0` draws at `gain <= 0.005`, allocates `0` objects per frame in `encode()`, respects `prefers-reduced-motion` and O'Neill Option B glass strips, and obeys its exact `god-files-allowlist.json` LOC cap.
- `ring-native-profile.ts <= 600` LOC, zero `@arcward/core` edits, zero IP-hygiene violations, and `pnpm check --strict` passes cleanly.

## Needs a real GPU

- Run `pnpm bench --gpu-check` (Apple Metal 3) verifying combined GPU time of the `<= 2` active micro-ecologies in default `Serene` mode is `<= 0.35 ms` (`<= 0.50 ms` in `Rich`, `0.00 ms` in `Minimal`).
- Attach before/after Metal 3 screenshots across coastal (`kelp-forest` + `reef-shoals`), twilight meadow (`meadow-fireflies`), and canyon/highland vistas on two contrasting ring seeds proving ring-native diversity and visual calm.

## Out of scope

- `MicroEcologySerenityDirector` scoring/hysteresis and `Life Density` Options UI (`#5672`).
- Primary modular creature meshes (`#5671`, `#5675`) or Signature World Experiences (`#5674`, `#5678`).
