# 2026-12-14 — `content-survival-items` (`#5960`, Wave 47 M5)

## Summary

Defined survival inventory items and crafting recipes as data under `packages/content/src/survival-items/`, backed by JSON Schemas checked via `schema-check.ts` and deterministic ASCII-`id` loading via `loadSurvivalItems()`.

Covers the six-step progression ladder in Design 75 section 8 and Design 27:

- **Step 1 (Arrival):** `flask`, `trail-ration`, generic food parts (`foraged-fruit`, `foraged-leaf`, `foraged-root`), dug/harvested materials (`soil`, `sand`, `clay`, `fibre`).
- **Step 2 (First camp):** `rock`, `wood`, `foraged-resin`, `fire-kit`, `lean-to`, `torch`.
- **Step 3 (Reading the land):** `filter-canteen` (`worn: true`), `foraged-animal-product`, `survey-lens` (`worn: true`).
- **Step 4 (Builders' salvage):** `salvage`, `warm-cloak` (`worn: true`), `builder-part`.
- **Step 5 (The network):** `station-repair-kit`.
- **Step 6 (The edges):** `suit-helmet` (`worn: true`, `airSealed: true`), `suit-seal` (`worn: true`, `airSealed: true`).
- **Recipes (12 total across all 3 stations):** `hands` (`flask`, `fire-kit`, `torch`, `lean-to`), `camp` (`trail-ration`, `filter-canteen`, `warm-cloak`, `survey-lens`), `workstation` (`builder-part`, `station-repair-kit`, `suit-helmet`, `suit-seal`).

Foraged food items (`foraged-fruit`, `foraged-leaf`, `foraged-root`, `foraged-resin`, `foraged-animal-product`) are generic kinds pointing at `edibilityPart` (`'fruit' | 'leaf' | 'root' | 'resin' | 'animal-product'`), leaving named species/edibility values to worldgen (`#5959` / Design 12).

Note on `?flags=survival`: `packages/content` owns pure data, schemas, and loaders only; `packages/sim/src/inventory/catalog.ts` and `?flags=survival` runtime wiring are explicitly out of scope here (`sim-survival-ladder`, `#5966`) and remain untouched.

## Files Changed

- `packages/content/src/schemas/survival-item.schema.json`
- `packages/content/src/schemas/survival-recipe.schema.json`
- `packages/content/src/survival-items/types.ts`
- `packages/content/src/survival-items/load.ts`
- `packages/content/src/survival-items/index.ts`
- `packages/content/src/survival-items/workerd.ts` (Cloudflare Workers static-import parity without `import.meta.glob`)
- `packages/content/src/survival-items/survival-items.test.ts` (schema-keyword check, bad fixture per schema & cross-file rule, shipped ladder/station/edibility-part checks, `workerd` parity)
- `packages/content/src/survival-items/items/*.json` (24 item definitions)
- `packages/content/src/survival-items/recipes/*.json` (12 recipe definitions)
- `packages/content/src/index.ts` & `packages/content/src/workerd.ts` (additive exports + `validateSurvivalItems()` included in `validate()`)

## Verification

- `pnpm --filter @arcward/content typecheck`: passed (`tsc --noEmit`).
- `pnpm --filter @arcward/content lint`: `Checked 114 files in 32ms. No fixes applied.`
- `pnpm --filter @arcward/content test`: `7 passed (7)` files, `68 passed (68)` tests (`survival-items.test.ts` `8/8`, `workerd.test.ts` `2/2`, `content.test.ts` `30/30`, etc.).
- Off-GPU strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): recorded on PR `#...` after commit.
