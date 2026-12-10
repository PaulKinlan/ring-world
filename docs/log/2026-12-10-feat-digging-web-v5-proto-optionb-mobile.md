# 2026-12-10 — Web Digging v5: Prototype-Safe Strata Lookup, Strict Open-Ring Gate, Overflow-Safe Window Wrap, OPFS Cap & Standalone Mobile Yields

**Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-digging-web-v4-proto-optionb-mobile`
**Scope:** Strictly `apps/web/src/digging/{excavation-bridge.ts,store.ts,render-bridge.ts,boot.ts,excavation-bridge.test.ts,digging.browser.test.ts}` + this log. Zero edits to `packages/core`, `packages/sim/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **Prototype-safe strata lookup, strict open-ring Option B gate & overflow-safe window wrap (`apps/web/src/digging/excavation-bridge.ts`)**
   - Fixed `resolveWebDigStrataProfile`: gated `GENERATOR_STRATA_PROFILES` lookup with `Object.hasOwn` (closing `'toString'` / `'constructor'` / `'__proto__'` prototype-key crashes in `evaluateWebDigSalvageYield`).
   - Fixed `resolveWebDigOptionBBandPairs`: gated strictly on `spec?.ends === 'caps'` so open rings (`ends: 'rim'`) with `generator: 'oneill-banded-v1'` return `0` instead of falsely blocking digging.
   - Added overflow-safe `wrapDigAbsS(pos, circ)` (`TILE_BASE_M`) in `isWebDigPosOnOptionBWindow` so extreme tile indices (`ts0 = 1e305`) cannot bypass glass-hull protection via `Infinity`.
   - Guarded `evaluateWebDigSalvageYield` against non-finite `pos.h`.

2. **OPFS size cap, IDB own-property unwrap & render-bridge own-property validation (`apps/web/src/digging/store.ts`, `render-bridge.ts`)**
   - Exported `MAX_DIGGING_SAVE_BYTES = 1024 * 1024` (1 MiB) rejecting oversized OPFS payloads cleanly (`reason: 'parse-error'`) before `JSON.parse`.
   - Replaced `'save' in raw` with `!Array.isArray(raw) && Object.hasOwn(raw, 'save')` on IndexedDB reads and guarded `load()`/`save()` against malformed inputs.
   - Hardened `isFiniteOrigin` and `sanitizeChunkPayload` (`render-bridge.ts`) with `!Array.isArray` and `Object.hasOwn` across every field.

3. **5-selector Clean View, standalone bare-`/` caption/toast upward yields & mobile tap targets (`apps/web/src/digging/boot.ts`)**
   - Added 5th Clean View selector `.aw-clean .aw-digging-hud` and `overflow-wrap: anywhere` to `DIGGING_HUD_CSS`.
   - Added equal-specificity `:where(body:has(...)) > .aw-digging-hud` standalone upward clearance (`bottom: 116 -> 148 -> 168 -> 196px`) for `.aw-p-audio-captions` and `.aw-toast.aw-show` without affecting docked `.aw-area .aw-digging-hud`.
   - Removed the overriding `bottom: 64px` inside `@media (max-width: 600px)` so mobile standalone yields stay active, and raised `.aw-digging-btn` mobile `min-height` to `32px` (zero `!important`, `@media (forced-colors: active)` last).

4. **Unit & Real Chromium Verification (`excavation-bridge.test.ts`, `digging.browser.test.ts`)**
   - Added Node tests covering prototype keys (`'toString'`, `'constructor'`, `'__proto__'`, `'valueOf'`), open-ring Option B gate, extreme `ts0 = 1e305` window guard, `MAX_DIGGING_SAVE_BYTES` OPFS cap, and CSS cascade invariants.
   - Added real Chromium `390×844` mobile test verifying standalone `bottom: 196px` yield above 2-row `.aw-p-audio-captions` + `.aw-toast.aw-show`, `>= 32px` button tap height, and `0 px` horizontal overflow.

## Verification

- `biome check apps/web/src/digging/`: **8 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/digging/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 17/17 PASS (`1.16 s`; `evaluateWebDigSalvageYield = 0.280 µs/call`, `syncChunks = 0.0136 ms`, `digAtView + fillPaddedChunk = 0.177 ms`)**
- `@arcward/web` Chromium Vitest (`src/digging/digging.browser.test.ts`): **1/1 file, 1/1 PASS (`50 ms`)** (`1440×900` + `390×844` mobile standalone `196px` yield, `>= 32px` tap height, `0 px` overflow)
- `vite build` (`apps/web`): **PASS (`2,169` modules, `1.82 s`)**
