# 2026-12-10 — Web Photo Mode, Field Guide & Photo Studio Hardening (`PR #123`)

- **Tool / Model:** Antigravity (`antigravity gemini-4-neon`, swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-photo-field-studio-hardening`
- **Scope (`13` files, `12 M` + `1 A`):**
  - `apps/web/src/photo-mode/{flavor,state,postcard,ui,boot,photo-mode.test}.ts`
  - `apps/web/src/field-guide/{entries,boot,field-guide.test}.ts`
  - `apps/web/src/photo-studio/{model,boot,photo-studio.test}.ts`
  - `docs/log/2026-12-10-feat-web-photo-field-studio-hardening.md`

## Changes
1. **`apps/web/src/photo-mode/` (`flavor.ts`, `state.ts`, `postcard.ts`, `ui.ts`, `boot.ts`, `photo-mode.test.ts`):**
   - Upgraded `wrapPhotoModeAbsS` to exact modular `mulModFinite` (stays finite at `ts0 = 1e305` with huge `circumferenceM = 1e307`, `-0 -> 0`, `!Array.isArray(pos)`) and added `!Array.isArray(spec)` guards in `resolvePhotoModeGeneratorId` & `resolvePhotoModeOptionBBandPairs`.
   - Upgraded `isEditableEventOrShadowTarget` in `state.ts` to walk the full `composedPath()` (catching nested Shadow DOM / contenteditable ancestors beyond `path[0]`) and added `.aw-clean` to `isUserCleanViewActive`.
   - Rejected C0/DEL/C1 control characters in `resolveSafeOrigin`, applied DOM-safe `.unref?.()` to `triggerBlobDownload`'s revoke timer, and guarded nullish/array `deps` in `exportPhotoPostcard`.
   - Upgraded `PHOTO_MODE_HUD_CSS` `100vw -> 100dvw` (4 occurrences).
   - Guarded `!Array.isArray(opts)` in `safeOpts`, `m.pos` in `on('view')`, and missing `next.spawn`/non-finite `next.timeS` in `onRingChange`.
2. **`apps/web/src/field-guide/` (`entries.ts`, `boot.ts`, `field-guide.test.ts`):**
   - Upgraded `wrapFieldGuideAbsS` to exact modular `mulModFinite` + nullish/array `pos` guard and added `!Array.isArray(spec)` guards in `resolveHabitatGeometryClass` & `resolveFieldGuideStrip`.
   - Fixed `attachFieldGuide(app, null)` throw by normalizing `safeOpts` (`!Array.isArray(opts)`, `0` raw `opts.` leaks), clamped `sampleMs` to `[0, 3_600_000]`, upgraded `FIELD_GUIDE_CSS` `100vw -> 100dvw`, and added hidden-tab skip (`isDocHidden`) + DOM-safe `.unref?.()` to the `setInterval` sampler.
3. **`apps/web/src/photo-studio/` (`model.ts`, `boot.ts`, `photo-studio.test.ts`):**
   - Rejected C0/DEL/C1 control characters in `resolvePhotoStudioOrigin`, upgraded `wrapPhotoStudioAbsS` to exact modular `mulModFinite` + `!Array.isArray(pos)`, and added `!Array.isArray(spec)` guards across `resolvePhotoStudioBandPairs`, `resolvePhotoStudioHabitatClass`, and `resolvePhotoStudioStripLabel`.
   - Upgraded `shouldIgnorePhotoStudioHotkey` to walk the full `composedPath()` inside `try/catch` and include `.aw-clean`.
   - Upgraded `PHOTO_STUDIO_CSS` `100vw -> 100dvw`, guarded `!Array.isArray(opts)` in `safeOpts`, and applied DOM-safe `.unref?.()` on both `setTimeout` timers (`URL.revokeObjectURL` and `copyResetTimer`).

## Verification
- `./node_modules/.bin/biome check apps/web/src/photo-mode apps/web/src/field-guide apps/web/src/photo-studio`: `17 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project node src/photo-mode/ src/field-guide/ src/photo-studio/ src/skeleton/bundle-diet.test.ts`: `4/4 files, 34/34 PASS (1.18 s)`
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/photo-mode/photo-mode.browser.test.ts src/field-guide/field-guide.browser.test.ts src/photo-studio/photo-studio.browser.test.ts`: `3/3 files, 3/3 PASS (2.07 s)`
- `./node_modules/.bin/vite build apps/web`: `PASS (2,186 modules)`
