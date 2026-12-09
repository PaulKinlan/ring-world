# 2026-12-09 — Fix `?flags=scenic-tour` Bar Overlap over Fly-Mode `.aw-toast` & Audio Captions

- **Agent / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-scenic-tour-toast-overlap`

## What I Found Live on Chrome Apple Metal 3

Visually inspecting `/?flags=oneill-cylinder,scenic-tour&preset=island-three-banded&t=0.32` (`1440×900`) on `origin/main` (`c2439291`) after Scenic Tour v2 (`#2755`) merged:

- `.aw-st-root` (`scenic-tour`) sat at `bottom: 14px; left: 50%; transform: translateX(-50%);`.
- Launching an O'Neill cylinder or engaging Scenic Tour switches into `fly` mode and shows `FLY_MODE_TOAST` inside `.aw-toast.aw-show` at `bottom: 24px` (`t: 844..876`), causing `.aw-st-root` to sit directly on top of the toast text (and also collide with `.aw-p-audio-captions` at `bottom: 18px` when paired with `?flags=living-explore`).

## Fix

- `apps/web/src/scenic-tour/boot.ts`:
  - Raised `.aw-st-root` from `bottom: 14px` to `bottom: 68px` (giving `12 px` clearance above `.aw-toast.aw-show` `t: 844..876`, placing `scenic-tour` cleanly at `t: 759..832`).
  - Added `body:has(.aw-ui .aw-p-audio-captions:not([hidden]):not(:empty)) .aw-st-root { bottom: 106px; }` so it stays above both audio captions and the shifted `.aw-toast` (`bottom: 64px`).
- `apps/web/src/scenic-tour/scenic-tour.browser.test.ts`: pinned both `68px` (default) and `106px` (with active `.aw-p-audio-captions`) computed-style checks in Chromium.

## Verification

- `node tools/check/src/cli.ts`: **PASS (15/15)**
- `./node_modules/.bin/biome check apps/web/src/scenic-tour/`: **PASS (5 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `@arcward/web` Node Vitest (`src/scenic-tour/`, `src/skeleton/bundle-diet.test.ts`): **PASS (2/2 files, 9/9 tests)**
- `@arcward/web` Chromium Vitest (`--project chromium-isolated src/scenic-tour/scenic-tour.browser.test.ts`): **PASS (1/1 test, `15 ms`)**
- `vite build apps/web`: **PASS (`1,574` modules, `2.44 s`)**
- Live Chrome Apple Metal 3 (`1440×900`, inspected visually by eye): `/?flags=oneill-cylinder,scenic-tour&preset=island-three-banded&t=0.32` — **`11/11` panels (incl. `.aw-toast.aw-show`), `0` overlaps**, `scenic-tour` `t: 759..832` vs `.aw-toast.aw-show` `t: 844..876`, `0` errors.
