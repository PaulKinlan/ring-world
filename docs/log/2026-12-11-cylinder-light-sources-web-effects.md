# 2026-12-11. Cylinder light sources in the main-thread effect models

**Tool:** Claude (Opus 5.5)
**Branch:** `claude/cylinder-light-sources-feature` (task `cylinder-light-sources-shader`)

Follows `2026-12-11-cylinder-light-sources-remaining-passes.md`. With `?flags=cylinder-light-sources` every render pass already followed a closed cylinder's `RingSpec.lightSources`; four apps/web features still computed their state on the main thread from the ring's scheme and sent it to a render pass through a bridge (`render-bridge.ts`), so a cylinder at its sources' night could still show sunbeams or skylight columns when the scheme's clock said noon. The four model and boot files belong to other tasks' `owns` lists; the change in each is only the light selection and its flag argument, and the task file's `owns` now lists them with that note.

## What I did

1. **Export the selection.** `packages/render/src/index.ts` exports `frameLightAtInto` (from `sky/light-compat.ts`): the sources' light on a closed cylinder that lists them when its flag argument is set, `lightAtInto` with the same arguments otherwise. Other apps/web lazy boot code already imports values from `@arcward/render` statically (`oneill-cylinder/boot.ts`, `world-markings/render-bridge.ts`), so the four models import it the same way.
2. **Read the page flag.** `cylinderLightSourcesOn(app)` in `apps/web/src/flags/cylinder-light-sources.ts`: true when `app.flags` (the resolved list `app.ts` gives every worker, link flags plus `workerFlags`) includes the flag, false for a stub without `flags`. The render worker picks its `lightFill` from the same list once, at start, so each feature's `attach*` reads it once into `cylinderSources`.
3. **The four models.** `computeArchSunbeamShafts`, `computeStarwellBeamField`, `computeRimAuroraActivity` and `buildMeteorRadiantSample` take a required `cylinderSources: boolean` after their last required parameter (before the optional `reducedMotion` of starwell-beams and meteor-shower), and their `lightAtInto(...)` became `frameLightAtInto(..., cylinderSources)` with every other argument unchanged. Each boot passes the value it read. Every existing call (boots and tests) was rewritten with an explicit argument; the calls that passed `reducedMotion` positionally now pass `false, <reducedMotion>`, checked by grepping every call afterwards.

## Every apps/web caller of the scheme, and the decision

Found with `grep -rn "lightAtInto\|lightAt("` over `apps/web/src` (no file calls `lightUniforms` or `packSkyLightBlock`). The rule: convert when the result is drawn in the frame, otherwise leave it with the reason.

**Converted (drawn through a render bridge):** arch-sunbeams (`rays.ts`), starwell-beams (`shafts.ts`), rim-aurora (`activity.ts`), meteor-shower (`radiant.ts`).

**Other bridged features that read the scheme another way.** Every apps/web folder with a `render-bridge.ts` was searched for `dayFractionAt`, `timeForDayFraction`, `light.kind`, `spec.light` and for light-sample fields (`sunVisible`, `skyLight`, `sunDirLocal`, `starAt`). Two hits drive nothing lit by the scheme's clock: `transit/contract.ts` (`shadowBandCountForSpec`, the number of shadow plates) and `system-space/boot.ts` (the star's orbit distance and phase for the system view, by scheme kind). One does: transit, whose `boot.ts` calls `sampleShadowFlickerInto` in `packages/sim/src/transit/kinematics.ts` (`lightAtInto` and `dayFractionAt` on the scheme) and sends `flicker.sunVisible` and `bandPhase` to the transit-ride pass through its bridge. It is outside the apps/web grep (the sampling is in `@arcward/sim`) and not a one-line swap: `@arcward/sim` cannot import `@arcward/render`, where `frameLightAtInto` lives. See "Left unfinished".

**Left on the scheme** (the list in `apps/web/src/flags/cylinder-light-sources-web-callers.test.ts`):

- `rim-lightning/activity.ts`: returns its calm result for `spec.ends === 'caps'` before it samples the light, the same predicate as `isCappedCylinder`, so the flag never applies. Confirmed by reading the file.
- `fallback/horizon.ts`: the 2D-canvas horizon shown only when WebGPU is missing; there is no render worker and no frame light for the flag to select.
- Not drawn by the renderer: `arch-lens/model.ts` and `arch-sightlines/math.ts` (DOM overlays), `sky-patrol/simulation.ts` (SVG overlay of patrol flyers and their glints), `eclipse-watch/model.ts` and `star-compass/model.ts` (HUD), `perf-profiler/boot.ts` (profiler context), `survival/boot.ts` (gameplay exposure and HUD), `flags/ui-adaptive-scrim.ts` (UI contrast from an estimate of scene luminance), `audio/soundscape-boot.ts`, `audio/stings-boot.ts`, `audio-director/boot.ts` (audio). `shared/light-sample-shim.ts` only re-exports `lightAtInto` for the lazy audio and scrim callers.

