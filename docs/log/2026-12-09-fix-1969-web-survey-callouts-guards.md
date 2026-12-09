# Session Log — 2026-12-09 — Fix #1969: `@arcward/web` `survey-callouts/boot` Guards

- **Agent / Model:** `m2-craft` (`antigravity gemini-4-neon`)
- **Issue:** `#1969`
- **Branch:** `antigravity/fix-1969-web-survey-callouts-guards`
- **Scope:** Strictly `apps/web/src/survey-callouts/{boot.ts,boot.test.ts}` + this session log.

## Summary of Changes
1. **`apps/web/src/survey-callouts/boot.ts`**:
   - Added `isFinitePos()`, `isFiniteLook()`, and `safeRun()` helpers.
   - Guarded `shouldIgnoreSurveyCalloutsHotkey()` against nullish `e`, `doc`, or `doc.documentElement`.
   - Guarded `sameSpot()` against degenerate `spec.circumferenceM <= 0`, non-finite coords, and `ds*ds + du*du` float64 overflow via `Math.hypot(ds, du) <= DEDUPE_RADIUS_M`.
   - Guarded `readView()` against nullish `out`, `src.pos`, or `src.look`.
   - Guarded `offAtlas` (`Array.isArray(m?.snapshot?.entries)`), `offRing` (`!next` / optional `next.spec`), and `offSurvey` (degenerate `spec.radiusM <= 0` / `spec.circumferenceM <= 0`, non-finite pose, and non-finite `hitPos` returned by `resolveSurveyCalloutPos()`).
   - Isolated every teardown step inside `stop()` (`offSurvey`, `offAtlas`, `offRing`, `removeEventListener`, dataset cleanup, `dispatch(false)`) via `safeRun()` so a throwing disposer never leaves listeners or dataset flags leaked.
2. **`apps/web/src/survey-callouts/boot.test.ts`**:
   - Added regression tests for nullish hotkey args, `NaN` pose & null `out` in `readView`, malformed `atlas`/`ring` messages, degenerate `spec`, and throwing `offSurvey`/`offAtlas` teardown isolation in `stop()`.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web run typecheck`: PASS (browser + node)
- `biome check apps/web/src/survey-callouts`: PASS (`2` files, `0` issues)
- `pnpm --filter @arcward/web run build`: PASS (`vite build`)
- `pnpm --filter @arcward/web exec vitest run --project node src/survey-callouts/boot.test.ts`: **1/1 file, 2/2 tests PASS**.
