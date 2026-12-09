# 2026-12-09 — Fix #2001: Let `Shift+F` (Flag Hub) and `Shift+E` (Ecology) Pass Through `capture.ts`

**Tool / model:** Antigravity (`gemini-4-neon`), `visual-qa`
**Issue:** #2001 (found live on Chrome Apple Metal 3 during Wave 8 deep feature-flag audit)

## What was broken
Pressing `Shift+F` on `?flags=flag-hub` switched the player into Fly mode instead of opening the Flag Hub dialog (and `Shift+E` fired Survey instead of opening `?flags=ecology`, while `Ctrl+F` browser Find toggled Fly mode). `packages/input/src/capture.ts` registered its `keydown` listener at boot and checked `suppressToggle` (`e.ctrlKey || e.altKey || e.shiftKey`) only for `IDX.toggleLock` (`Tab`), not for one-shot actions `flyToggle` (`KeyF`) and `survey` (`KeyE`), firing the action and calling `e.preventDefault()` before lazy feature-flag listeners ran.

## What changed
- **`packages/input/src/capture.ts`**:
  - Added `flyToggle` and `survey` indices to `IDX`.
  - Skipped `IDX.flyToggle` and `IDX.survey` when `suppressToggle` is true inside both `press()` and the `onKeyDown` `e.repeat` branch.
  - Preserved all movement keys under `Shift` (`Shift+WASD` sprint, `Shift+Space`/`Shift+C`), unshifted `F`/`E`, and gamepad `Pad3`/`Pad2` (`suppressToggle = false`).
- **`packages/input/src/input.browser.test.ts`**:
  - Added regression test `#2001` verifying `Shift+F`, repeat `Shift+F`, `Ctrl+F`, and `Shift+E` pass through with `defaultPrevented === false` and `0` press counts, while `Shift+W` sprint and plain unshifted `F`/`E` work unchanged.

## Verification
- **Live Chrome Apple Metal 3 (`1440×900 high`, `channel: 'chromium'`, `--use-angle=metal`):** Verified pressing `Shift+F` on `/r/kulnon-berosrus/ba-bil?flags=flag-hub` opens the Flag Hub Explorer modal cleanly while staying in Walk mode (`0` errors, `0` overlaps).
- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc -p packages/input/tsconfig.json --noEmit`: PASS
- `./node_modules/.bin/biome check packages/input/src/`: PASS
- `./node_modules/.bin/vitest run --root packages/input`: PASS
