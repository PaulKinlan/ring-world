# 2026-12-13 — Wave 40 Pillar 4B: Diegetic Horizon Pull & Field Guide Discovery Experiences (`#5678`)

- Agent: `[antigravity gemini-flash-next]`
- Branch: `antigravity/feat-5678-web-horizon-pull-and-discovery-experiences`
- Issue: `Closes #5678` (un-mirrored and wired directly to landed `#5674` `@arcward/worldgen` `WorldExperienceDeck` and `#5672` `@arcward/render` `MicroEcologyPassControl` / `LifeDensityMode`)

## What was built

1. **Diegetic Horizon Pull Render Pass (`packages/render/src/horizon-cues/` & `packages/render/src/frame/passes-lazy.ts`):**
   - `types.ts` (`141` LOC), `placement.ts` (`450` LOC), `horizon-cues.wgsl` (`245` LOC), `pass.ts` (`546` LOC), `index.ts` (`47` LOC barrel keeping `packages/render/src/index.ts` `560 <= 600` LOC after `#5704` merged), `pass.test.ts`, and `pass.browser.test.ts` (all new non-test `.ts` files strictly `<= 600` LOC).
   - Registered behind opt-in `?flags=horizon-cues` (`0` new default-on flags; `MAX_DEFAULT_ON_FLAGS` stays `<= 69`) at verified-unused execution order `PASS_ORDER.clouds + 83 = 393` in `packages/render/src/frame/passes-lazy.ts` and exported cleanly via `packages/render/src/index.ts`.
   - Implements `#5672` `MicroEcologyPassControl` (`setSerenityGain(gain, densityScale)`) explicitly on `HorizonCuesPass` and honors `LifeDensityMode` in `LazyEcology.allow` (`minimal` -> `(0, 0)` `0`-draw early skip, `serene` -> `(1, 0.75)`, `rich` -> `(1, 1)`).
   - Preserves Layer-6 package isolation with `HorizonCueSiteInput` structurally matching `@arcward/worldgen`'s `WorldExperienceSite` (`#5674`).
   - Projects all 5 Signature World Experience cues in one instanced draw call (`draw(6, visible)`) with zero floating HUD waypoints/arrows:
     - `monolith-sanctuary` -> slender pale culture-tinted atmospheric light column
     - `biolum-bloom-valley` -> twilight canopy mist luminescence (`sunElevDeg < 10 deg`)
     - `tidal-mirror-basin` -> golden-hour / archlight horizon specular shimmer veil
     - `geothermal-updraft-spire` -> rising mineral vapour plume + circling high-altitude thermal soarers
     - `migration-corridor` -> distant ridgeline gliding silhouette ribbon
   - Enforces wrap-safe shortest-arc distances across `s = 0 / C`, smooth near-arrival dissolution (`[300 m, 400 m]`), closed-cylinder Option B glass window strip exclusion, airless/wrecked ring biological suppression, `setSerenityGain(gain, densityScale)` early `0`-draw skip (`<= 0.005`), `shader-f16` + `f32`, reversed-Z `greater-equal` depth testing, zero `pow`/`discard`/derivatives, `prefers-reduced-motion` exact freeze, and `0` per-frame CPU allocations in `encode()`.
2. **Regional Proximity, Spatial Harmonic Resonance & Field Guide Discovery Bridge (`apps/web/src/experiences/` & `apps/web/src/field-guide/`):**
   - `apps/web/src/experiences/{types.ts,harmonic-cue.ts,field-guide-bridge.ts,controller.ts,index.ts,experiences.test.ts}` (every non-test file `<= 258` LOC; lazy-loaded post-first-view, `+0 B` cold boot on bare `/`).
   - Consumes live `@arcward/worldgen` exports (`BuilderStyleFamily`, `ExperiencePeakWindow`, `HorizonCueKind`, `LoreConceptId`, `WORLD_EXPERIENCE_KINDS`, `WorldExperienceDeck`, `WorldExperienceKind`, `WorldExperienceSite`) and `@arcward/render` exports (`HorizonCueSiteInput`, `LifeDensityMode`, `MicroEcologyPassControl`) with zero local mirrors or shims.
   - Evaluates proximity at `2 Hz` (`500 ms` interval), emits non-blocking `arcward:experience-harmonic` cues within `1,200 m` of monolith sanctuaries and geothermal spires (preferring `@arcward/worldgen` `site.harmonicHz` when provided, muted under `LifeDensityMode: 'minimal'`), persists discovered experiences under `arcward.experiences.v1` (`<= 16 KB` cap, prototype-pollution safe), and dispatches `arcward:world-experience` and `arcward:ring-specimen` (unique ring fauna morphology & alien flora lineages) with shareable `/r/<ring>?s=...&u=...` links.
   - `apps/web/src/field-guide/experience-entries.ts` (`231` LOC, keyed via `@arcward/worldgen` `WorldExperienceKind`) + `experience-entries.test.ts` wired via `apps/web/src/field-guide/live-discoveries.ts` (`439` LOC, `<= 600` LOC cap) — leaving frozen `boot.ts` (`1735/1735` LOC) and `entries.ts` (`876/876` LOC) untouched.
   - Registered `arcward.experiences.v1` in `apps/web/src/save-registry/stores.ts` (`16 KiB` cap) and `['horizon-cues', 'horizon-cues']` in `apps/web/src/flag-hub/render-pass-flags.ts` (`1:1` parity with `PASS_METADATA`).
   - Synced `README.md` generated flags table (`277 flags, 66 on by default`) via `pnpm --filter @arcward/web flags:doc`.

## Upstream `#5674` & `#5672` un-mirroring

- Merged `origin/main` containing `#5674` (`WorldExperienceDeck`) and `#5672` (`MicroEcologySerenityDirector` / `LifeDensityMode`).
- Removed local `#5674` mirrors in `apps/web/src/experiences/types.ts` and `apps/web/src/field-guide/experience-entries.ts`, removed `loreHook` mirror field from `field-guide-bridge.ts`, exported `LifeDensityMode` + `MicroEcologyPassControl` from `packages/render/src/index.ts`, wired `LazyEcology.allow` (`packages/render/src/frame/passes-lazy.ts`) + `WorldExperienceController.setLifeDensity` (`apps/web/src/experiences/controller.ts`), and added a live `generateWorldExperienceDeck(ringContext(...))` + `HorizonCuesPass` + `LifeDensityMode` + Field Guide integration test in `apps/web/src/experiences/experiences.test.ts`.

## Verification (Part-1 — Node, Typecheck, Lint, Build, Repo Checks; Zero Chromium)

- `@arcward/render`: `typecheck`, Biome check, `horizon-cues/pass.test.ts` (`6/6`), `frame/passes-lazy.test.ts` (`8/8`), and full `pnpm check --strict --browser=none` passed on final un-mirrored commit (awaiting `[chromium-slot]` for Part-2 WebGPU/Chromium browser suite).
- `@arcward/web`: `typecheck`, `flags:doc` (`4/4`), `experiences.test.ts` (`6/6` incl. live `@arcward/worldgen` deck + `HorizonCuesPass` + `LifeDensityMode`), `field-guide/{experience-entries,field-guide}.test.ts` (`4/4` + `10/10`), and full `pnpm check --strict --browser=none` passed cleanly.
