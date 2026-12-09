# 2026-12-09 — Fix `?flags=expedition-journal` Pill Overlap over `controls-hint`

- **Agent / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-expedition-journal-controls-overlap`

## What I Found Live on Chrome Apple Metal 3

Auditing freshly merged PR `#2713` (`?flags=expedition-journal`) on `origin/main` (`41cc68bd`) at `1440×900` in real Chrome Apple Metal 3 (`channel: 'chromium'`, `--enable-unsafe-webgpu --use-angle=metal`):

- `.aw-ej-host` (`Journal · 0/8`) was positioned at `left: 14px; top: 224px` (`l: 14..113, t: 224..254`).
- On fresh load, `ring-picker` occupies `t: 12..208` and `controls-hint` (`"Look up — drag or click to look around..."` / `"Click to look · W A S D move..."`) occupies `l: 12..350, t: 216..309`.
- Result: `.aw-ej-host` overlapped `controls-hint` by **`99×30 px`** (completely covering the top-left of the hint card) on both `/?flags=expedition-journal` and `/?flags=living-explore,fast-travel,expedition-journal`.

## Fix

- `apps/web/src/expedition-journal/boot.ts`: moved `.aw-ej-host` from `top: 224px` to `top: 326px` (`left: 14px` unchanged), giving:
  - **`17 px` clearance** below `controls-hint` (`b = 309 px`)
  - **`76 px` clearance** above `?flags=fast-travel` (`t = 432 px`)
  - **`260 px` clearance** above `TIME` (`t = 616 px`)
- `apps/web/src/expedition-journal/expedition-journal.browser.test.ts`: updated the placement assertion to `top: 326px`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (15/15)**
- `./node_modules/.bin/biome check apps/web/src/expedition-journal/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `@arcward/web` Node Vitest (`src/expedition-journal/`, `src/skeleton/bundle-diet.test.ts`): **PASS (2/2 files, 6/6 tests)**
- `@arcward/web` Chromium Vitest (`--project chromium-isolated src/expedition-journal/expedition-journal.browser.test.ts`): **PASS (1/1 test, `42 ms`)**
- `vite build apps/web`: **PASS (`1,557` modules, `1.32 s`)**
- Live Chrome Apple Metal 3 (`1440×900`, inspected visually by eye):
  - `/?flags=expedition-journal&t=0.35`: **`9/9` panels, `0` overlaps**, `dialogOpen: true`, `0` errors.
  - `/?flags=living-explore,fast-travel,expedition-journal&t=0.35`: **`18/18` panels, `0` overlaps**, `0` errors.
