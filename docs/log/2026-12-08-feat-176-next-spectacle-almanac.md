# 2026-12-08 — Implement `#176`: Instant "Jump to Next Spectacle" Almanac

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Issue:** `#176` (`enhancement`)
- **Branch:** `antigravity/feat-176-next-spectacle-almanac` (from `origin/main@34a57a3`)

## Summary

Adds an exact analytical O(1) "next spectacle" almanac solver in `@arcward/light` across all three light schemes (`squares`, `orbital`, `artificial`) and wires compact, zero-extra-height spectacle jump buttons (`Dawn`, `Dusk`, and scheme-native `Eclipse` / `Archlight` / `Nightfall`) directly into the `Time` panel (`@arcward/ui`) via `apps/web/src/flags/ui-onboarding-and-privacy.ts`. Zero `packages/core` edits and zero `package.json` / `pnpm-lock.yaml` edits.

## What changed

- **`packages/light/src/spectacle.ts` & `packages/light/src/index.ts`:**
  - Deterministic `@arcward/detmath`-only O(1) solver exporting `SpectacleKind`, `SPECTACLE_KINDS`, `DEFAULT_SPECTACLE_LEAD_S = 20`, `SpectacleDescriptor`, `SpectacleEvent`, `spectacleLabel`, `spectacleDayFraction`, `ringSpectacles`, and `nextSpectacle`.
  - Computes exact optical onset fractions minus `leadS / dayLengthS` (default `20 s` lead so the player watches the transition sweep in real time):
    - `squares`: `Dawn` (trailing plate edge clearing first limb of star), `Dusk` (leading plate edge first contact), `Eclipse` (diamond-ring totality contact).
    - `orbital`: `Dawn` (`sz = -alpha` rising), `Dusk` (`sz = +alpha` falling), `Archlight` (`sz = -alpha` falling as the opposite sunlit arch lights up the twilight sky).
    - `artificial` (`axis-line` and `track-sun`): `Dawn` (lower ramp threshold rising), `Dusk` (upper ramp threshold falling), `Nightfall` (lower ramp threshold falling).
  - `nextSpectacle(spec, absS, timeS, kind?, leadS)` always returns a strictly future `timeS > currentTimeS`, wrapping cleanly across `s = 0` and advancing a full local day when queried on a spectacle boundary.
- **`packages/light/src/spectacle.test.ts`:** 6 tests verifying exact `lightAt()` contact timing across canonical `great`, `orbital`, `artificial axis-line`, and `artificial track-sun` rings, earliest-event selection across `s = 0`, full-day wrap at boundaries, and degenerate inputs (`polar` orbital tilt, tiny shadow plate, `NaN` `leadS`).
- **`packages/ui/src/types.ts` & `packages/ui/src/index.ts`:** adds optional `UiSpectacle` interface and `UiRing.spectacles?: readonly UiSpectacle[]`.
- **`packages/ui/src/panels/time/panel.ts` & `panel.browser.test.ts`:**
  - Renders `<span class="aw-time-spectacles" role="group" aria-label="Jump to next spectacle">` inline on the existing `Pause` `.aw-row` (`0 px` vertical height increase on desktop/mobile; `min-width/min-height: 24px` WCAG 2.5.8 targets; descriptive `aria-label` + `title`; `display: none` synced with `hidden` when omitted/empty).
  - Reuses button DOM nodes in place and fast-paths by reference equality on steady-state `render()` passes (`0` steady-state allocations).
- **`apps/web/src/flags/ui-onboarding-and-privacy.ts`:** passes `spectacles: ringSpectacles(spec)` in `initial.ring` (2 additive lines).

## Verification

- `pnpm exec biome check` (all 8 touched files) — 0 errors, 0 warnings.
- `tsc --noEmit` (`@arcward/light`, `@arcward/ui`, `@arcward/web`) — pass.
- `node tools/check/src/cli.ts` — pass (layers, imports, determinism, task files, wgsl).
- `pnpm --filter @arcward/light test` — **4/4 files, 31/31 PASS (`352 ms`)**.
- `pnpm --filter @arcward/web build` — pass (`273 ms`).
- `@arcward/ui` `chromium-isolated` — **4/4 files, 44/44 PASS (`4.69 s`)**:
  - `panels/time/panel.browser.test.ts` — **7/7 (`48 ms`)**
  - `a11y.browser.test.ts` — **3/3 (`166 ms`)**
  - `mobile-layout.browser.test.ts` — **18/18 (`453 ms`)**, `ui.update + flush: 0.009 ms`
  - `mount.browser.test.ts` — **16/16 (`2.71 s`)**, `ui panel time: 0.0033 ms/frame`, `ui: 0.105 ms/pass`
- `@arcward/web` `chromium-isolated` `src/flags/ui-onboarding-and-privacy.browser.test.ts` — **1/1 file, 9/9 PASS (`868 ms`, `1.85 s` total)**.
- Will spot-check the deployed Cloudflare preview (`?class=great`, `?class=orbital`, `?class=small&light=artificial`) once `Workers Builds: arcward` completes.
