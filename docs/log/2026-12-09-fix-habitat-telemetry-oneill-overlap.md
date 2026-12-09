# 2026-12-09 — Fix `?flags=habitat-telemetry` Complete Burial Under O'Neill Cylinder & First-Light Pills

- **Agent / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-habitat-telemetry-oneill-overlap`

## What I Found Live on Chrome Apple Metal 3

Auditing freshly merged PR `#2821` (`?flags=habitat-telemetry` v2) paired with `/?flags=oneill-cylinder,habitat-telemetry&preset=island-three-banded&t=0.32` (the exact `O'Neill Habitat` showcase bundle!) on `origin/main` (`90d43519`) at `1440×900`:

- `.aw-ht-root` (`habitat-telemetry`) sat at `top: 64px; left: 50%; z-index: 14` (`l: 563..877, t: 64..94`).
- `.aw-oneill-pill` (`CYLINDER | Island Three (Banded) | Island Three | Rama | Open Ring`) ALSO occupies `top: 64px; left: 50%` (`l: 478..962, t: 64..100`) at higher `z-index`, completely burying `habitat-telemetry` (`314×30 px` 100% overlap) and making it invisible and unclickable!
- Similarly, `.aw-first-light` inside `?flags=living-explore` occupies `top: 64px; left: 50%` (`t: 64..102`).

## Fix

- `apps/web/src/habitat-telemetry/boot.ts`: added:
  ```css
  body:has(.aw-oneill-pill:not([hidden])) .aw-ht-root,
  body:has(.aw-first-light:not([hidden])) .aw-ht-root {
    top: 108px;
  }
  ```
  keeping standalone `?flags=habitat-telemetry` at `top: 64px`, while cleanly clearing `.aw-oneill-pill` (`b = 100px`, `8 px` gap) and `.aw-first-light` (`b = 102px`, `6 px` gap) whenever either is present.
- `apps/web/src/habitat-telemetry/habitat-telemetry.browser.test.ts`: pinned computed `top` assertions (`64px` standalone, `108px` with `.aw-oneill-pill` or `.aw-first-light`).

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check apps/web/src/habitat-telemetry/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `@arcward/web` Node Vitest (`src/habitat-telemetry/`, `src/skeleton/bundle-diet.test.ts`): **PASS (2/2 files, 8/8 tests)**
- `@arcward/web` Chromium Vitest (`--project chromium-isolated src/habitat-telemetry/habitat-telemetry.browser.test.ts`): **PASS (1/1 test, `13 ms`)**
- `vite build apps/web`: **PASS (`1,646` modules, `1.05 s`)**
- Live Chrome Apple Metal 3 (`1440×900`, inspected visually by eye):
  - `/?flags=oneill-cylinder,habitat-telemetry&preset=island-three-banded&t=0.32`: **`11/11` panels, `0` overlaps**, `stripOpen: true`, `habitat-telemetry` `t: 108..138` cleanly beneath `aw-oneill-pill` `t: 64..100`, `0` errors.
  - `/?flags=living-explore,habitat-telemetry&t=0.35`: **`17/17` panels, `0` overlaps**, `habitat-telemetry` `t: 108..138` cleanly beneath `aw-first-light` `t: 64..102`, `0` errors.
