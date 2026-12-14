# 2026-12-14 — Wave 50 `web-survival-start` (#5967)

- **Branch:** `antigravity/feat-5967-web-survival-start`
- **Issue:** `#5967` (Design 75 sections 3–12, 27, 31, 22)
- **Status:** In progress (Draft PR opened to secure claim; implementing browser E2E test first, then wiring all survival subsystems and deleting legacy respawn-in-place / `progression.ts`).

## Plan
1. Write browser E2E test first (`apps/web/src/survival/survival-flow.browser.test.ts`): start a survival save, verify offer in new-ring menu and settings (never on first screen), make camp, die/blackout, wake at camp, verify dropped pack marker on compass and map, fetch pack, verify survey danger rating, stop-at-camp prompt with time to dawn, three one-time hints, and shared-world next-camp switch.
2. Build modular `apps/web/src/survival/` layer (`types.ts`, `content-catalog.ts`, `save-store.ts`, `render-bridge.ts`, `world-adapter.ts`, `overlays.ts`, `check-panel.ts`, `boot.ts`) + `apps/web/src/flags/survival.ts` lazy port handoff.
3. Delete legacy `apps/web/src/survival/progression.ts`, `progression.test.ts`, `field-hud.ts`, `survival-loop.browser.test.ts`, and all respawn-in-place code.
4. Run full `pnpm check --strict` on Metal 3 Chromium + verify Explore mode frame/bundle zero cost when flag is off + record 1-hour Expedition session playtest metrics against design 75 section 12 goals.
