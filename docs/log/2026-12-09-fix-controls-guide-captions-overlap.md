# 2026-12-09 — Fix `?flags=controls-guide` × `audio-captions` HUD Overlap on `?flags=living-explore`

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-controls-guide-captions-overlap`
- **Files changed (`apps/web/src/controls-guide/**` + log):**
  - `apps/web/src/controls-guide/boot.ts`
  - `apps/web/src/controls-guide/controls-guide.test.ts`
  - `apps/web/src/controls-guide/controls-guide.browser.test.ts`

## Problem Found Live on Apple Metal 3 (`origin/main@a3904e93`)
Living Explore v2 (`?flags=living-explore`, `#2565`) composes both `controls-guide` (`#2501`) and `audio-soundscape` (`audio-captions`) in its default 18-flag bundle. Because `button.aw-cg-trigger` (`?`) was pinned to `bottom: 14px; left: 50%; transform: translateX(-50%)`, it sat dead-center on top of `.aw-p-audio-captions`'s `Captions: On` button (`30×26 px` overlap).

## Fix
- Docked `button.aw-cg-trigger` right beside the fixed `240px` top-center `COMPASS` tape at `top: max(14px, env(safe-area-inset-top, 0px)); left: calc(50% + 132px);` (centered via `@media (max-width: 720px)` where `COMPASS` hides), clearing:
  - Bottom-center `audio-captions` (`Captions: On` + caption stack) even under `125%` A11y text scaling,
  - Top-center `COMPASS` (`240px` wide -> right edge `50% + 120px`, leaving a `12px` gap),
  - Top-center `first-light` prompt (`top: 64px`),
  - Top-right `Explore Modes · 18/18` (`right: 168px`) and `Share | Saved` (`right: 12px`).
- Updated unit assertion in `controls-guide.test.ts` and added a real computed-rect non-overlap assertion against both `[data-panel="audio-captions"]` and `[data-panel="compass"]` in `controls-guide.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`15/15`, including `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/controls-guide/`: PASS (`4` files, `0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors)
- `@arcward/web` Node Vitest `src/controls-guide/controls-guide.test.ts`: **1/1 file, 7/7 PASS (`177 ms`)**
- `@arcward/web` Chromium `chromium-isolated` `src/controls-guide/controls-guide.browser.test.ts`: **1/1 file, 1/1 PASS (`24 ms`)**
- `vite build apps/web`: PASS (`1,467` modules, `1.50 s`)
- Live Chrome Apple Metal 3 Playwright visual + bounding-box audit (`?flags=living-explore` `1440×900` & `1280×720`, `?flags=controls-guide` `1440×900` & `844×390`):
  - `?flags=living-explore` (`1440×900`): **`16/16` panels, `0` overlaps, `dialogOpen: true`, `0` errors** (visually verified by eye).
  - `?flags=controls-guide` (`1440×900`): **`9/9` panels, `0` overlaps, `0` errors** (visually verified by eye).
