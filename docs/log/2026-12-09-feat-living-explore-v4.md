# 2026-12-09 — Living Explore v4: 14 Zero-HUD World-Life & Atmospheric Spectacles (`?flags=living-explore`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-living-explore-v4`  
**Scope:** Strictly inside `apps/web/src/living-explore/**` + this log (zero edits to `apps/web/src/flags/`, `flag-hub/`, `world-lab/`, `expedition-journal/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new HUD pills).

## What Changed

1. **14 Zero-HUD World-Life & Atmospheric Spectacles Active by Default (`apps/web/src/living-explore/compose.ts`):**
   - Expanded `LIVING_EXPLORE_DEFAULT_SPECTACLES` (and automatically `LIVING_EXPLORE_WORKER_FLAGS` & `LIVING_EXPLORE_FLAGS`, `22 -> 32` total flags) to fold in all **10 newly merged, ZERO-HUD, coalesced Metal 3 render passes** already live on `origin/main` alongside the v3 core 4 (`arch-optics`, `sun-shafts`, `shore-glow`, `hero-landmarks`):
     - `sky-flocks` (`#2638`) — soaring coastal & valley bird flocks
     - `sea-traffic` (`#2652`) — distant ring-sea craft & wakes
     - `coastal-surf` (`#2697`) — shoreline breaking surf & sunlit sea-spray mist
     - `habitat-lights` (`#2608`) — nocturnal shoreline & O'Neill habitat lights
     - `geothermal-plumes` (`#2667`) — volcanic fumarole steam plumes & hot-spring vents
     - `valley-mist` (`#2601`) — dawn/dusk valley ground mist pools
     - `ice-halo` (`#2631`) — 22° solar ice-crystal halo & sundogs
     - `galactic-band` (`#2635`) — nighttime Milky Way galactic star band
     - `noctilucent` (`#2653`) — electric-blue twilight polar mesospheric clouds
     - `cloud-glory` (`#2664`) — aviation anti-solar cloud glory & concentric diffraction corona
   - Every single spectacle runs purely in `@arcward/render` with strict `0`-draw fast-skips outside its time-of-day/biome/altitude window, adds **ZERO** HUD widgets (`0 px` HUD overlap preserved!), and honors `no-<flag>` / `-<flag>` opt-outs and Explore Modes drawer switches cleanly.
2. **Updated Categorized Drawer & 4 Preset Packs (`apps/web/src/living-explore/compose.ts`):**
   - Added drawer switches for `coastal-surf`, `geothermal-plumes`, `noctilucent`, `cloud-glory` (`defaultInBundle: true`), plus opt-in switches (`defaultInBundle: false`, keeping default HUD uncluttered!) for newly merged `field-guide` (`#2687`), `soaring-hud`, `sound-mixer`, and `audio-compass`, and updated `world-lab` summary (`5 -> 7` world generators).
   - Updated `EXPLORE_PRESET_PACKS` (`cinematic-explore`, `oneill-habitat-lab`, `photography-tour`) with the newly merged passes and opt-in tools.
3. **Tests (`living-explore.test.ts`, `living-explore.browser.test.ts`):**
   - Pinned all 32 composed flags (`14` default zero-HUD spectacles), zero HUD clutter invariants, `no-<flag>` / `-<flag>` opt-out symmetry, `opts.workerFlags` injection, and real Chromium drawer toggles + WCAG 2.2 AA `>= 4.5:1`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/living-explore/`: **PASS** (`4` files, `0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`living-explore/`, `skeleton/bundle-diet.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`): **4/4 files, 16/16 PASS** (`1.33 s`)
- `@arcward/web` Chromium Vitest (`chromium-isolated` `src/living-explore/living-explore.browser.test.ts`): **1/1 PASS** (`17 ms`, WCAG 2.2 AA `>= 4.5:1`, all 14 zero-HUD spectacles ON, opt-in HUD tools OFF)
- `vite build apps/web`: **PASS** (`1,536` modules, `1.35 s`)
