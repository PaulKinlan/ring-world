---
id: web-quiet-wonder-core-graduation
title: "Graduate hero-landmarks, habitat-lights, season-look, and unified quiet goals into serene core"
milestone: M3
wave: 32
package: apps/web
owns:
  - apps/web/src/flags/hero-landmarks.ts
  - apps/web/src/flags/habitat-lights.ts
  - apps/web/src/flags/web-vista-hunts.ts
  - apps/web/src/flags/web-first-lap.ts
  - apps/web/src/flags/web-season-look.ts
  - apps/web/src/flags/web-arch-telescope.ts
  - apps/web/src/skeleton/wire.ts
  - apps/web/src/skeleton/wire.test.ts
  - apps/web/src/skeleton/minimal-hud.browser.test.ts
  - apps/web/src/vista-hunts/**
  - apps/web/src/first-lap/**
  - apps/web/src/tool-dock/**
  - README.md
depends_on:
  - web-arrival-monolith-sightline
  - web-lore-approach-whispers
  - web-seed-ancient-echo-stones
  - web-vista-hunts
  - web-first-lap
  - web-season-look
critical_path: true
size: M
design: [20-core-loop.md, 28-lore-and-discovery.md, 31-onboarding.md, 53-first-lap.md, 57-vista-hunts.md, 62-the-land-through-the-year.md]
---

## Goal

Bring M3 ("The Living Ring", `#4853`) and M4/Quiet Wonder discovery (`#5375`) onto the default Arcward experience while keeping bare `/` serene and uncluttered (`#5374`, `2026-12-12-minimal-default-hud.md`): graduate `hero-landmarks`, nocturnal `habitat-lights`, and `season-look` (already 9/9 complete on `main`), retire premature M5 `gear` from `DOCKED_TOOLS_DEFAULT_FLAGS`, and surface `vista-hunts` + `first-lap` + `waypoints` through one quiet, collapsed-by-default **Goals / Discovery** entry inside `Tools` (with a 1-line post-`first-light` prompt instead of stacking extra corner HUD widgets).

## Consumes

- `HeroLandmarksPass` (`hero-landmarks`), `HabitatLightsPass` (`habitat-lights`), `SeasonLookPass` (`season-look`) via worker flag plumbing (`packages/render/src/frame/passes-lazy.ts`)
- `attachVistaHunts` (`apps/web/src/vista-hunts/boot.ts`), `attachFirstLap` (`apps/web/src/first-lap/boot.ts`), `DEFAULT_TOOL_DOCK_CATALOG` (`apps/web/src/tool-dock/boot.ts`)
- `SKELETON_DEFAULT_FLAGS`, `LIVING_RING_DEFAULT_FLAGS`, `WORLD_OBJECTS_DEFAULT_FLAGS`, `DOCKED_TOOLS_DEFAULT_FLAGS` (`apps/web/src/skeleton/wire.ts`)

## Produces

- Standalone descriptor flags `apps/web/src/flags/hero-landmarks.ts` and `apps/web/src/flags/habitat-lights.ts` (`?flags=no-hero-landmarks`, `?flags=no-habitat-lights`, gated off on `lowStart` / `?q=low`)
- Updated default lists in `apps/web/src/skeleton/wire.ts` (graduating `hero-landmarks`, `habitat-lights`, `season-look`, `vista-hunts`, `first-lap`; demoting premature M5 `gear` out of `DOCKED_TOOLS_DEFAULT_FLAGS`)
- Dormant/collapsed-by-default bare-`/` integration in `vista-hunts/ui.ts` & `first-lap/ui.ts` (preserving visible standalone triggers under explicit `?flags=vista-hunts` / `?flags=first-lap` while staying tucked under `Tools` -> **Discovery & Goals** on bare `/`, zero HUD overlap in `1440×900` and `390×844` `minimal-hud.browser.test.ts`, zero `.aw-clean` leaks)
- Updated `README.md` via `pnpm --filter @arcward/web flags:doc`

## Steps

1. Coordinate with `#5374` (`2026-12-12-deep-sweep-serene-core-and-pruning.md`) so `wire.ts` flag changes stay cleanly inside the ~35–45 serene core count.
2. Update `apps/web/src/skeleton/wire.test.ts` (replacing `L210`'s blanket `habitat-lights` exclusion per Paul's accepted `2026-12-12-quiet-wonder-discovery-loop.md` point 1 while preserving per-ring population variance from `2026-12-07-tone-varies-per-ring.md` and `?flags=no-habitat-lights` / Options control for empty rings) and `minimal-hud.browser.test.ts` assertions first.
3. Add standalone `hero-landmarks.ts` & `habitat-lights.ts` flag descriptors, wire worker pass graduation + `season-look`, tuck resting `vista-hunts` / `first-lap` pills behind `Tools` / post-`first-light` opt-in card on bare `/` (keeping explicit `?flags=` standalone mode unchanged), and remove premature `gear` from `DOCKED_TOOLS_DEFAULT_FLAGS`.
4. Run `pnpm --filter @arcward/web flags:doc` so `README.md` flag table and `flags-doc.test.ts` match identically.
5. Capture real Apple Metal 3 GPU frame timings confirming `hero-landmarks` + `habitat-lights` + `season-look` keep whole-frame hero `<= 12.0 ms` and laptop `lowStart` skips them cleanly.

## Definition of done

- `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict` passes in Chromium (`minimal-hud.browser.test.ts`, `flags-doc.test.ts`, `wire.test.ts`, `bundle-diet.test.ts`, `clean-view-coverage.test.ts`).
- `README.md` regenerated with `flags:doc` (`0` drift).
- Apple Metal 3 frame timing verified (`<= 0.15 ms` incremental overhead; `0` draws in daylight for `habitat-lights`) and logged in `docs/log/`.

## Needs a real GPU

- Whole-page Apple Metal 3 A/B frame timing comparing serene core default (`hero-landmarks` + `habitat-lights` + `season-look` ON) at `1080p` and `1440p` hero day/dusk/night views, attached to `docs/log/` and linked on `#5375` & `#4853`.

## Out of scope

- Removing/pruning `SCENERY_DEFAULT_FLAGS` or `audio-ambience/soundscape/stings` (tracked under `#5374` Deep Sweep pruning tasks).
- M4 shared-world `SidekickDO` / multiplayer server persistence (`collector-signal-fires`, `collector-ring-repairs`).
