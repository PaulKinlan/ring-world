# Log: #5332 + #5333 — `web/gpu-help` unwrapped shell command & above-the-fold primary actions

- **Issues:** `Closes #5332`, `Closes #5333`
- **Branch:** `antigravity/fix-5332-5333-gpu-help-mobile-fold` (synced with `origin/main` `ac5830ba7`)
- **Date:** 2026-12-12

## Problem

1. **#5332:** `#aw-gpu-help pre` used `white-space: pre-wrap; overflow-wrap: anywhere;`, splitting Flatpak Chrome flags mid-token (`--`, `env=...`, `--ozone-` / `platform=wayland`) on `390px` viewports.
2. **#5333:** `showGpuHelpPanel` appended `platformNote`, `pre`, and the `Copy command` row before the main `.aw-gh-row` (`Open the full guide`, `WebGPU test triangle`, `Try again`, `Copy details`), pushing the primary CTAs below the fold at `390x844` and crowding the action/detail rows at the bottom edge of `1280x800`.

## Changes

- **`apps/web/src/gpu-help/panel.ts`**:
  - Switched `#aw-gpu-help pre` from `pre-wrap` / `overflow-wrap: anywhere` to `white-space: pre; overflow-x: auto; max-width: 100%; box-sizing: border-box;` with a `12px` mobile monospace rule under `@media (max-width: 480px), (max-height: 700px)` so lines never wrap mid-flag while horizontal scroll stays strictly inside `<pre>`.
  - Moved the primary action row (`.aw-gh-row.aw-gh-actions`) directly after the ordered troubleshooting steps and before `platformNote`, `command` (`pre` + `Copy command`), and `.aw-gh-detail`, keeping `Open the full guide`, `WebGPU test triangle`, `Try again`, and `Copy details` (`>= 44px` tap targets) above the fold.
  - Added sticky fallback (`position: sticky; bottom: 0` with card background + `forced-colors` `Canvas`) and tighter vertical rhythm / narrow-height responsive rules so even short `390x664` and `844x390` viewports keep primary actions unclipped.
- **`apps/web/src/gpu-help/panel.test.ts` & `panel.browser.test.ts`**:
  - Verified CSS hygiene (`pre` rules, `@media` sizing, `.aw-gh-actions` sticky + high-contrast rule) and DOM order (`ol` -> `.aw-gh-actions` -> `pre` -> `.aw-gh-detail`).
  - Added Chromium viewport assertions at `1280x800`, `390x844`, `390x664`, and `844x390` checking `rect.bottom <= window.innerHeight` and `>= 44px` target height for every primary control, zero horizontal page overflow, and `Range.getClientRects().length === 1` per line of `LINUX_FLATPAK_COMMAND`.

## Verification

- Off-GPU strict check on `c99f5565b`: `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict --browser=none` passed in `44 s` (`0` cached: `20/20` repo checks incl. `ratchets` in `9.2 s`; `4/4` Turbo tasks in `33.3 s`, `@arcward/web` lint, `tsc`, `vite build`, and Node `369/369` files / `2268/2268` tests in `27.06 s`).
- Final full Chromium + Node verification (`TURBO_FORCE=true pnpm check --strict` after merging `origin/main` `ac5830ba7`): recorded on PR #5411 for the final HEAD commit.
