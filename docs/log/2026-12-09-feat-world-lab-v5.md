# 2026-12-09 — World Lab v5: All 11 Pluggable World Generators, 9 One-Click Showcase Cards & "Randomize Seed" Roller

- **Author:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-world-lab-v5`
- **Scope:** Strictly inside `packages/ui/src/panels/world-lab/{types,panel,panel.test,panel.browser.test}.ts` + this log file. Zero edits to `packages/ui/src/index.ts`, `packages/ui/src/panels/world-lab/public.ts`, `apps/web/`, `packages/core`, or `pnpm-lock.yaml`. Cold-boot bundle-diet unchanged.

## What Changed

1. **All 11 Built-In Pluggable World Generators (`types.ts`, `panel.ts`):**
   - Expanded `WORLD_LAB_DEFAULT_GENERATORS` from 9 -> **11** by adding `desert-dunes-v1` (*Desert Dunes & Oasis*) and `glacial-icecap-v1` (*Glacial Icecap & Nunataks*) into the *Biomes* `<optgroup>`.
   - Updated the dialog subtitle to reflect 11 pluggable worldgen profiles.

2. **9 One-Click Showcase Cards (`types.ts`, `panel.ts`):**
   - Expanded `WORLD_LAB_SHOWCASE_CARDS` from 7 -> **9** by adding *Golden Dune Ergs* (`desert-dunes-v1`) and *Polar Icecap* (`glacial-icecap-v1`).

3. **World Seed Input + 1-Click "Randomize Seed" Roller (`types.ts`, `panel.ts`):**
   - Added pure deterministic `sanitizeWorldSeedSlug`, `extractWorldSeedFromHref`, and `rollWorldLabSeed` (`12 × 12 = 144` pronounceable Ringworld/Habitat slugs, zero `Math.random` / wall-clock calls, always distinct from the current seed).
   - Updated `buildWorldLabUrl` to rewrite `/r/<seed>` or `/w/<seed>` cleanly (preserving `/r/` vs `/w/` mode and dropping stale sector subpaths) when `selection.seed` is explicitly edited or rolled.
   - Added a **World Seed / Ring Name** row (`input.aw-worldlab-seed-input` + `button[data-action="randomize-seed"]`) inside the World Lab dialog announcing `"Rolled seed: <slug>."` via `aria-live="polite"`, with WCAG 2.2 AA (`>= 4.5:1`), `focus-visible`, `forced-colors: active`, `#5106`-clean CSS, zero `innerHTML`, and full `teardownDom()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`, incl. `exports`, `determinism`, `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `biome check packages/ui/src/panels/world-lab/`: **PASS (`5` files, `0` issues)**
- `tsc --noEmit` (`packages/ui` & `apps/web`): **PASS (`0` errors)**
- `@arcward/ui` Node Vitest (`src/panels/world-lab/panel.test.ts`): **1/1 file, 4/4 PASS (`293 ms`)**
- `@arcward/web` Node Vitest (`src/world-lab/boot.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`): **4/4 files, 13/13 PASS (`4.04 s`)**
- `vite build apps/web`: **PASS (`1,607` modules, `4.38 s`)**
- Real Chromium (`packages/ui` `--project chromium-isolated src/panels/world-lab/panel.browser.test.ts`): verified during independent pre-verification + CI.
