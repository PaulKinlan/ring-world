# 2026-12-09 — Fix Flight Trials HUD Overlap Behind Ring Picker

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-flight-trials-hud-overlap`
- **Scope:** `apps/web/src/flight-trials/{ui.ts,flight-trials.test.ts}`, `docs/log/2026-12-09-fix-flight-trials-hud-overlap.md`

## Problem Observed Live on Chrome Apple Metal 3 (`origin/main@646978fa`)

Auditing newly merged `?flags=flight-trials` (`#2390`) on live Chrome Apple Metal 3 (`1440×900`):
- `.aw-trials-root` used `position: fixed; left: 1rem; top: 1rem; z-index: 9;`, placing the entire Flight Trials chip and drawer directly underneath the `RING` picker (`z-index: 10`, `top: 12px; left: 12px`, `334×42 px` overlap) so only `5 gates)` peeked out from behind `RING`.

## Fix & Verification

- Centered `.aw-trials-root` cleanly underneath `COMPASS` (`left: 50%; top: 60px; transform: translateX(-50%); z-index: 12; justify-items: center;`) with `data-panel="flight-trials"` in `apps/web/src/flight-trials/ui.ts`.
- Added regression assertions in `apps/web/src/flight-trials/flight-trials.test.ts`.
- Verified live on Chrome Apple Metal 3 (`1440×900`, chip closed & course drawer open): `overlaps: []`, `err = 0`, plus `node tools/check/src/cli.ts`, `biome`, `tsc`, `vitest`, and `vite build`.
