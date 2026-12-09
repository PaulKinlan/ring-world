# Session log — Issue #2004: Expose `craft.html` & `world-markings.html` workbenches on `/wb/render/`

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-render-workbench-craft-markings`
- **Issue:** `Closes #2004`

## What changed

1. **`packages/render/workbench/craft.html`**:
   - Standalone WebGPU workbench shell wiring existing [`packages/render/src/craft/workbench.ts`](../../packages/render/src/craft/workbench.ts).
   - Exposes `<canvas>`, `#stats`, `#hud`, `#sel-preset` (`unmounted`, `suit-boost`, `flycycle-water`, `flycycle-land`, `ship-mach`, `ship-vacuum`), `#sel-tier` (`high`, `low`), `#btn-coalesce`, and `#btn-reduced` matching every DOM selector bound by `mountCraftWorkbench` / `main()`.
2. **`packages/render/workbench/world-markings.html`**:
   - Standalone WebGPU workbench for `WorldMarkingsPass` (`?flags=world-markings`) wiring `startWorkbenchHost` (`./_shared.ts`), `buildMarkingsGallery` (`../src/world-markings/workbench.ts`), and `createWorldMarkingsPass` (`../src/world-markings/pass.ts`).
   - Adds a lightweight stone cliff + quarry apron backdrop pass (`workbench-markings-stone`, `order: 205`, floating-origin `originDelta`, reversed-Z `depthCompare: 'greater'`) at `absS = 6.0` facing `[-1, 0, 0]` so all 16 gallery decals project onto real scene depth geometry above `h = -1.5 m`.
   - Exposes weathering preset (`0`, `0.15`, `0.55`, `0.88`), stamp spacing (`1.1`, `1.35`, `1.75` m), daylight time (`0.27`, `0.48`, `0.72`, `0.06`), exposed vs. sheltered-cave lighting toggle (`spore-ink` glow + darker slate albedo), quality toggle (`low`/`high`), camera reset, and live `lastVisibleCount` / `lastDrawCalls` telemetry.
3. **`packages/render/workbench/index.html` & `packages/render/src/workbench-index.test.ts`**:
   - Updated filter counts (`All (23)` -> `All (25)`, `M2 Craft & Models (2)` -> `M2 Craft & Models (4)`), section count (`2 workbenches` -> `4 workbenches`), and added M2 cards linking `./craft.html` (`craft`) and `./world-markings.html` (`world-markings`).
   - Updated `packages/render/src/workbench-index.test.ts` to assert `htmlFiles.length >= 25` plus `'craft.html'` and `'world-markings.html'`.

## Verification (OFF-GPU)

- `pnpm exec biome check packages/render/workbench/craft.html packages/render/workbench/world-markings.html packages/render/workbench/index.html packages/render/src/workbench-index.test.ts`: **PASS** (`4` files checked, `0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **PASS** (`126/126` files, `823/823` tests, including `src/workbench-index.test.ts` `2/2`).
- `pnpm --filter @arcward/web exec vitest run --project node dev/workbenches.test.ts`: **PASS** (`5/5` tests).
- Vite programmatic dry-build (`build({ root: 'packages/render/workbench', write: false, rolldownOptions: { input: ['craft.html', 'world-markings.html', 'index.html'] } })`): **PASS** (`0` errors).
- `pnpm --filter @arcward/web build`: **PASS** (`752 modules`, `965ms`).
- `pnpm turbo run typecheck lint --affected`: **PASS** (`4/4` tasks, `469` render + `349` web Biome files).
