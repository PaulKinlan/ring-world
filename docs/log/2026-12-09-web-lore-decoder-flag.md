# 2026-12-09 — `web-lore-decoder-flag` (`#1353`, Wave M4-D, `?flags=lore-decoder`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-web-lore-decoder`
- **Issue:** `#1353` (consumes `worldgen-lore` `#1282` and `ui-script-decoder` `#1297` both live on `main`; emits `LORE_INSCRIPTIONS_EVENT` for upcoming `render-inscriptions` `#1347`)

## What was built

- Authored task specification [docs/tasks/web-lore-decoder-flag.md](../tasks/web-lore-decoder-flag.md).
- Implemented lazy `?flags=lore-decoder` web runtime under `apps/web/src/flags/lore-decoder.ts` and `apps/web/src/lore-decoder/**`:
  - `flags/lore-decoder.ts`: auto-discovered `FeatureFlag` (`LORE_DECODER_FLAG = 'lore-decoder'`, `task: 'web-lore-decoder-flag'`) with zero default-bundle bloat (dynamic `import('../lore-decoder/boot.ts')` inside `apply(app)`).
  - `lore-decoder/types.ts`: directly re-exports `@arcward/ui`'s `SCRIPT_DECODER_EVENT`, `SCRIPT_DECODER_READY_EVENT`, `SCRIPT_DECODER_ACTION_EVENT`, `ScriptDecoderPanelDetail`, and `ScriptDecoderActionDetail` plus `LORE_INSCRIPTIONS_EVENT` for nearby inscription decals (zero local duplicate mirrors).
  - `lore-decoder/store.ts`: fail-safe per-ring persistent vocabulary & sighting store (`createBrowserLoreStore` over `localStorage`, `createMemoryLoreStore` for deterministic unit tests) with full schema sanitization.
  - `lore-decoder/boot.ts`: `attachLoreDecoder` hydrating `generateRingHistory(spec)` and nearby `generateSiteInscription` samples around the player & `featuresNear` landmarks, supporting progressive decoding on `'study-inscription'` actions or `sim` `survey`/`discovery` events, `SCRIPT_DECODER_READY_EVENT` replay, `app.onRingChange` ring-isolation & re-hydration, and `Shift+L` hotkey toggle (`shouldIgnoreLoreHotkey` avoiding `KeyL` thermals collision and guarding inputs, `dialog[open]`, modifiers, repeat, and `.aw-clean`).
  - TDD test suites `apps/web/src/flags/lore-decoder.test.ts` and `apps/web/src/lore-decoder/boot.test.ts`.

## Measurements

Captured on `antigravity/feat-web-lore-decoder` (post-`#1314` `@arcward/ui` wiring) via `@arcward/perfkit` `measureBudget`:

- `refreshNow(true)` (full landmark/inscription rescan + UI payload publish): **`0.3716 ms/call`** normalised (`raw = 0.4560 ms/call`, `factor = 1.52`, budget `< 0.5 ms`, CI 10x limit `< 5.0 ms`).

## Checks verified

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web typecheck` & `lint`: PASS (`0` errors, `252/252` files `0` warnings)
- `pnpm --filter @arcward/web exec vitest run src/flags/lore-decoder.test.ts src/lore-decoder/boot.test.ts`: **`2/2` files, `6/6` tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project node`: **`71/71` files, `338/338` tests PASS** (`12.19 s`)
- `pnpm -s turbo run typecheck lint --affected`: PASS
- `pnpm --filter @arcward/web build`: PASS (`590 ms`; separate `boot-iaLWdMuu.js` `5.85 kB` chunk)
