# 2026-12-09 — Expedition Journal: Live Odometer, Milestones & Shareable Travelogue (`?flags=expedition-journal`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-web-expedition-journal`  
**Scope:** Strictly inside `apps/web/src/expedition-journal/**`, `apps/web/src/flags/expedition-journal.ts`, and this log (zero edits to `world-lab/`, `living-explore/`, `ring-minimap/`, `photo-studio/`, `field-guide/`, `fast-travel/`, `flag-hub/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What Was Built

1. **Cold-Boot-Diet-Safe Lazy Flag (`apps/web/src/flags/expedition-journal.ts`):**
   - Zero eager heavy workspace imports (`bundle-diet.test.ts` 3/3 PASS); dynamically loads `../expedition-journal/boot.ts` inside `apply()` with full idempotent teardown.
2. **Pure Wrap-Safe Odometer, Milestones, Persistence & Travelogue (`apps/web/src/expedition-journal/model.ts`):**
   - Wrap-safe `deltaPosS` displacement tracking **Walk Distance**, **Flight Distance**, **Peak Altitude (`m`)**, **Peak Speed (`m/s`)**, **Time Exploring**, and **Min Gravity Experienced (`g(h)`)** on closed O'Neill cylinders (`ends === 'caps'`), with a strict `<= 500 m` teleport guard so teleports never pollute odometer stats.
   - 8 deterministic Journey Logbook Milestones (*First Steps*, *Took Flight*, *1 km on Foot*, *10 km Airborne*, *High Altitude > 2 km*, *Coastal Shore*, *O'Neill Microgravity < 0.5 g*, *Twilight Horizon*) persisted per ring seed in `localStorage` (`arcward.journal.v1`) with lossless cross-tab `mergeExpeditionRecords()` sync.
   - 1-click Markdown Travelogue formatter exporting expedition metrics, unlocked milestones, and a deep-link URL.
   - Verified collision-free **`Alt+Shift+1`** (`Digit1`) hotkey guard explicitly ignoring bare `Digit1` ring-class switch, `Shift+1`, IME (`isComposing` / `keyCode === 229`), `repeat`, editable/Shadow DOM targets, open modals, and `.aw-clean`.
3. **Zero-Overlap Accessible Mid-Left Trigger & Native `<dialog>` (`apps/web/src/expedition-journal/boot.ts`):**
   - Trigger pill docked cleanly at `left: 14px; top: 224px` (guaranteed `0 px` overlap below `RING`, above `fast-travel` at `top: 50%` & `Walk|Fly`/`TIME`, and clear of `shared-directory`/`field-guide`, `COMPASS`, `Share`/`PERFORMANCE`, `ring-minimap`, `soaring-hud`, `PRIVACY`, and all bottom-center pills).
   - Native `<dialog>` with WCAG 2.2 AA (`>= 4.5:1`) contrast, zero `innerHTML`, `UNLOCKED`/`LOCKED` milestone text badges, 1-click **Copy Travelogue** (`aria-live="polite"`), **Reset Logbook**, capture-phase `Escape` yielding to any higher `<dialog open>` and restoring focus, `.aw-clean` hide, `prefers-reduced-motion`, ref-counted `<style>`, `pagehide` flush, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/expedition-journal/ apps/web/src/flags/expedition-journal.ts`: **PASS** (`5` files, `0` errors, `0` warnings)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`expedition-journal`, `bundle-diet`, `flags`, `flag-hub/catalog`): **4/4 files, 14/14 PASS**
- `@arcward/web` Chromium Vitest (`chromium-isolated` & `vitest.copy.config.ts` `expedition-journal.browser.test.ts`): **1/1 PASS**
- `vite build apps/web`: **PASS**
