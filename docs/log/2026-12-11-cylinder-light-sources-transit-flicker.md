# 2026-12-11. Cylinder light sources in the transit-ride shadow flicker

**Tool:** Claude (Opus 5.5)
**Branch:** `claude/cylinder-light-sources-feature` (task `cylinder-light-sources-shader`)

Follows `2026-12-11-cylinder-light-sources-web-effects.md`, which left one bridged feature on the ring's scheme: the transit-ride shadow flicker. `sampleShadowFlickerInto` in `packages/sim/src/transit/kinematics.ts` sampled `lightAtInto` and `dayFractionAt`, and `apps/web/src/transit/boot.ts` sent its brightness (`sunVisible`), band phase and crossing rate to the transit-ride pass through its bridge, so with `?flags=cylinder-light-sources` a ride inside a closed cylinder at its sources' night still flickered as if the scheme's noon were outside.

## Where the selection lives, and why

`@arcward/sim` (layer 5) cannot import `@arcward/render` (layer 6), where `frameLightAtInto` was; `@arcward/light` (layer 4) is already a dependency of both (`tools/check/src/layers.ts`: a package depends only on lower layers). Two designs reach the sim sampler:

- **Move the selection into `@arcward/light`** (chosen). `frameLightAtInto`'s body used only `@arcward/light` functions and `hasCylinderLightSources`, whose test (`ends === 'caps'` and a non-empty `lightSources`) needs nothing from render. With both in light, one implementation serves the render passes, the main-thread models and sim.
- **Have the apps/web caller pass a sample in.** It cannot reach the second caller: `stepTransit` in `packages/sim/src/transit/state.ts` samples the flicker into the sim's own ride telemetry (`r.flicker`) on the sim worker, which has no apps/web code and no render import. It would also leave a second selection in sim to keep in step.

## What I did

1. **`@arcward/light`** (`cylinder-sources/frame-light.ts`): `CYLINDER_LIGHT_SOURCES_FLAG`, `hasCylinderLightSources(ring)`, `frameLightAtInto(ring, absSM, u, timeS, out, cylinderSources, repairedMask = 0)` (moved unchanged from render) and `frameDayFractionAt(ring, absSM, timeS, cylinderSources)`: the clock of the first window source, else the first lamp (the same first-of-kind order the packed block and the light colour use), on a closed cylinder with sources and the flag, else `dayFractionAt`. `cylinderSourceDayFraction(src, timeS)` in `cylinder-sources.ts` exports the clock every source model already ran on (`fract(phase + timeS / dayLengthS)`, noon at 0.5 for both kinds).
2. **`@arcward/render`**: `sky/cylinder-sources.ts` re-exports the flag name and `hasCylinderLightSources` from light (its own copies are gone; `isCappedCylinder(ring)` reduced to the same `ends === 'caps'` test); `sky/light-compat.ts` re-exports `frameLightAtInto`, so every render import and `@arcward/render`'s export stay as they were.
3. **`@arcward/sim`**: `sampleShadowFlickerInto` takes a required `cylinderSources: boolean` before `out`. Its three light probes (centre, and either side for the crossing rate) call `frameLightAtInto` with it, and the band phase calls `frameDayFractionAt`, so brightness, band phase and crossing rate all follow the sources. Under the sources the scheme's shadow-plate count no longer sets the probe span or the nominal plate cadence (`nominalSquareHz`): `buildOneillCylinderRingSpec` keeps the base ring's `light`, so a cylinder built on a shadow-square base would otherwise still pulse at the cadence of plates it does not draw. `stepTransit` passes `world.flags.has(CYLINDER_LIGHT_SOURCES_FLAG)`; the sim worker's flags are the page's resolved list, the same list the render worker picks its `lightFill` from.
4. **`apps/web`**: `attachTransitBoot` reads `cylinderLightSourcesOn(app)` once into `cylinderSources` (its `app` type gains an optional `flags`) and passes it to `sampleShadowFlickerInto`. The ride HUD's `shadowFlickerPhase` reads the same scratch, so it follows too.
5. Existing calls of `sampleShadowFlickerInto` in `transit.test.ts` pass `false` explicitly; no assertion changed.

## Other scheme callers in `@arcward/sim`

Found with a grep for `lightAt(`, `lightAtInto(`, `lightUniforms(` and `dayFractionAt(` over `packages/sim/src`. None feeds a render pass, so each stays on the scheme with its reason in the new guard (`packages/sim/src/frame-light-callers.test.ts`): `agent-api/observe.ts` (observation text for agents), `fauna/state.ts` (fauna night and twilight behaviour), `survival/system.ts` (gameplay exposure), `thermals/field.ts` (soaring lift and its variometer HUD; the thermal plumes pass samples the frame light itself), `weather-terminator/field.ts` (HUD and audio captions; its render bridge sends only the repaired-segment mask, checked in `apps/web/src/weather-terminator/boot.ts`).

## Tests

