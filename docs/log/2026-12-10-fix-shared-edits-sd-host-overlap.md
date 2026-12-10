# 2026-12-10 — Fix M4 `/w/` HUD Collision: Yield `.aw-se-root` (`?flags=shared-edits`) Below Visible `.aw-sd-host` (`?flags=shared-directory`)

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-shared-edits-sd-host-overlap`

## Problem
Caught live during the Chrome Apple Metal 3 M4 `/w/` Shared Worlds showcase audit (`/w/amber-hollow?flags=shared-world-sync,shared-edits,live-presence,shared-directory,explorer-avatars&t=0.38`, `1440×900 high`, `01-m4-shared-world-live-presence.png`):
- Both `.aw-sd-host` (`Shared Worlds · Alt+Shift+7`, `top: 60px`, `z-index: 22`) and `.aw-se-root` (`Edits · Local`, `top: 60px`, `z-index: 14`) occupied the exact same top-center slot, causing a **`196×32 px`** direct collision that completely buried the Shared Edits pill behind Shared Directory.

## Changes
1. **`apps/web/src/shared-edits/boot.ts`**:
   - Extended the equal-specificity `:where(body:has(...))` top-center yield rules in `SHARED_EDITS_HUD_CSS` to include `.aw-sd-host:not([hidden])` across all 1-pill (`108px`), 2-pill (`152px`), and 3-pill (`196px`) top-center combinations with `.aw-oneill-pill` and `.aw-first-light`.
2. **`apps/web/src/shared-edits/shared-edits.browser.test.ts`**:
   - Added `await page.viewport(1440, 900);` and pinned exact `0 px` bounding-box overlap (`seRect.top >= sdRect.bottom`) across `.aw-sd-host` alone (`108px`), `.aw-oneill-pill + .aw-sd-host` (`152px`), and `.aw-oneill-pill + .aw-first-light + .aw-sd-host` (`196px`), plus clean restoration to `60px`.

## Verification
- `biome check apps/web/src/shared-edits/`: PASS (`0` issues)
- `tsc --noEmit` (`apps/web` browser & node): PASS (`0` errors)
- `node tools/check/src/cli.ts`: `0` violations in `apps/web/src/shared-edits/` (`pr-quality-guards` clean)
- `@arcward/web` Node Vitest (`src/shared-edits/`, `bundle-diet`): PASS
- `@arcward/web` real Chromium (`src/shared-edits/shared-edits.browser.test.ts`, `1440×900`): PASS
