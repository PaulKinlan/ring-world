# 2026-12-09 — Lift `.aw-toast` cleanly above active 1–2 line `.aw-p-audio-captions` pills (`#3053`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-toast-audio-captions-overlap`
- **Issue:** `#3053`
- **Scope:** `packages/ui/src/style.ts`, `packages/ui/src/layout-overlap.browser.test.ts` + this log file

## Problem
During live Chrome Apple Metal 3 HUD audits (`/?flags=living-explore,sound-mixer` in Fly mode), `.aw-toast` (`bottom: 64px` from `packages/ui/src/style.ts:301`) cleared the bare `Captions: On` button but overlapped active 1–2 line `.aw-cap-pill` rows inside `.aw-p-audio-captions` (`bottom: 18px`, `MAX_CAPTIONS = 2`) by up to `364×32 px`.

## Fix
- **`packages/ui/src/style.ts`**: keeps `:where()` zero-specificity wrapper (preserving `.aw-ui.aw-phone .aw-toast { bottom: auto; }` on mobile) and adds two progressive lift rules matching live caption count:
  - 1 active `.aw-cap-pill:not([hidden])` -> `bottom: 116px`
  - 2 active `.aw-cap-pill:not([hidden])` -> `bottom: 152px`
- **`packages/ui/src/layout-overlap.browser.test.ts`**: extends the audio-captions toast overlap browser test to mount 1 and 2 visible `.aw-cap-pill` rows inside `.aw-cap-list`, verifying `toastRect.bottom <= capRect.top + 1` in both states and confirming hidden pills return `.aw-toast` to `bottom: 64px`.

## Verification
- `node tools/check/src/cli.ts`: PASS (16/16).
- `./node_modules/.bin/biome check packages/ui/src/style.ts packages/ui/src/layout-overlap.browser.test.ts`: PASS (0 issues).
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: PASS (0 errors).
- `@arcward/ui` Chromium Vitest (`src/layout-overlap.browser.test.ts` + `src/mobile-layout.browser.test.ts`): PASS.
