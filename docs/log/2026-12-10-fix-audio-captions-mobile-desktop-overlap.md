# 2026-12-10 — Fix bare-`/` `audio-captions` phone portrait/landscape & desktop `960×768` HUD overlaps

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-audio-captions-mobile-desktop-overlap`

## What was found live on bare `/` (Chrome Apple Metal 3)

After `#3807` graduated the procedural audio soundscape and `[data-panel="audio-captions"]` (`Sound: On` / `Captions: On` + live directional caption pills) to default-on bare `/`, a live real-Chrome Apple Metal 3 viewport audit caught three real HUD collisions on bare `/` (`?flags=` none):

1. **Portrait phone (`390×844 dpr 3`, `.aw-ui.aw-phone`):** Because `'audio-captions'` stayed in `PHONE_STAY_PANEL_IDS` with `position: fixed; bottom: max(8px, env(safe-area-inset-bottom, 0px)); left: 50%;`, its `Sound: On` / `Captions: On` pills overlapped the portrait right-hand 2×2 touch pad (`Run` button, `22 × 52 px` overlap — in portrait, `.aw-touch-pad` is wider than the right third).
2. **Landscape phone (`844×390 dpr 3`, `.aw-ui.aw-phone`):** Because both `.aw-phone-bottom` (`controls-hint`) and `.aw-p-audio-captions` anchored `bottom: 8px; left: 50%;`, `Sound: On` / `Captions: On` sat directly on top of `controls-hint`'s `Hide hints` and `Dismiss` buttons (`158 × 29 px` overlap).
3. **Half-screen / split-screen desktop (`960×768`):** `.aw-panel.aw-p-audio-captions` used `width: min(28em, calc(100dvw - 32px))` (`364 px`), overlapping both `[data-panel="mode"]` (`27 × 46 px` on the left) and `[data-panel="telemetry-notice"]` (`26 × 54 px` on the right).

## What changed

- **`packages/ui/src/mobile-layout.ts`:**
  - Moved `'audio-captions'` from `PHONE_STAY_PANEL_IDS` to `BOTTOM_CENTRE_PANEL_IDS` (`['controls-hint', 'audio-captions']`) so `mobile-menu` automatically stacks it inside `.aw-phone-bottom` (landscape, middle third) and `.aw-phone-top` (portrait, above both thumb zones and clear of the 2×2 touch pad), re-homing cleanly on rotation and restoring to `.aw-bottom-left` on desktop resize.
  - Added `align-items: center; gap: 6px;` to `.aw-ui.aw-phone .aw-phone-bottom` (matching `.aw-phone-top`) so stacked bottom-centre panels keep a crisp `6 px` gap.
- **`packages/ui/src/panels/audio-captions/panel.ts`:**
  - Added `.aw-ui.aw-phone .aw-phone-top > .aw-panel.aw-p-audio-captions` and `.aw-ui.aw-phone .aw-phone-bottom > .aw-panel.aw-p-audio-captions` static-flow overrides (`position: static; left: auto; bottom: auto; transform: none; width: 100%; max-width: 100%;`) while preserving the standalone `.aw-ui.aw-phone .aw-panel.aw-p-audio-captions` fallback rule.
  - Preserved deterministic `width` on desktop (`CLS = 0`) while constraining `@media (min-width: 720px) and (max-width: 1120px)` `.aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions` to `width: min(28em, max(188px, calc(100dvw - 676px)))` with `box-sizing: border-box` and wrapping `.aw-cap-pill` / `overflow-wrap: anywhere` `.aw-cap-label` (zero `!important`).
- **`packages/ui/src/mobile-layout.test.ts`:** Pinned `classifyPhonePanel('audio-captions') === 'bottom-centre'`.
- **`packages/ui/src/mobile-layout.browser.test.ts` & `packages/ui/src/panels/audio-captions/captions.browser.test.ts`:** Added real Chromium regression tests asserting `0 px` overlap across `390×844` portrait phone, `844×390` landscape phone, and `960×768` desktop (`mode` + `telemetry-notice`).

## Verification

- `./node_modules/.bin/biome check packages/ui/src/mobile-layout.ts packages/ui/src/mobile-layout.test.ts packages/ui/src/mobile-layout.browser.test.ts packages/ui/src/panels/audio-captions/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/ui` Node Vitest (`mobile-layout.test.ts`, `captions.test.ts`): **2/2 files, 9/9 PASS**
- `@arcward/ui` real Chromium Vitest (`mobile-layout.browser.test.ts`, `captions.browser.test.ts`, `layout-overlap.browser.test.ts`): **3/3 files, 35/35 PASS (`1.78 s`, `CLS = 0`, cue DOM update `0.0032 ms` vs `< 0.20 ms` budget, phone flush `0.007 ms` vs `< 1 ms` budget)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,158` modules, `1.59 s`)**
- Live Chrome Apple Metal 3 visual verification inspected by eye: **`0 px` overlap** on `390×844 dpr 3` portrait phone (`16,170..374,198`), `844×390 dpr 3` landscape phone (`289,353..555,382`), `960×768` desktop (`338,721..622,750`), `1024×768`, and `1280×720`.