## Tests

- `apps/web/src/flags/cylinder-light-sources-web-effects.test.ts` (new). Fixtures: the banded (window) and lamp presets built on `amber-hollow` by `buildOneillCylinderRingSpec`, each source's phase moved so that its day fraction 0 falls at the scheme's noon at the test point; a fixture case checks air, caps, and the scheme at full daylight (`sunVisible > 0.9`) at that time, so a model still reading the scheme comes out lit. At the sources' night with the flag: arch-sunbeams `FULL-ECLIPSE` with no shafts, starwell-beams `BIOVENT`, rim-aurora `ECLIPSE` with `eclipseBoost >= 0.3` and `skyLight <= 0.03`, meteor-shower `daylight = 0` with streaks; with the flag off at the same time each is the scheme's day (shafts, `SKYLIGHT`, no boost, no streaks). The lamp cylinder at the lamp's noon with the flag is lit in all four (the sources path is not always dark). Flag-off identity: on `amber-hollow` and on an open ring carrying a source list, every model's whole output is equal with the flag on and off at seven times of day.
- `apps/web/src/flags/cylinder-light-sources-web-callers.test.ts` (new, guard for the class): reads every non-test apps/web source through `import.meta.glob('?raw')` and fails on any call of `lightAt(` or `lightAtInto(` (including through a namespace, `lightMod.lightAtInto(`) from a file not on its list with a reason, and on a listed file that no longer calls it; checks that each bridged model calls `frameLightAtInto(..., cylinderSources)` and each boot reads `cylinderLightSourcesOn(app)` and passes `cylinderSources` to its model.
- `apps/web/src/flags/cylinder-light-sources.test.ts`: new case for `cylinderLightSourcesOn`.
- Existing tests: only argument lists changed (`false` for the scheme), no assertion.

Break-the-code checks (each mutation run, then the file restored from a copy): passing `false` instead of `cylinderSources` to `frameLightAtInto` in each of the four models fails 4 tests each (both fixtures' case for that model, the lamp-noon case and the guard); passing `false` from `arch-sunbeams/boot.ts` fails the guard; making `cylinderLightSourcesOn` look for another name fails its case in `cylinder-light-sources.test.ts`. Before the change the two new test files failed 13 of their 15 cases (all but the fixture check and the guard's file discovery). The flag-off identity cases cannot fail when the change is removed (they compare flag on with flag off on open rings, equal with or without it): they guard against the flag leaking onto open rings, and the night, lamp-noon and guard cases are the ones that fail without the change.

## Checks (no performance figures)

The machine was under heavy load from other sessions throughout.

- `apps/web`: `tsc --noEmit` clean. The existing raw-source guards that read the changed files, `src/flags/trio-render-bridges.test.ts`, `src/flags/clean-view-coverage.test.ts` and `src/skeleton/flags-doc.test.ts`, pass. `vitest run --project node` over `src/flags/cylinder-light-sources-web-effects.test.ts`, `src/flags/cylinder-light-sources-web-callers.test.ts`, `src/flags/cylinder-light-sources.test.ts`, `src/arch-sunbeams`, `src/rim-aurora`, `src/starwell-beams/beams.test.ts`, `src/meteor-shower`, `src/rim-lightning` passes.
- `packages/render`: `tsc --noEmit` clean (the only change is the export); `src/index.test.ts` and `src/sky/frame-light-callers.test.ts` pass.
- `pnpm exec biome check --write` on every touched file: clean.
- `apps/web` Chromium (`chromium-isolated`): `src/starwell-beams/starwell-beams.browser.test.ts` passes.
- `node tools/check/src/cli.ts`: passed (all repo checks, including task files and ip-hygiene).

## Left unfinished

- Not exercised: the real GPU and the deployed page with the four features and the flag on inside a cylinder at night (the `needs-gpu-check` items in the task file cover the cylinder views; these overlays were not on that list).
- Transit-ride shadow flicker: with the flag on, inside a closed cylinder, the flicker brightness and band phase sent to the transit-ride pass still follow the scheme (`sampleShadowFlickerInto` in `packages/sim/src/transit/kinematics.ts`, called from `apps/web/src/transit/boot.ts`). Moving it needs the selection reachable from `@arcward/sim`: either the CPU selection (`frameLightAtInto`'s body, which only uses `@arcward/light` and `hasCylinderLightSources`) moved down into `@arcward/light`, or the flag and a light sampler passed in by the apps/web caller. Either changes another package's signature and is its own step.
- `flags/ui-adaptive-scrim.ts` estimates the scene's luminance to set UI contrast; with the flag on inside a cylinder at its sources' night it still reads the scheme's day. It is not drawn in the frame, so it is outside this rule, but it is the caller whose purpose is closest to matching the frame.