- `packages/sim/src/transit/cylinder-light-sources.test.ts` (new). Fixtures: `amber-hollow` closed (`ends: 'caps'`) with one window source (6 strips) or one lamp sized to full daylight at the wall, each source's phase set so its day fraction 0 falls at the scheme's noon at the test point; a fixture case checks the scheme is at full daylight there (`sunVisible > 0.9`). At the sources' night with the flag: `sunVisible = 0`, band phase equal to the source's day fraction (0), no crossings; without the flag the scheme's day (`sunVisible > 0.9`, band phase 0.5). The lamp cylinder at the lamp's noon with the flag is lit (`sunVisible = 1`, band phase 0.5, where the scheme's band phase is 0). A ride through `stepTransit` on a world with and without the flag records the dark and the lit flicker. A closed cylinder on the shadow-square `amber-reach` great base, at its lamp's night with the flag and a ride speed at which the plain base's plates flicker, has no crossings (`dayNightTransitionsPerS = 0`, `flickerHz = 0`), and without the flag its sample equals the plain base's. Flag-off identity: on `amber-hollow`, an open ring carrying a source list and a closed cylinder without sources, the whole sample with the flag on equals the plain ring's with it off at seven times of day and three speeds; a closed cylinder with sources and the flag off equals the plain ring's sample.
- `packages/light/src/cylinder-sources/frame-light.test.ts`: `hasCylinderLightSources` on closed, empty, missing and open; `frameLightAtInto` on the 96 by 64 grid (position three turns on) equals `cylinderSourcesLightInto` with the flag on the closed cylinder and `lightAtInto` with it off or on an open ring with sources; `frameDayFractionAt` follows the window source when a lamp is listed first, the lamp when alone, and `dayFractionAt` otherwise; `cylinderSourceDayFraction` is 0.5 at a source's noon.
- Guards: `packages/sim/src/frame-light-callers.test.ts` (new; the scheme callers listed above, and `sampleShadowFlickerInto` taking `cylinderSources` and passing it to `frameLightAtInto` and `frameDayFractionAt`); `apps/web/src/flags/cylinder-light-sources-web-callers.test.ts` gains a case that the transit boot reads the page flag and passes it to `sampleShadowFlickerInto`; `packages/render/src/sky/frame-light-callers.test.ts` keeps `sky/light-compat.ts` listed (it still packs the scheme in `skyLightFill` and `frameLightUniforms`) with its reason updated.

Break-the-code checks (each mutation run, then the file restored from a copy): `frameLightAtInto` and `frameDayFractionAt` given `false` in `kinematics.ts` fails 5 of the 10 new sim cases (both night cases, the lamp-noon case, both ride cases); only `frameDayFractionAt` given `false` fails 3 (both night cases and the lamp noon, on the band phase); `stepTransit` passing `false` fails both ride cases; the transit boot passing `false` fails the web guard's new case; the band phase mutation fails the sim guard's flag case; an added `lightAtInto(` call in `transit/state.ts` fails the sim guard's list case. The plate gate was written test first: the shadow-square case failed before the gate was added (the plates gave the flag-on sample a non-zero crossing rate) and passes with it. The flag-off identity cases cannot fail when the change is removed (they guard against the flag leaking onto rings it must not touch).

## Checks (no performance figures)

The machine was under heavy load from other sessions throughout.

- `tsc --noEmit` clean in `packages/light`, `packages/sim`, `packages/render` and `apps/web`.
- `packages/light`: `vitest run` (10 files, 67 tests) passes.
- `packages/sim`: `vitest run --project node src/transit src/frame-light-callers.test.ts` passes.
- `packages/render`: `vitest run --project node` over `src/sky/light-compat.test.ts`, `src/sky/frame-light-callers.test.ts`, `src/sky/cylinder-sources.test.ts`, `src/index.test.ts` passes.
- `apps/web`: `vitest run --project node` over `src/flags/cylinder-light-sources-web-callers.test.ts`, `src/flags/cylinder-light-sources-web-effects.test.ts`, `src/flags/cylinder-light-sources.test.ts`, `src/transit/transit.test.ts` passes.
- `apps/web` Chromium (`chromium-isolated`, run on the fleet host m3-macbook over this tree): `src/transit/transit.browser.test.ts` passes.
- `pnpm exec biome check --write` on every touched file: clean.
- `node tools/check/src/cli.ts`: passed (all repo checks, including layers, task files and ip-hygiene).

## Left unfinished

- Not exercised: the transit-ride pass on a real GPU and the deployed page inside a cylinder at night with the flag on (the task's `needs-gpu-check` run on Paul's computer, and a preview deploy once the branch is pushed).
- Fauna night behaviour inside a closed cylinder still follows the scheme with the flag on (`fauna/state.ts`): a creature can roost under a lit lamp. It is gameplay, outside this flag's rule (drawn light follows the sources), but it is the sim caller whose purpose is closest to matching what the player sees.
