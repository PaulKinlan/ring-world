# 2026-12-09 — Priority #0 Flag Hub Auto-Discovery Fix (`antigravity/fix-web-flag-hub-autodiscovery`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-web-flag-hub-autodiscovery`
- **Issue refs:** `Refs #1644, #1413`

## Problem

After `#2276` (`6ad7d281`) and `#2285` (`2599338f`, adding `photo-mode`) merged onto `origin/main`, `apps/web/src/flag-hub/catalog.test.ts:179` failed (`missing WEB_FLAG_HUB_ENTRIES for photo-mode`) because `WEB_FLAG_HUB_ENTRIES` only included `FLAG_HUB_CATALOG` + `flag-hub` rather than synthesizing fallback entries for auto-discovered `apps/web/src/flags/*.ts` modules.

## Fix

1. [`apps/web/src/flag-hub/presets.ts`](../../apps/web/src/flag-hub/presets.ts)
   - Added pure `FlagHubCatalogInput` + exported `buildWebEntries(discoveredFlags = [])` (zero static import of `../skeleton/flags.ts`, avoiding a Vite/Rolldown cycle with the entry chunk and keeping `wire` at `715.62 kB`).
   - Synthesizes clean fallback `FlagHubEntry` objects (`milestone: 'other'`, title-cased label from `flag.name`, description from `flag.turnsOn || flag.task || flag.name`) for any auto-discovered flag not already in curated `FLAG_HUB_CATALOG`, while keeping all curated entries, overrides, `flycycle-flight`, and `tonight-showcase` intact.
2. [`apps/web/src/flag-hub/boot.ts`](../../apps/web/src/flag-hub/boot.ts)
   - Updated `buildDetail()` to pass `catalog` (populated via existing async `import('../skeleton/flags.ts')`) into `buildWebEntries(catalog)` so live Flag Hub runtime automatically surfaces all auto-discovered flags.
3. [`apps/web/src/flag-hub/catalog.test.ts`](../../apps/web/src/flag-hub/catalog.test.ts)
   - Verified `buildWebEntries(allFlags())` covers every registered flag (including `photo-mode` on `origin/main`) and added unit coverage verifying synthetic auto-discovered flags receive clean fallback entries without clobbering curated entries or editing `presets.ts`.

## Verification

- `npx biome check --write apps/web/src/flag-hub/presets.ts apps/web/src/flag-hub/boot.ts apps/web/src/flag-hub/catalog.test.ts` -> passed (`Checked 3 files in 11ms`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/flag-hub/` -> passed (`3/3` files, `15/15` tests).
- `pnpm --filter @arcward/web exec vitest run --project node` -> passed (`Test Files 131 passed (131)`, `Tests 666 passed (666)`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 1.81s`, `wire-klNOfpCa.js 715.62 kB`).
