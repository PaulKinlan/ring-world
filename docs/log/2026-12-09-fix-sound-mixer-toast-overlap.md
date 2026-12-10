# 2026-12-09 — Fix `?flags=sound-mixer` overlap with Fly-mode toast & live audio captions

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-sound-mixer-toast-overlap`
- **Scope:** `apps/web/src/sound-mixer/{boot,sound-mixer.browser.test}.ts` + this log file

## Problem found during live Chrome Apple Metal 3 showcase audit
On `origin/main` (`b5c7195e`, `1440×900`):
- Opening `/?flags=sound-mixer&mode=fly` mounted `.aw-sm-root` at `bottom: 14px; right: 372px` (`l: 824..1068, t: 856..886`), colliding directly with the bottom-center Fly-mode `.aw-toast.aw-show` (`l: 479..961, t: 844..876`) by **`137×20 px`** and covering the toast text.
- Opening `/?flags=living-explore,sound-mixer` collided with active `.aw-p-audio-captions` (`l: 538..902, t: 798..882`) by **`78×26 px`**.

## Fix
- **`apps/web/src/sound-mixer/boot.ts`**: Preserves the default `bottom: 14px; right: 372px` dock when neither toast nor captions is visible, lifts `.aw-sm-root` to `bottom: 68px` when `.aw-toast.aw-show` is visible (`12 px` vertical clearance above Fly-mode toast), and lifts `.aw-sm-root` to `bottom: 108px` whenever `.aw-p-audio-captions:not([hidden]):not(:empty)` is active (both alone and paired with `.aw-toast.aw-show`, matching specificity cleanly).
- **`apps/web/src/sound-mixer/sound-mixer.browser.test.ts`**: Pins computed-style transitions across standalone (`14px`), `.aw-toast.aw-show` (`68px`), empty `.aw-p-audio-captions` (remains `68px`), non-empty `.aw-p-audio-captions` + toast (`108px`), non-empty captions alone (`108px`), and hidden captions (`14px`).

## Verification
- `node tools/check/src/cli.ts`: **16/16 checks PASS**.
- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: **4 files, 0 issues**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**.
- `@arcward/web` Node Vitest (`src/sound-mixer/`, `src/skeleton/bundle-diet.test.ts`, `src/skeleton/flags.test.ts`): **3/3 files, 14/14 PASS**.
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts`): **1/1 PASS (`26 ms`)**.
- `./node_modules/.bin/vite build apps/web`: **1,688 modules built cleanly**.
- **Live Chrome Apple Metal 3 visual verification (`1440×900`, inspected by eye, `0` console/page/WebGPU errors):**
  - `/?flags=sound-mixer` (Walk): `9/9` panels, **`0` overlaps**, `sound-mixer` at `t: 856..886` (`bottom: 14px`).
  - `/?flags=sound-mixer` (Fly click): `10/10` panels, **`0` overlaps**, `sound-mixer` cleanly raised to `t: 802..832` (`bottom: 68px`) above `.aw-toast.aw-show` (`t: 844..876`), `60 fps`.
  - `/?flags=living-explore,sound-mixer` (Fly click): `sound-mixer` cleanly raised to `t: 762..792` (`bottom: 108px`), **`0` overlaps** with all 17 other panels including active `.aw-p-audio-captions` (`t: 798..882`) and `.aw-toast.aw-show` (`t: 804..836`).
