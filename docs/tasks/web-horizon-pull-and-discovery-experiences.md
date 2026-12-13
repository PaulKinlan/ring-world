---
id: web-horizon-pull-and-discovery-experiences
title: "Diegetic Horizon Pull cues (zero HUD waypoint spam) and Field Guide discovery entries for Signature World Experiences"
milestone: M4
wave: 40
package: apps/web
owns:
  - packages/render/src/horizon-cues/**
  - packages/render/src/frame/passes-lazy.ts
  - packages/render/src/frame/passes-lazy.test.ts
  - apps/web/src/experiences/**
  - apps/web/src/field-guide/experience-entries.ts
  - apps/web/src/field-guide/experience-entries.test.ts
  - apps/web/src/field-guide/live-discoveries.ts
  - apps/web/src/field-guide/field-guide.test.ts
depends_on: [worldgen-world-experience-deck, render-micro-ecology-serenity-director]
critical_path: false
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 20-core-loop.md, 28-lore-and-discovery.md, 34-rendering-pipeline.md, 67-ui-house-style.md]
---

## Goal

Bring Wave 40's Signature World Experiences (`#5674`) to life on the horizon without a single floating HUD waypoint or compass chevron by adding a subtle diegetic `HorizonCuesPass` in `packages/render/src/horizon-cues/` (atmospheric light shafts, twilight bloom-valley glow, tidal mirror shimmer, rising geothermal vapour & circling soarers, distant migration ribbons) paired with a lazy `apps/web/src/experiences/` proximity/harmonic-resonance controller that logs discoveries as naturalist Field Guide entries with shareable `/r/` world addresses (tracked in `#5678`, decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

## Consumes

- `generateWorldExperienceDeck`, `WorldExperienceDeck`, `WorldExperienceSite`, `WorldExperienceKind` from `@arcward/worldgen` (`#5674`)
- `MicroEcologySerenityDirector` & `LifeDensityMode` from `#5672` (respects `Minimal` quiet mode and post-first-view lazy mounting without adding any default-on URL flag)
- `packages/render/src/frame/{hifi-hooks.ts,passes-lazy.ts}` (`applySharedColorViewport`, `PASS_METADATA`, `PASS_ORDER`)
- `apps/web/src/field-guide/live-discoveries.ts` (`FIELD_GUIDE_LIVE_DISCOVERY_EVENTS`, `parseFieldGuideLiveDiscovery`, `FieldGuideLiveHighlight`) — already subscribed by `apps/web/src/field-guide/boot.ts` so `boot.ts` (`1735/1735` LOC) and `entries.ts` (`876/876` LOC) remain untouched!
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§6.2 diegetic horizon cues & zero-HUD-clutter rules)

## Produces

- `packages/render/src/horizon-cues/` (every non-test file `<= 600` LOC):
  - `types.ts`: `HORIZON_CUES_FLAG = 'horizon-cues'`, `HORIZON_CUES_PASS_ORDER = PASS_ORDER.atmosphere + 14` (`314`), `HORIZON_CUES_MAX_SITES = 8`, `HORIZON_CUES_HDR_CAP = 1.6`, `HorizonCueInput`, `HorizonCuesPassStats`.
  - `placement.ts`: pure, zero-allocation packing of active `WorldExperienceSite` cues within `[300 m, 14,000 m]`, applying smooth near-arrival fade-out below `400 m` (so physical monoliths/valleys take over seamlessly), time-of-day gating (`biolum-bloom-valley` active at `sunElevDeg < 10°`, `tidal-mirror-basin` boosted near golden hour / bright archlight), and O'Neill Option B glass-strip clipping.
  - `horizon-cues.wgsl`: `shader-f16` + `f32` coalesced atmospheric cue shader (soft light shaft, twilight canopy glow veil, horizon mirror glint, rising thermal vapour plume + circling soaring ring, distant migration ribbon), reversed-Z `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, hue-preserving `HORIZON_CUES_HDR_CAP`, exact `0`-px `prefers-reduced-motion` freeze.
  - `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`: `HorizonCuesPass` executing `0` draws when no cue is in range or `serenityGain <= 0.005`, `0` per-frame heap allocations in `encode()`.
- `packages/render/src/frame/passes-lazy.ts` & `passes-lazy.test.ts`:
  - Adds the single `'horizon-cues': { flag: 'horizon-cues' }` entry to `PASS_METADATA` (strictly after `#5672` merges; zero new default-on URL flags so `MAX_DEFAULT_ON_FLAGS = 69` stays untouched!).
- `apps/web/src/experiences/` (every non-test file `<= 600` LOC, lazy-loaded post-first-view, `+0 B` cold boot on bare `/`):
  - `controller.ts`: evaluates player `RingPos` against the active regional `WorldExperienceDeck` at `2 Hz` (`<= 0.05 ms` CPU), persists discovered site IDs in `localStorage` (`arcward.experiences.v1`, strict `<= 16_384` byte cap, private-browsing safe), and feeds visible sites to `HorizonCuesPass`.
  - `harmonic-cue.ts`: emits non-blocking spatial harmonic resonance cue events (`arcward:experience-harmonic`) when within `1,200 m` of a `monolith-sanctuary` or `geothermal-updraft-spire` for `@arcward/audio` / audio-director integration without hard coupling.
  - `field-guide-bridge.ts`: dispatches `'arcward:world-experience'` `CustomEvent` when the player enters `site.discoveryRadiusM` (`120–350 m`) — strictly zero floating HUD diamond/waypoint DOM nodes or intrusive modal popups!
- `apps/web/src/field-guide/experience-entries.ts` (`<= 600` LOC) + `experience-entries.test.ts` + additive parser in `apps/web/src/field-guide/live-discoveries.ts` (keep `<= 600` LOC):
  - Formats discovered Signature World Experiences into concise naturalist Field Guide entries (ring-consistent name, ecological/geological/Builder summary, twilight/soaring physical note, and shareable `/r/` location coordinate).

## Steps

1. Write unit tests first in `packages/render/src/horizon-cues/pass.test.ts`, `apps/web/src/experiences/experiences.test.ts`, and `apps/web/src/field-guide/experience-entries.test.ts` verifying:
   - Near-arrival fade-out below `400 m`, `0` draws when all sites are out of `[300 m, 14,000 m]` or muted (`Minimal` life density), twilight gating for `biolum-bloom-valley`, `prefers-reduced-motion` freeze, and `0` per-frame CPU allocations.
   - `2 Hz` proximity discovery trigger at `<= discoveryRadiusM`, idempotent persistence under `arcward.experiences.v1` (`<= 16 KB` cap, corrupt storage resilience), and `'arcward:world-experience'` parsing inside `parseFieldGuideLiveDiscovery`.
   - Zero HUD waypoint/arrow/distance DOM overlays injected into the viewport (`minimal-hud.browser.test.ts` clean).
2. Implement `packages/render/src/horizon-cues/*` and register `'horizon-cues'` in `packages/render/src/frame/passes-lazy.ts`.
3. Implement `apps/web/src/experiences/*`, `apps/web/src/field-guide/experience-entries.ts`, and the additive event branch in `apps/web/src/field-guide/live-discoveries.ts` (leaving `boot.ts` `1735` and `entries.ts` `876` untouched!).
4. Run `pnpm --filter @arcward/render test:node`, `pnpm --filter @arcward/render test:browser` (`horizon-cues`), `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/web test:browser` (`experiences` + `minimal-hud`), and `TURBO_FORCE=true pnpm check --strict`.
5. Record measured GPU/CPU timings and screenshots in `docs/log/YYYY-MM-DD-web-horizon-pull-and-discovery-experiences.md`.

## Definition of done

- All 5 Signature World Experience types project subtle, atmospheric, strictly diegetic horizon cues (`HorizonCuesPass`, `<= 0.12 ms` Metal 3 GPU, `0.00 ms` out of range or `Minimal` life density, `0` per-frame allocations) that dissolve smoothly within `400 m` of arrival.
- Discovering a site persists cleanly in `arcward.experiences.v1` and adds a naturalist Field Guide entry with a shareable `/r/` link — with **zero** floating HUD waypoint diamonds, arrows, or distance spam (`minimal-hud.browser.test.ts` green).
- Bare `/` cold-boot JS adds `+0 B`, `MAX_DEFAULT_ON_FLAGS` stays `<= 69`, `live-discoveries.ts <= 600` LOC, `boot.ts` (`1735`) & `entries.ts` (`876`) untouched, zero `@arcward/core` edits, zero IP-hygiene violations, and `pnpm check --strict` passes.

## Needs a real GPU

- Run `pnpm bench --gpu-check` (Apple Metal 3) measuring `HorizonCuesPass` GPU time with 5 regional sites visible on the horizon (`<= 0.12 ms`) and `0.00 ms` when out of range or under `Life Density: Minimal`.
- Attach Metal 3 horizon screenshots showing distant diegetic pull (monolith light shaft, dusk bloom valley glow, geothermal spire vapour + soarers) and arrival Field Guide discovery entry proving zero HUD waypoint clutter.

## Out of scope

- `WorldExperienceDeck` worldgen placement & spacing logic (`#5674`).
- `MicroEcologySerenityDirector` & `Life Density` Options UI (`#5672`).
- New `@arcward/audio` AudioWorklet DSP synth work (controller emits opt-in event metadata only).
