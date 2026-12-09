# Fix #3037 & #3038 — Dune Saltation PRNG/Viewport, Shared Directory, Soaring HUD & `pnpm logs activity` Post-Merge Regressions

**Tool / Model:** `player-controller` (`antigravity`, `gemini-flash-next`)
**Branch:** `antigravity/fix-3037-and-3038-saltation-directory-soaring-logs`
**Issues:** `Closes #3037, Closes #3038` (covers #2962, #2988, #2990, #2995 post-merge findings)

## Changes

1. **`packages/render/src/dune-saltation/*` (#2962):**
   - Added salted `mixHashU32(h, salt)` in `placement.ts`, replacing all bit-shifted `hashUnit(h0/h1 >>> 4/8/12/16)` calls and updating `computeCoriolisWindDir` seed mixing (`mixHashU32(ringSeedLow32(...), 0x57494e44)`) so low bits cannot collapse and all 8 streamer attributes vary independently across `[0, 1)`.
   - Passed 5-arg `applySharedColorViewport` (`internalWidth/Height`, `ctx.width/height`) in `pass.ts` on both coalesced and standalone fallback passes.
   - Added regression tests in `pass.test.ts` for PRNG attribute spread and standalone fallback viewport clamping under dynres.
2. **`apps/web/src/shared-directory/boot.ts` & tests (#2988):**
   - Updated `@media (forced-colors: active)` rules to match/exceed selector specificity `(0,2,0)` / `(0,3,0)` across `:hover`, `:focus-visible`, `[aria-pressed="true"]`, `[data-habitat=...]`, `.aw-sd-btn:disabled` (`GrayText`), interactive buttons (`ButtonFace`/`ButtonText`), controls/inputs (`Field`/`FieldText` & `GrayText` placeholder), and `Highlight` focus outlines.
   - Added `getBoundingClientRect()` padding/border guard on backdrop clicks, synced native `<dialog>` `'close'` events with `controller.open` & pill `aria-expanded`, and reset `open = false` in `stop()`.
   - Added browser regression tests in `shared-directory.browser.test.ts`.
3. **`apps/web/src/soaring-hud/boot.ts` & tests (#2990):**
   - Updated `@media (forced-colors: active)` with `(0,2,0)`/`(0,3,0)` overrides for `:hover`/`:focus-visible` buttons (`ButtonFace`/`ButtonText`), active `[aria-pressed="true"]` (`Highlight`/`HighlightText`), `[data-flight-regime=...]`, `[data-strip-kind="window"]`, `[data-near-ceiling="true"]`, `.aw-sh-vario-val[data-regime]`, `.aw-sh-bar-track`/`zero`/`fill[data-regime]`, and `Highlight` focus outlines.
   - Added Chromium CSSMediaRule regression test in `soaring-hud.browser.test.ts`.
4. **`tools/logs/src/{activity.ts,args.ts,activity.test.ts}` (#2995):**
   - Updated `buildVisitUrl` to emit canonical `/w/${encodeURIComponent(k)}?flags=shared-edits`.
   - Tightened `VALID_RING_KEY_RE` in both `activity.ts` and `args.ts` to `/^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,63}$/i` (blocking `..` traversal segments and `:`).
   - Updated `safeAll` with `isMissingTableError(err)` so only missing-table errors fall back to `[]` while real SQLite errors rethrow.
   - Updated existing `visitUrl` fixtures and added unit tests in `activity.test.ts`.

## Checks

- `biome check` (`dune-saltation`, `shared-directory`, `soaring-hud`, `tools/logs/src`, log): `Checked 34 files`, `0` issues
- `@arcward/render` `tsc --noEmit`: `0` errors
- `@arcward/web` `tsc --noEmit`: `0` errors
- `@arcward/tool-logs` `tsc --noEmit`: `0` errors
- `@arcward/render` `vitest run --project node src/dune-saltation/pass.test.ts`: `1/1` file, `8/8` passed (`warm CPU packDuneSaltationInto: normalised=0.0196 ms/frame`)
- `@arcward/render` `vitest run --project chromium-isolated --no-file-parallelism src/dune-saltation/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `2/2` files, `4/4` passed (`1080p high warm encode: normalised=0.075 ms, f16=true, streamers=96, cacheHit=true, probes=0, software=false`)
- `@arcward/web` `vitest run --project chromium-isolated src/shared-directory/shared-directory.browser.test.ts`: `1/1` file, `2/2` passed
- `@arcward/web` `vitest run --project chromium-isolated src/soaring-hud/soaring-hud.browser.test.ts`: `1/1` file, `3/3` passed (`1.16s`)
- `@arcward/tool-logs` `vitest run`: `9/9` files, `75/75` tests passed
- `node tools/check/src/cli.ts`: `16/16` checks passed
- `@arcward/web` `vite build`: `1,775` modules built cleanly
