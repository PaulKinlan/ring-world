# Fix bottom-left HUD overlaps on `?flags=perf-profiler` & `?flags=shared-edits`

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-perf-profiler-and-shared-edits-hud`

## What I Found (Live Chrome Apple Metal 3 Audit)
During the 600-PR Grand Apple Metal 3 HUD audit on `origin/main` (`bc68f8b8` / `660b058f`) at `1440×900`:
1. **`?flags=perf-profiler` (`apps/web/src/perf-profiler/boot.ts`):** `.aw-pp-root` at `left: 12px; bottom: 52px` overlapped `.aw-bottom-left`'s `TIME` (`313×142 px` open / `217×10 px` closed) and `Walk | Fly` (`mode`) panels.
2. **`?flags=shared-edits` (`apps/web/src/shared-edits/boot.ts`):** `.aw-se-root` at `left: 14px; bottom: 60px` overlapped `.aw-bottom-left`'s `TIME` panel (`177×22 px`).

## What I Changed
- `apps/web/src/perf-profiler/boot.ts`: moved `.aw-pp-root` to bottom-center (`left: 50%; bottom: 14px; transform: translateX(-50%); align-items: center;`).
- `apps/web/src/shared-edits/boot.ts`: moved `.aw-se-root` to top-center beneath `COMPASS` (`top: 60px; left: 50%; transform: translateX(-50%); align-items: center;`), clearing `TIME`, `Walk | Fly`, `PRIVACY`, `PERFORMANCE`, and `perf-profiler` simultaneously (even when both drawers are open at once!).
- Pinned bottom-center placement in `apps/web/src/perf-profiler/perf-profiler.test.ts` and `apps/web/src/shared-edits/shared-edits.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check`: PASS (`0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: PASS (`0` errors)
- `@arcward/web` Node Vitest (`perf-profiler.test.ts`, `shared-edits.test.ts`): PASS
- `@arcward/web` Chromium Vitest (`shared-edits.browser.test.ts`): PASS
- Live Chrome Apple Metal 3 (`1440×900`, inspected by eye): `?flags=perf-profiler` (`overlaps: []` closed & open, `err: 0`) and `?flags=shared-edits` (`overlaps: []`, `err: 0`).
