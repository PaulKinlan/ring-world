# 2026-12-10 — Postcard Overlay v2: Wide-Share Clearance, 390×844 Mobile Clamp, 26/26 Biomes, Option B 3L+3W & Forced-Colors

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-postcard-hud-v2-26gen-mobile`
**Owned files:** `apps/web/src/postcard/{compose.ts,boot.ts,overlay.ts,compose.test.ts,postcard.browser.test.ts}`, `docs/log/2026-12-10-feat-postcard-hud-v2-26gen-mobile.md`

## What changed

1. **Wide-Share (`#3725`/`#3706`/`#3748`) Clearance, `390×844` Mobile Full-Width Clamp, 4-Selector Clean View & Forced-Colors (`overlay.ts`):**
   - Exported `POSTCARD_OVERLAY_CSS` and updated default `.aw-postcard-host` placement from `top: 12px; right: 184px;` to `top: 104px; right: 12px;` (below `.aw-p-share` + `.aw-p-tools`).
   - Upgraded `syncPosition()` to check all visible top-right controls (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`) AND `.aw-p-compass`: aligns to the left of narrow Share (`#936`) when clear of Compass and `< 320px` wide, and drops cleanly below Share + Tools (`top: 104px; right: 12px`) when the wider `#3725`/`#3706`/`#3748` bar or Compass would collide.
   - Added `box-sizing: border-box`, post-base `@media (max-width: 600px)` full-width popover clamp (`width: 100%`, `12..378px`), all 4 Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `.aw-ui.aw-clean`, `body:has(.aw-ui.aw-clean)`, zero `!important`), `@media (prefers-reduced-motion: reduce)`, and full `@media (forced-colors: active)` (`forced-color-adjust: auto`, `:hover:not(:disabled)`, `:disabled`).
   - Hardened `onKeyDown` against IME (`isComposing || keyCode === 229`), Clean View (`html.aw-clean`/`body.aw-clean`/`.aw-ui.aw-clean`), foreign `[aria-modal="true"]:not([hidden])`, and modifier keys on `Escape`.
2. **`26/26` Live Generator Labels & Defaulted O'Neill Option B `3L+3W` Captions (`compose.ts`, `boot.ts`):**
   - Added `listPostcardGeneratorIds()`, `Object.hasOwn`-safe `hasCuratedPostcardGenerator()`, `formatPostcardGeneratorLabel()` (`26/26` curated incl. `bioluminescent-fjords-v1` & `redwood-calderas-v1` + deterministic `27+` fallback), `resolvePostcardOptionBBandPairs()`, and `resolvePostcardOptionBStripLabel()` (wired into `attachPostcardCapture` while keeping `'ring-v1'` omitted for brevity).

## Verification

- `pnpm exec biome check apps/web/src/postcard/` — 10 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/postcard/compose.test.ts src/postcard/png-meta.test.ts src/postcard/worker-capture.test.ts src/skeleton/bundle-diet.test.ts` — 4/4 files, 19/19 PASS (`1.14 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/postcard/postcard.browser.test.ts` — 1/1 file, 11/11 PASS (`118 ms`, `#936` narrow Share left-align preserved + `1440×900` wide `360px` Share/Tools/Compass `0 px` overlap + `390×844` mobile full-width popover `width > 340px` strictly on-screen + `body.aw-clean` + `[aria-modal="true"]` & modifier Escape guards).
- `pnpm --filter @arcward/web build` — PASS (`2,149` modules, `1.28 s`).
