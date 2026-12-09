# Log — Web `overlooks`, `quick-jump`, and `a11y-settings` Defensive & A11y Hardening

**Tool / model:** `[antigravity gemini-flash-next]`  
**Date:** 2026-12-09  
**Branch:** `antigravity/fix-web-overlooks-quickjump-a11y-guards` (from `origin/main@3d1bf260`)

## Findings & Fixes

1. **`apps/web/src/a11y-settings/boot.ts`:**
   - Filtered prototype-polluting keys (`__proto__`, `constructor`, `prototype`) in `mergePreferencesPatch` before applying `A11Y_SETTINGS_CHANGE_EVENT` patches.
   - Consolidated initial `localStorage.getItem` into one single-read path (`parsePreferencesRawWithOverride`) returning both normalized preferences and whether `reducedMotion` was explicitly set, then wired live `matchMedia('(prefers-reduced-motion: reduce)')` `'change'` updates when no explicit user override is active.
   - Guarded `applyDocumentAccessibilityTokens` and `clearDocumentAccessibilityTokens` cleanly, and isolated every teardown step in `stop()` (`unsubRing`, listener removals, deactivation dispatch, root token removal) so a throwing subscriber never strands listeners or DOM attributes.

2. **`apps/web/src/overlooks/boot.ts`:**
   - Hardened `shouldIgnoreOverlookHotkey` against IME composition (`ev.isComposing`), Shadow DOM editable targets (`ev.composedPath()[0]`), `contenteditable` attributes (`''` / `'true'` / `'plaintext-only'`), `role="textbox" | "searchbox" | "combobox"`, non-button `<input>` controls, and `[aria-modal="true"]` non-`<dialog>` modal overlays.
   - Validated finite positive `spec.radiusM`, `spec.widthM`, and `spec.circumferenceM` inside `hop()` before creating `ringContext` / collecting overlooks, and guarded `onKeyDown` + button `click` handlers after `detach()`.

3. **`apps/web/src/quick-jump/target.ts` & `apps/web/src/quick-jump/boot.ts`:**
   - Reduced `pos.ts0` modulo `tiles` before adding sub-tile `pos.s / TILE_BASE_M` in `intersectArchCylinder` so large tile indices (e.g. `1e16`) preserve sub-tile precision.
   - Exported `isFiniteRingPos` and `isValidRingDimensions`; guarded `resolveQuickJumpTarget` and `planQuickJumpLanding` against non-finite positions, zero/non-finite ray directions, degenerate `RingSpec` dimensions, and non-finite `coarse.heightM` / `waterLevelM` / `materialId` (`Terrain` badge fallback).
   - Extracted `resolveQuickJumpKeyAction` enforcing IME composition, Shadow DOM `composedPath()` editable/interactive targets, `[aria-modal="true"]`, `.aw-ui.aw-clean`, and `.aw-ui[hidden]`.
   - Hardened `attachQuickJump` to clamp reticle coordinates within the resized viewport, wrap `app.exitPointerLock()` in `try/catch`, reject poisoned non-finite `sim.on('view')` / `readLiveView()` poses, auto-deactivate if a modal or Clean View opens during hover/click aiming, ignore `NaN`/`Infinity` `landing` coordinates before firing the arrival veil or `teleport`, and run every teardown step in `stop()` safely.

## Verification

- `pnpm --filter @arcward/web lint` (`biome check .`, `371` files): **PASS** (`0` errors, `0` warnings)
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): **PASS**
- Targeted Vitest (`src/a11y-settings/boot.test.ts`, `src/overlooks/boot.test.ts`, `src/quick-jump/target.test.ts`, `src/quick-jump/boot.test.ts`): **4/4 files, 22/22 tests PASS** (`851ms`)
- Full `@arcward/web` Node Vitest (`pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`): **120/120 files, 553/553 tests PASS** (`10.82s`)
- `pnpm --filter @arcward/web build`: **PASS** (`1.53s`)
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
