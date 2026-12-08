# 2026-12-08 — Fix #663: Web postcard stale spec/post-dispose leaks, atlas-store `onclose` recovery, and non-finite guards

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #663 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-663-web-atlas-postcard-guards`

## Summary of fixes

Proactive audit of `apps/web/src/{atlas-store/**,url-sync.ts,overlooks/**,postcard/**,world.ts}` (100% disjoint from open web PRs `#624`, `#634`, `#638`):

1. **`apps/web/src/postcard/boot.ts` (`attachPostcardCapture`):**
   - Read `app.spec` dynamically inside `readCaptionInput()` rather than capturing a stale `const spec = app.spec` once at mount time, so ring switches update postcard ring class, sector geometry, and day-fraction clock accurately.
2. **`apps/web/src/postcard/overlay.ts` (`mountPostcardOverlay`):**
   - Re-checked `if (disposed) return null;` after `await copyText` / `navigator.clipboard.writeText` and guarded `if (disposed) return;` inside `showToast()` so disposing while clipboard copy is pending cannot leak a `URL.createObjectURL(blob)` handle or a live `4500 ms` toast timer.
3. **`apps/web/src/postcard/compose.ts` (`computePostcardSize`, `composePostcardBlob`):**
   - Required `Number.isFinite(sourceWidth) && Number.isFinite(sourceHeight)` in `computePostcardSize` (so `Infinity` throws `RangeError` rather than producing `NaN`), guarded `maxDimPx` (`>= 1` finite), and wrapped `composePostcardBlob` in `try / finally { canvas.width = 0; canvas.height = 0; }` so the 2D backing store is released even if `drawImage` or `toBlob` throws.
4. **`apps/web/src/atlas-store/{store,validate}.ts`:**
   - Attached `db.onclose` in `ensureOpen()` so forcibly closed IndexedDB connections clear `openDb` and reopen transparently on the next `load`/`rings`/`flush`; guarded non-finite `debounceMs`, `sliceBudgetMs`, and `chunkSize`.
5. **`apps/web/src/url-sync.ts` (`throttle`):**
   - Sanitized `minIntervalMs` (`Number.isFinite(minIntervalMs) ? Math.max(0, minIntervalMs) : 0`) so `NaN` / negative intervals trigger immediate leading-edge writes instead of scheduling `setTimeout(fire, NaN)`.
6. **`apps/web/src/world.ts` & `apps/web/src/overlooks/boot.ts`:**
   - Guarded non-finite `pos.{ts0,s,u}`, `a.{x,y,look,alt}`, and `view.look` in `sectorOf`, `placeFromAddress`, and `addressFromView`, and guarded non-finite `currentIndex` in `pickNextOverlookIndex`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check` on all 17 modified/tested files: 0 issues
- `tsc --noEmit -p apps/web/tsconfig.json`: PASS
- `@arcward/web` Node unit tests (`src/`): **26/26** files, **168/168** tests PASS (`url-sync`, `world`, `postcard/compose`, `overlooks/boot` 4/4 files / 19/19 tests)
- `@arcward/web` Chromium tests (`postcard/postcard.browser.test.ts`, `atlas-store/store.browser.test.ts`): **2/2** files, **12/12** tests PASS (`1.71 s`).

## Left unfinished

None.
