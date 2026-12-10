# Session log — `apps/web/src/{share,postcard}/**` v2 hardening (PR #112)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-web-share-v2-proto-flag-bounds-serialization`
- **Scope:** Strictly `apps/web/src/share/{api.ts,actions.ts,actions.test.ts}` and `apps/web/src/postcard/{png-meta.ts,worker-capture.ts,compose.ts,boot.ts,compose.test.ts,worker-capture.test.ts}` + this session log. Zero edits to `packages/core`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## Summary of changes

### `apps/web/src/share/**`
1. **`api.ts`:** Replaced single-shot `if (activating) await activating` with a `while (activating)` loop so rapid multi-click / concurrent activation calls serialize deterministically; guarded non-function `registerCleanup`.
2. **`actions.ts`:** Exported `MAX_SHARE_FLAGS = 128`, `MAX_SHARE_FLAG_CHARS = 64`, `MAX_SHARE_LABEL_CHARS = 96`; enforced `!Array.isArray` + `Object.hasOwn` on `isFiniteLiveView` & `buildLiveLocationLink`; bounded share flags by regex, length, and count; blocked protocol-relative `//` URLs; stripped C0/C1/DEL control characters from Web Share `title`, `text`, and download `filename`; guarded nullish/array `deps` & `state`; isolated `frame.release()`, `capture.dispose()`, `state.onActivated()`, and `URL.revokeObjectURL()` in `try/catch`; added `.unref?.()` on the blob-URL revoke timer.
3. **`actions.test.ts`:** Added v2 regression tests for prototype-polluted view/state inputs, flag bounds, protocol-relative URL rejection, control-char stripping, cleanup isolation, and multi-click serialization.

### `apps/web/src/postcard/**`
1. **`png-meta.ts`:** Exported `MAX_PNG_TEXT_VALUE_CHARS = 2048`; added chunk iteration cap (`4096`) and `tEXt` chunk byte cap (`65_536`); enforced `!Array.isArray` + `Object.hasOwn` on `meta` fields (rejecting array `meta` with `RangeError`).
2. **`worker-capture.ts`:** Enforced `!Array.isArray` + `Object.hasOwn` on `capturedFrame` worker replies, capped `maxDim` at `MAX_POSTCARD_DIM_PX` (`4096`), and added `.unref?.()` on the capture timeout timer.
3. **`compose.ts`:** Exported `MAX_POSTCARD_OPTION_B_PAIRS = 12` and overflow-safe `wrapPostcardAbsS(pos, circM)` (using `TILE_BASE_M` modular arithmetic, safe at `ts0 = 1e305`, normalizing `-0 -> 0`); capped `resolvePostcardOptionBBandPairs` at `12`; wired `wrapPostcardAbsS` into `resolvePostcardOptionBStripLabel`; restricted `formatPostcardUrl` origins strictly to `http:`/`https:` (falling back to relative `/r/...` path for `javascript:`/`file:`); stripped C0/C1/DEL control characters in `formatPostcardCaption`.
4. **`boot.ts`:** Wired `wrapPostcardAbsS` into `dayFractionAt`, enforced `!Array.isArray` + `Object.hasOwn` on `sim.on('view')` & `isFinitePos`, and isolated `readLiveView()` & `exitPointerLock()` in `try/catch`.
5. **`compose.test.ts` & `worker-capture.test.ts`:** Added v2 regression tests covering Option B pair cap, `ts0 = 1e305` wrap safety, strict `http(s)` origin enforcement, control-char stripping, array `meta` rejection, `MAX_PNG_TEXT_VALUE_CHARS`, prototype-safe worker replies, and `maxDim` clamping.

## Verification
- `./node_modules/.bin/biome check apps/web/src/share apps/web/src/postcard`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/share/ src/postcard/ src/skeleton/bundle-diet.test.ts`: **5/5 files, 25/25 PASS (`878 ms`)**
- Real Chromium `./node_modules/.bin/vitest run --root apps/web --project browser src/postcard/postcard.browser.test.ts`: **1/1 file, 11/11 PASS (`94 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.17 s`)**
