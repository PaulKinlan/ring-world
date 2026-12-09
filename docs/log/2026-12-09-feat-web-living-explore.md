# 2026-12-09 — Curated `?flags=living-explore` Umbrella Preset & Explore Modes Drawer

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-web-living-explore`

## Summary (Concept Sweep Lens 1 #1, `#2822`)
Adds a single opt-in umbrella URL (`?flags=living-explore`) that composes Arcward's verified core exploration stack behind one flag (`0` overhead on bare `/`, zero `packages/core` or `flag-hub/presets.ts` edits):

- `apps/web/src/living-explore/compose.ts`: defines `LIVING_EXPLORE_FLAG = 'living-explore'`, the curated 15-flag `LIVING_EXPLORE_FLAGS` bundle (`worldgen-notable-features`, `app-atlas-store`, `ui-atlas-and-waypoints`, `ui-survey-callouts`, `ui-adaptive-scrim`, `photo-mode`, `a11y-settings`, `flag-hub`, `audio-ambience`, `audio-soundscape`, `audio-stings`, `interaction-v2`, `traversal-feel`, `first-light`, `ui-tool-dock`), `LIVING_EXPLORE_WORKER_FLAGS` (`traversal-feel`), and `EXPLORE_MODE_PRESETS`. `resolveLivingExplorePlan()` strictly honors `no-<flag>` / `-<flag>` opt-outs, deduplicates against explicit `?flags=` and default flags, and safely skips any member flag not yet merged on `main`. `applyLivingExploreConfigure()` appends worker flags and delegates child `configure()` with reverse-order teardown.
- `apps/web/src/living-explore/boot.ts`: mounts a `#5106`-clean **Explore Modes** trigger pill + drawer (`Alt+Shift+L` / `Escape`, `0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`, `body:has(.aw-ui.aw-clean)`) for 1-click switching between **Living Explore**, **Flight & Craft**, **Shared Traces**, and **Bare Minimal** while preserving `/r/<ring>`, coordinates, quality, and hash.
- `apps/web/src/flags/living-explore.ts`: registers `?flags=living-explore` (auto-discovered by Flag Hub), delegating both `configure(opts)` and staggered `apply(app)` to composed web flags and lazy-loading the Explore Modes drawer.
- `apps/web/src/living-explore/living-explore.test.ts`: deterministic tests covering composition, opt-out symmetry (`no-*` / `-*`), zero duplicate flags, reverse-order configure teardown, drawer controls, hotkey guards, and `#5106` CSS hygiene.

## Verification
- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `content-manifest`, `no-innerhtml`, `no-aw-ui-hidden`, `perf-now`)
- `pnpm exec biome check apps/web/src/living-explore/ apps/web/src/flags/living-explore.ts`: PASS (`4` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` & `tsc -p tsconfig.node.json --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/living-explore/ src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts`: **3/3 files, 12/12 tests PASS** (`1.71 s`)
- `pnpm --filter @arcward/web build`: PASS (`1.97 s`)
