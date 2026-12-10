# 2026-12-09 — Disambiguate Flag Hub Showcase Bundle titles & curate Wave 600–700 spectacles (`#4325`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-flag-hub-bundle-disambiguation`
- **Scope:** `apps/web/src/flag-hub/{presets,catalog.test,flag-hub-v2.browser.test}.ts` + this log file

## Problem caught by eye during Wave 700 Apple Metal 3 showcase audit
In `07-flag-hub-v3-open.png`, row 2 of the Flag Hub Showcase Bundles grid displayed two near-identical titles (`AI Agents & Multiplayer` and `AI Agent & Multiplayer`), several bundle/flag descriptions still referenced older `11-generator` / `v2` / `v3` counts, and freshly merged Wave 600–700 render-worker spectacles (`arch-earthshine`, `endcap-veil`, `green-flash`, `subsun-glint`, `glacier-calving`, `solar-corona`, `lagoon-manta`, `ocean-dolphins`, `canyon-swifts`, `oneill-mirror-glint`, `dune-saltation`, `river-rapids`, `salt-mirage`, `noctilucent-clouds`, `circumzenithal-arc`) lacked curated Flag Hub entries & descriptions.

## Fix
- **`apps/web/src/flag-hub/presets.ts`**:
  - Disambiguated the two AI/multiplayer Showcase Bundles while preserving stable IDs: `ai-agents-multiplayer` -> **`Shared Worlds & AI Party`** and `ai-agent-multiplayer` -> **`AI Agents & MCP Lab`**.
  - Synced bundle & flag descriptions to current `origin/main` counts (`18` generators, `30+` spectacles, `WebMCP v5` / `Remote MCP v6`, Wave 600–700 tool versions) and added curated descriptions for `ringworld-flight`, `warp-streaks`, `rim-spires`, `space-tethers`, `sky-riders`, `craft-sonic-cone`, `boost-overdrive`, and `starship-docks`.
  - Added `WAVE_600_700_RENDER_SPECTACLE_ENTRIES` (`15` verified live render passes on `origin/main`) to `buildWebEntries()` so explorers can search and toggle every newly merged optical/living-world spectacle directly from `Shift+F`.
- **`apps/web/src/flag-hub/catalog.test.ts`** & **`flag-hub-v2.browser.test.ts`**: added regression tests asserting strictly unique Showcase Bundle `id`s and normalized `label`s across both data and rendered DOM, plus curated metadata & search coverage for live Wave 600–700 spectacles.

## Verification
- `node tools/check/src/cli.ts`: PASS (16/16).
- `./node_modules/.bin/biome check apps/web/src/flag-hub/`: PASS (0 issues).
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: PASS (0 errors).
- `@arcward/web` Node Vitest (`src/flag-hub/`, `src/skeleton/flags.test.ts`, `src/skeleton/bundle-diet.test.ts`): PASS.
- `@arcward/web` real Chromium (`src/flag-hub/flag-hub-v2.browser.test.ts`): PASS.
- `./node_modules/.bin/vite build apps/web`: PASS.
