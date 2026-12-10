# Session Log: Web Controls Guide v3 — Mobile Compass Clearance, 4-Selector Clean View & Prototype/Byte Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-controls-guide-v3-clean-mobile-proto`
- **Scope (`5` files, strictly `apps/web/src/controls-guide/**` + this new log):**
  - `apps/web/src/controls-guide/bindings.ts`
  - `apps/web/src/controls-guide/boot.ts`
  - `apps/web/src/controls-guide/controls-guide.test.ts`
  - `apps/web/src/controls-guide/controls-guide.browser.test.ts`
  - `docs/log/2026-12-10-feat-web-controls-guide-v3-clean-mobile-proto.md`

## What Changed & Real Bugs Fixed

1. **Pre-`JSON.parse` UTF-8 Byte Cap & `Object.hasOwn` Prototype Hardening (`apps/web/src/controls-guide/bindings.ts`):**
   - Exported `MAX_CONTROLS_A11Y_BYTES = 16_384` and enforced a UTF-16 fast-path + `TextEncoder` UTF-8 byte-length cap in `readControlsA11ySnapshot` BEFORE calling `JSON.parse`, preventing main-thread stalls on corrupted/oversized `arcward.a11y.v1` storage values.
   - Enforced `Object.hasOwn` checks on `oneHandedPreset` and `holdToToggleInput` in both `readControlsA11ySnapshot` and `mergeControlsA11yDetail` so prototype-inherited properties cannot spoof A11y presets.

2. **Mobile Bare-`/` Compass Clearance, 3-Tier Top-Center Yield Stack, Mobile Dialog Clamp & 4-Selector Clean View (`apps/web/src/controls-guide/boot.ts`):**
   - Fixed mobile `@media (max-width: 720px)` `button.aw-cg-trigger` placement from overlapping the top-center bare-`/` Compass (`top: 12px; height: 40px`) to `top: max(64px, calc(env(safe-area-inset-top, 0px) + 52px))` with `min-height: 44px; padding: 8px 14px;` (WCAG 2.2 AA mobile tap target) and a 3-tier top-center yield stack (`108px -> 152px -> 196px`) for `.aw-oneill-pill`, `.aw-first-light`, and `.aw-sg-wrap`.
   - Completed all 4 Clean View selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`) for BOTH `button.aw-cg-trigger` and `dialog.aw-cg-dialog` (zero `!important`, zero `.aw-ui[hidden]`).
   - Added `box-sizing: border-box; overscroll-behavior: contain;` on `dialog.aw-cg-dialog`, `min-width: 0` on `.aw-cg-title`, `flex-shrink: 0; white-space: nowrap;` on `.aw-cg-close`, and `@media (max-width: 600px)` narrow-viewport dialog clamping + `44px` tap targets placed strictly BEFORE `:where(body:has(...))` caption/toast `max-height` yields so mobile dialog clamping never clobbers bottom-overlay height yields.

3. **Unit & Real Chromium Regression Coverage:**
   - Added Node tests (`controls-guide.test.ts`) asserting pre-`JSON.parse` rejection of oversized ASCII & multibyte UTF-8 payloads (`vi.spyOn(JSON, 'parse')`), `Object.hasOwn` prototype safety on storage & event detail merges, and strict CSS ordering & Clean View invariants.
   - Added real Chromium `390×844` mobile layout & Clean View test (`controls-guide.browser.test.ts`) verifying Compass clearance (`top >= 63px`), `44px` tap target, `.aw-oneill-pill` downward yield (`top >= 107px`), 1-pill+toast (`<= 600px`) and 2-pill+toast (`<= 550px`) dialog `max-height` yields, and `body.aw-clean` hiding BOTH trigger and open dialog.

## Verification

- `./node_modules/.bin/biome check apps/web/src/controls-guide`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/controls-guide/ src/skeleton/bundle-diet.test.ts`: **2/2 files, 13/13 PASS (`841 ms`)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/controls-guide/controls-guide.browser.test.ts`: **1/1 file, 2/2 PASS (`29 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,175` modules, `1.31 s`)**
