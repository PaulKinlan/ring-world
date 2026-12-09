# 2026-12-09 — World Lab v6 (`?flags=world-lab`): All 13 Live Pluggable Generators, 11 Showcase Cards, Category Filter & Live Registry Sync

**Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-world-lab-v6`

## What Changed

Upgraded **World Lab (`?flags=world-lab`)** to **v6**, strictly inside `packages/ui/src/panels/world-lab/**` and `apps/web/src/world-lab/**` (zero edits to `apps/web/src/flags/world-lab.ts`, `packages/core`, `packages/worldgen/`, `packages/ui/src/index.ts`, other HUD modules, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills; existing `.aw-worldlab-open` trigger, `dialog.aw-worldlab-dialog`, and `Alt+Shift+0` shortcut preserved byte-for-byte):

1. **13 Live Pluggable Generators & Dynamic Registry Sync (`packages/ui/src/panels/world-lab/types.ts`, `apps/web/src/world-lab/boot.ts`):**
   - Added freshly merged `karst-towers-v1` (*Karst Limestone Spires*) and `braided-delta-v1` (*Braided River Delta*) to `WORLD_LAB_DEFAULT_GENERATORS` (`11 -> 13`), updating the panel subtitle dynamically (`${generators.length} pluggable worldgen profiles`).
   - Added `resolveLiveWorldLabGenerators()` in `apps/web/src/world-lab/boot.ts` merging `@arcward/worldgen`'s live `listWorldGenerators()` with curated World Lab metadata so newly registered generators appear automatically.
2. **11 Curated Showcase Cards & Category Filter (`packages/ui/src/panels/world-lab/types.ts`, `panel.ts`, `public.ts`):**
   - Added 2 new 1-click Showcase Cards (`9 -> 11`): `karst-spires` (*Karst Spires* -> `karst-towers-v1`) and `braided-delta` (*Braided Delta* -> `braided-delta-v1`).
   - Added **Showcase Category Filter (`All | Habitats | Water & Coast | Peaks & Canyons | Extreme`)** (`WORLD_LAB_SHOWCASE_CATEGORIES`, `filterWorldLabShowcaseCards()`, `role="group"`, `aria-pressed`) + polite live counter (`[data-showcase-count]`, `aria-live="polite"`) inside `dialog.aw-worldlab-dialog` with WCAG 2.2 AA contrast (`#f4f7fc` on `#141c2c`, `#f8fafc` on `#1e3a5f`), `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, and `#5106`-clean CSS.
3. **"Launch with Living Explore" Toggle Verification:**
   - Verified `button[data-action="toggle-living-explore"]` (`role="switch"`) cleanly preserves `?gen=<id>` when OFF and appends `living-explore` cleanly to `?flags=` when ON across all 13 generators (incl. `karst-towers-v1` & `braided-delta-v1`).
4. **Tests:**
   - Updated `packages/ui/src/panels/world-lab/panel.test.ts`, `packages/ui/src/panels/world-lab/panel.browser.test.ts`, and `apps/web/src/world-lab/boot.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `exports`, `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `pnpm exec biome check packages/ui/src/panels/world-lab/ apps/web/src/world-lab/`: **PASS (`7` files, `0` issues)**
- `pnpm --filter @arcward/ui typecheck` & `pnpm --filter @arcward/web typecheck`: **PASS (`0` errors)**
- `@arcward/ui` Node Vitest (`panel.test.ts`): **1/1 file, 4/4 PASS**
- `@arcward/web` Node Vitest (`boot.test.ts`, `flags.test.ts`, `bundle-diet.test.ts`, `flag-hub/catalog.test.ts`): **4/4 files, 13/13 PASS**
- `pnpm --filter @arcward/web build`: **PASS**
- Real Chromium `packages/ui/src/panels/world-lab/panel.browser.test.ts` runs in CI / unsandboxed Chromium.
