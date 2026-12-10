# 2026-12-09 — Living Explore v2 Categorized Drawer & Preset Packs (`?flags=living-explore`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-living-explore-v2`  
**Scope:** Strictly inside `apps/web/src/living-explore/**` + this log (zero edits to `packages/core`, `packages/ui`, `apps/web/src/flag-hub/`, `apps/web/src/flags/living-explore.ts`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What Changed

1. **Fixed `@visual-qa` `#3119` Catch #3 (`apps/web/src/living-explore/compose.ts`):**
   - Removed the debug cyan `worldgen-notable-features` banner from default `LIVING_EXPLORE_FLAGS` so it no longer collides with `Captions: On` at bottom-center by default.
   - Kept `worldgen-notable-features` cleanly toggleable as an opt-in Debug switch (`aria-checked="false"` by default) inside the drawer's `Debug (Opt-In)` section alongside `perf-profiler`.
2. **Upgraded Curated Default Bundle (`LIVING_EXPLORE_FLAGS`, 18 flags):**
   - Included freshly merged headline improvements (`interaction-v2`, `traversal-feel`, `weather-coupled`, `audio-director`, `controls-guide`, `contextual-hud`) alongside the core exploration stack.
   - Added pure `flagByName(name, registeredFlags)` lookup helper so both default bundle composition and drawer sections/presets safely skip any flag not yet registered on `main` without coupling to unmerged PRs.
3. **Categorized Explore Modes Drawer + 3 One-Click Preset Packs (`apps/web/src/living-explore/boot.ts`):**
   - Preserved 100% of `@visual-qa`'s `#2495` fixes: `top: 12px; right: 168px` zero-overlap placement clearing `Share | Saved`, plus capture-phase `Escape` dismissal (`addEventListener('keydown', ..., true)` paired cleanly in `stop()`) with trigger focus restoration.
   - Top **Preset Packs** strip with 3 one-click packs:
     - **Cinematic Explore** (`living-explore`, `render-hifi`, `atmo-hifi`, `sky-delighters`, `weather-coupled`, `audio-director`, `contextual-hud`)
     - **O'Neill Habitat Lab** (`living-explore`, `world-lab`, `oneill-cylinder`, `models`, `craft`, `ring-thermals`)
     - **AI Explorers** (`living-explore`, `webmcp`, `mcp-connect`, `agent-explorer`, `explorer-avatars`, `live-presence`, `shared-edits` — filtered via `resolvePresetFlags` so unmerged flags are skipped cleanly until they land)
   - Categorized interactive `role="switch"` sections: **Traversal & Controls**, **Atmosphere & World**, **AI Agents & Habitats**, and **Debug (Opt-In)**, plus a **Bare Minimal** reset button in the footer.
   - WCAG 2.2 AA (`>= 4.5:1`, verified in real Chromium over pure-white sky backdrop), zero `innerHTML`, `#5106`-clean CSS (`body:has(.aw-ui.aw-clean)`, zero `!important`, zero `.aw-ui[hidden]`, ref-counted `<style>` cleanup), constrained `max-height: min(76vh, calc(100vh - 72px))` scroll container, and `prefers-reduced-motion` support.
4. **Tests (`apps/web/src/living-explore/living-explore.test.ts`, `living-explore.browser.test.ts`):**
   - Pinned 18-flag bundle, exclusion of `worldgen-notable-features` by default, `flagByName` safe skipping, 3 Preset Packs, categorized section toggles (`no-<flag>` vs opt-in add/remove), `#2495` placement & capture-phase `Escape` focus restore, WCAG 2.2 AA computed contrast, `.aw-clean` hiding, and idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`14/14` — `layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`)
- `biome check apps/web/src/living-explore/`: **PASS** (`4` files, `0` errors, `0` warnings)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`living-explore.test.ts`, `bundle-diet.test.ts`, `flags.test.ts`, `flag-hub/catalog.test.ts`): **4/4 files, 16/16 PASS**
- `@arcward/web` Chromium Vitest (`chromium-isolated` & `vitest.copy.config.ts` `living-explore.browser.test.ts`): **1/1 PASS** (`11 ms`)
- `vite build apps/web`: **PASS** (`1,411` modules, `1.04 s`)
