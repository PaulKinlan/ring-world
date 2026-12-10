# 2026-12-10 — M6 System Space v4: Strict Option A/Open-Ring Gate, Prototype/Payload Hardening & Mobile/Clean View Polish

**Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-system-space-v4-optionb-mobile`
**Scope:** Strictly `apps/web/src/system-space/{jump-sequence.ts,store.ts,boot.ts,boot.test.ts,system-space.browser.test.ts}` + this log. Zero edits to `packages/core`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **Strict Option A & open-ring Option B gate (`apps/web/src/system-space/jump-sequence.ts`)**
   - Fixed `normalizeSystemSpaceOptionBBandPairs`: open rings (`spec.ends !== 'caps'`) and explicit Option A cylinders (`typeof bands === 'number' && Number.isFinite(bands) && bands < 2`, e.g., `bands: 1`) now return `0` even when `generator === 'oneill-banded-v1'` (previously bypassed `ends !== 'caps'` and mapped `bands: 1` to `3` pairs, falsely activating `3L+3W` mirrors and blocking orbital handoff).
   - Omitted or non-finite (`NaN`) `bands` on closed `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` still default cleanly to `3` pairs (`3L+3W`), while even (`6`) and odd (`3`) stay parity-matched (`<= 12`).
   - Hardened `sanitizeSystemSpaceCraftEnvelope` to reject arrays (`Array.isArray(detail)`) and read every field through `Object.hasOwn` so prototype-chain properties cannot spoof craft flight telemetry.

2. **Universe catalog storage cap & own-property sanitization (`apps/web/src/system-space/store.ts`)**
   - Added `MAX_UNIVERSE_STORAGE_BYTES = 32_768` pre-parse cap in `DiscoveredUniverseStore.#load()` to prevent oversized or corrupted `localStorage` blobs from stalling boot.
   - Hardened `sanitizeEntry` with `Object.hasOwn` checks across all fields and safe `/r/` or `/w/` address validation (`<= 256` chars, rejecting control/whitespace characters and unsafe schemes).

3. **Mobile `390×844` clamp, 5-selector Clean View, HUD `max-height` yields, overflow-safe velocity wrap & `onAction` hardening (`apps/web/src/system-space/boot.ts`)**
   - Expanded `SYSTEM_SPACE_V3_CSS` with all 5 Clean View selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `.aw-ui.aw-clean`, `body:has(.aw-ui.aw-clean)`) covering both `.aw-ss-v3-strip` and `dialog.aw-uchart-dialog`.
   - Added `box-sizing: border-box` and post-base `@media (max-width: 600px)` mobile clamp (`width: calc(100vw - 24px); max-width: calc(100vw - 24px); padding: 12px;`) plus `overflow-wrap: anywhere` on `.aw-ss-v3-strip`, `.aw-ss-v3-badge`, `.aw-ss-v3-meta`, and `.aw-ss-v3-detail` to eliminate horizontal overflow on `390×844` viewports.
   - Added equal-specificity `:where(body:has(...)) dialog.aw-uchart-dialog` `max-height` yields for `.aw-live-presence`, `.aw-p-tool-dock`, combined `.aw-p-tool-dock` + `.aw-toast.aw-show`/`.aw-p-audio-captions`, and 2-row captions + toast (`calc(100dvh - 328px)`), plus `forced-color-adjust: auto;` inside `@media (forced-colors: active)` (kept last, zero `!important`, zero hex/rgba literals).
   - Shared overflow-safe `wrapRingAbsS` across both `computeStarPosInto` and `computeStarVelInto` so extreme tile indices (`ts0 = 1e305`) stay finite and consistent.
   - Hardened `onAction` (`UNIVERSE_CHART_ACTION_EVENT`) against arrays and inherited prototype keys via `Object.hasOwn`.

4. **Unit & Real Chromium Verification (`boot.test.ts`, `system-space.browser.test.ts`)**
   - Added Node tests covering explicit Option A `bands: 1`, open ring `ends: 'rim'` on `oneill-banded-v1`, `NaN` `bands`, array/prototype-chain spoofing on craft envelope & action events, `MAX_UNIVERSE_STORAGE_BYTES` cap & `/w/` address preservation, `ts0 = 1e305` finite orbital telemetry, and CSS cascade invariants.
   - Added real Chromium `390×844` viewport test verifying `0 px` horizontal overflow, `.aw-p-tool-dock` + `.aw-toast.aw-show` height yield, and `body.aw-clean` hiding both dialog and strip.

## Verification

- `biome check apps/web/src/system-space/`: **8 files, 0 errors, 0 warnings**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/system-space/ src/skeleton/bundle-diet.test.ts`): **3/3 files, 14/14 PASS** (`sampleNow = 3.14 µs`, budget `100 µs`)
- `@arcward/web` Chromium Vitest (`src/system-space/system-space.browser.test.ts`): **1/1 file, 2/2 PASS (`169 ms`)** (`1440×900` + `390×844` mobile)
- `vite build` (`apps/web`): **PASS (`2,165` modules, `1.20 s`)**
