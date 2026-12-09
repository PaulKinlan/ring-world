# 2026-12-09 Defensive & a11y hardening of 6 M2-M6 HUD panels (Batch 1)

Agent: `[antigravity gemini-flash-next]` (`ui-craft` worker)
Branch: `antigravity/fix-ui-m2-m6-panels-batch1-guards`

## What changed

- `packages/ui/src/panels/caves-hud/{types,panel,caves-hud.test}.ts`:
  - Rejected array payloads and normalized `-0` across `normalizeCavesHudDetail`, guarded direct `deriveCaveHazard`, `formatCaveDepthReadout`, `formatShaftDistance`, and `formatChamberSummary` against `NaN`/`Infinity`/`-0` and invalid/prototype `shaftKind` values.
  - Added `@media (forced-colors: active)` `[aria-pressed="true"]` contrast styles, guarded destroyed button clicks/events, and reset DOM/listeners cleanly on `destroy()`.
- `packages/ui/src/panels/weather-hud/{types,panel,weather-hud.test}.ts`:
  - Rejected array payloads and normalized `-0` across `normalizeWeatherHudDetail`, guarded direct `deriveStormSeverity`, `pressureFraction`, `formatPressureReadout`, `formatWindReadout`, and `formatStormProximity` against `NaN`/`Infinity`/`-0`, and avoided `-0°C` / `-0 hPa` rendering in `panel.ts`.
  - Added `@media (forced-colors: active)` `[aria-pressed="true"]` contrast styles, guarded destroyed handlers/events, and reset DOM/listeners cleanly on `destroy()`.
- `packages/ui/src/panels/craft/{format,panel,format.test}.ts`:
  - Guarded null/non-object inputs and extreme magnitudes (`>= 1000` clamped cleanly) in `formatCraftSpeed`, `formatCraftAltitude`, `formatCraftGravity`, and `formatCraftAtmosphere` so exponent/error strings never leak to HUD readouts.
  - Hardened `render()` against partial or malformed `state.craft` objects and made `destroy()` idempotent while clearing listeners/tier button refs.
- `packages/ui/src/panels/fauna-guide/{types,panel,fauna-guide.test}.ts`:
  - Rejected array payloads/entries, normalized `-0` IDs/strangeness, and guarded `NaN`/`Infinity` counts in `formatFaunaGuidePillLabel` and `summarizeScatterStatus`.
  - Routed `injectStyleOnce`/`removeStyle` and `pointerLockElement` checks through `doc` instead of bare global `document`, added explicit `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `forced-colors` focus rules, guarded `dialog.close()`, `emitAction`, `setOpen`, and cleared element refs on idempotent `destroy()`.
- `packages/ui/src/panels/survival/{types,panel,survival.test}.ts`:
  - Rejected array payloads/hazards, prototype keys in `formatSurvivalAlertLabel`, and `-0` in `ambientTempC`/`respawnCount`.
  - Routed direct `applySnapshot()` calls through `normalizeSurvivalHudDetail` so non-finite/`-0`/malformed callers can never render `"NaN%"` or `"-0°C"`, added `:focus-visible` and `forced-colors` bar/focus rules, and isolated `injectStyle` / `emitAction` / `destroy()`.
- `packages/ui/src/panels/atlas/{helpers,virtual,panel,atlas/virtual.test}.ts`:
  - Guarded null/empty `formatFeatureKind`, null `safeFeatureRefKey`, non-array `flags` in `isExploreEnabled`, `sortNewestFirst`, and `filterByKind`, invalid `watchGamepadButton` args, and Shadow DOM `composedPath()` / ARIA `textbox|searchbox|combobox` editable targets in `isEditableTarget`.
  - Guarded malformed `state.atlas.{entries,waypoints}`, missing `state.address`/`state.ring`, throwing `featureName()`, IME composition (`e.isComposing`), `[aria-modal="true"]` modals, missing global `Node`, added `forced-colors` toggle/focus rules, and made `destroy()` idempotent.

## Verification
- `pnpm --filter @arcward/ui lint && pnpm --filter @arcward/ui typecheck`: PASS (`191` files, `0` warnings)
- `pnpm --filter @arcward/ui exec vitest run --project node`: PASS (`48/48` files, `169/169` tests, `888ms`)
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`122/122` files, `581/581` tests, `6.53s`)
- `pnpm --filter @arcward/web build`: PASS (`651ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
