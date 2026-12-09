# 2026-12-09 — Scenic Waypoint Warp & Express Transit (`?flags=fast-travel`, `#331`, `#2219`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

Implemented opt-in **Scenic Waypoint Warp & Express Transit** strictly inside `apps/web/src/fast-travel/**` and `apps/web/src/flags/fast-travel.ts` (zero edits to `packages/core`, `oneill-cylinder/`, `world-lab/`, `field-guide/`, `ring-atlas/`, `ring-minimap/`, `sound-mixer/`, `living-explore/`, or `pnpm-lock.yaml`; cold-boot-diet safe):

1. **`apps/web/src/flags/fast-travel.ts` (`FAST_TRAVEL_FLAG = 'fast-travel'`):**
   - Thin lazy `FeatureFlag` with zero eager heavy value imports, preserving `< 100 kB` bare `/` cold-boot bundle diet.
2. **`apps/web/src/fast-travel/model.ts`:**
   - **Deterministic Nearby Scenic Destination Scanner (`scanScenicDestinations`):** lazily queries `@arcward/worldgen` `heightAt` around the player's current pose to discover **Nearest Coastline**, **High Alpine Peak**, **Deep Valley Floor**, **Spinward +25 km Express Hop**, and — on closed O'Neill cylinders (`ends === 'caps'`) — **Zero-G Axial Core** (`h = 0.88 * R`, `fly` mode) & **Opposite Land Strip** (strictly avoiding Option B transparent window strips via `isWindowStripAt` / `snapToSafeLandStripS`).
   - **Smooth Cinematic Swoop-Warp (`computeSwoopPose`):** wrap-safe shortest-arc circumferential interpolation (`deltaPosS`), cubic ease-in-out, parabolic terrain-clearing arc (`>= ground + 14 m`, clamped `<= 0.92 * R` inside closed cylinders), and instant 1-step snap under `prefers-reduced-motion: reduce`.
   - **Personal Named Bookmarks:** persisted in `localStorage` (`arcward.fasttravel.v1`) per ring key (up to 24 per ring, JSON-corruption resilient, safe `/r/` & `/w/` shareable URLs).
   - **Collision-Free Hotkey Guard (`shouldToggleFastTravelKey`):** strictly `Alt+Shift+2` (`Digit2`), ignoring bare `Digit2`, `Shift+2`, repeat events, and editable fields.
3. **`apps/web/src/fast-travel/boot.ts`:**
   - Zero-overlap left-center trigger pill (`left: 14px; top: 50%; transform: translateY(-50%)` — clear of `.aw-top-left`, `.aw-top-right`, `.aw-bottom-left`, `COMPASS`, `PRIVACY`, and peer flags), native centered `<dialog>`, zero `innerHTML`, WCAG 2.2 AA (`>= 4.5:1`), `.aw-clean` Clean View hide, `prefers-reduced-motion`, `forced-colors`, capture-phase `Escape` respecting higher open modals, ref-counted `<style>`, and idempotent `stop()` cancelling any active swoop rAF.
4. **Tests:** `apps/web/src/fast-travel/fast-travel.test.ts` + `fast-travel.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`)
- `biome check apps/web/src/fast-travel/ apps/web/src/flags/fast-travel.ts`: PASS (0 issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors)
- `@arcward/web` Node Vitest (`fast-travel`, `flag-hub/catalog`, `skeleton/flags`, `skeleton/bundle-diet`): PASS
- `@arcward/web` Chromium `chromium-isolated` `fast-travel.browser.test.ts`: PASS
- `vite build apps/web`: PASS
