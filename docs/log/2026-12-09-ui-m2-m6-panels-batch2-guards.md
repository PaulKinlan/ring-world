# Batch 2 Interactive HUD Panels Runtime & Accessibility Guards

Date: 2026-12-09
Agent: `[antigravity hydrogen-l-tf-high]`
Branch: `antigravity/fix-ui-m2-m6-panels-batch2-guards`

## Scope

Hardened the six Batch 2 interactive HUD panels under `packages/ui/src/panels/` strictly inside owned files:

- `packages/ui/src/panels/building/{types,panel,building.test}.ts`
- `packages/ui/src/panels/field-journal/{types,panel,field-journal.test}.ts`
- `packages/ui/src/panels/gear/{types,panel,gear.test}.ts`
- `packages/ui/src/panels/inventory/{types,panel,inventory.test}.ts`
- `packages/ui/src/panels/script-decoder/{types,svg,panel,script-decoder.test}.ts`
- `packages/ui/src/panels/world-markings/{types,panel,markings.test}.ts`

## What Changed

1. **Array, `-0`, `NaN`/`Infinity`, and prototype-key sanitization:**
   - Rejected array payloads and sub-objects (`Array.isArray(...)`) in `normalizeBuildingHudDetail`, `normalizeGearHudDetail`, `normalizeBeacons`, `normalizeInventoryHudDetail`, `sanitizeSlot`, `sanitizeRecipeInput`, `sanitizeRecipe`, `sanitizeStroke`, `sanitizeBuilderGlyph`, `normalizeScriptDecoderDetail`, plus new `normalizeFieldJournalDetail` and `normalizeWorldMarkingsDetail` normalizers.
   - Normalized `-0` to `0` across numeric clampers/normalizers (`normalizeBuildingYawDeg`, `finiteNonNeg`, `clampFinite`, `clamp`, `clampUiMarkingRadiusM`, `normalizeUiMarkingRollDeg`).
   - Added `NaN`/non-finite/prototype-key guards to formatters and bitmask helpers (`formatJournalDistance`, `isLightRelayRepaired`, `nextUnrepairedRelayIndex`, `formatGearPillLabel`, `formatWeightKg`, `formatLoadBadge`, `formatScriptHistoryAge`, `formatScriptBearing`), and guarded `renderGlyphSvg` against non-array strokes, non-finite coordinates, and non-finite/non-positive `sizePx`.
   - Routed direct `applySnapshot` calls in `building`, `inventory`, and `script-decoder` through their normalizers, and switched `field-journal` and `world-markings` event handlers to `normalizeFieldJournalDetail` / `normalizeWorldMarkingsDetail` with `Object.hasOwn` lookups for closed label maps.
2. **Focus, modal, and forced-colors parity:**
   - Added `:focus-visible` outlines and `@media (forced-colors: active)` focus/progress-fill contrast rules across `building`, `field-journal`, `inventory`, `script-decoder`, and `world-markings`.
   - Replaced bare `instanceof HTMLElement` checks in `field-journal`, `script-decoder`, and `world-markings` with focusable-object guards and wrapped `showModal()` / `close()` calls in `try/catch` fallbacks across `field-journal`, `gear`, `inventory`, `script-decoder`, and `world-markings`.
   - Added `ev.isComposing` guard on `world-markings` dialog `keydown`.
3. **DOM lifecycle & idempotent teardown:**
   - Guarded `emitAction` / `dispatchAction` and all interactive button/input listeners with `if (destroyed) return;`, guarded `doc.head ?? doc.documentElement` in style injection, and reset panel DOM refs, filter/map caches, and built flags in idempotent `destroy()`.
4. **Tests:**
   - Added pure-Node Vitest regression tests across all 6 `*.test.ts` files (`0` raw `performance.now()`).

## Verification

- `pnpm biome check --write` on touched panels + `pnpm --filter @arcward/ui lint` (`191` files checked, `0` warnings) + `pnpm --filter @arcward/ui typecheck`: PASS
- `pnpm --filter @arcward/ui exec vitest run --project node`: `48/48` files, `170/170` tests PASS (`729ms`)
- `pnpm --filter @arcward/web exec vitest run --project node`: `122/122` files, `582/582` tests PASS (`6.85s`)
- `pnpm --filter @arcward/web build`: PASS (`633ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
