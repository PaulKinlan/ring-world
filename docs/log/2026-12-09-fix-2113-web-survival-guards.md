# 2026-12-09 — Fix #2113: Harden `apps/web/src/survival/{boot,audio}.ts`

**Agent:** antigravity previous model (`@water-border`)  
**Issue:** #2113  
**Branch:** `antigravity/fix-2113-web-survival-guards`

## Summary of changes

1. **`apps/web/src/survival/boot.ts`**
   - Fixed `shouldIgnoreSurvivalHotkey()` stub-document bug (`doc.querySelector?.('.aw-ui.aw-clean') !== null` evaluated `undefined !== null` to `true` when `querySelector` was absent), guarded nullish `e`/`doc`, and honored `.aw-ui[hidden]`.
   - Guarded `airDensityApprox()` against missing `spec.atmosphere` and non-finite `density` / `gravityG` / `hM`.
   - Added `safeAbsS()` component-wise modulo fallback for extreme finite `pos.ts0` passed to `lightAtInto()` (preserving exact fast path on normal coords) and switched shelter distance comparison from `ds * ds + du * du` to overflow-safe `Math.hypot(ds, du)`.
   - Sanitized `opts.waterLevelM`, isolated `opts.getGroundHeightM()`, `audioBridge?.sync()`, `doc.dispatchEvent()`, `ringKey()`, and every `stop()` teardown step via `safeCall()`, and guarded nullish `next` in `onRingChange()`.
2. **`apps/web/src/survival/audio.ts`**
   - Fixed backward clock jump lockout in `fireCue()` (`elapsed >= 0 && elapsed < cooldown`) so clock rewinds never silence survival cues.
   - Wrapped `opts.createAudio()` in `try/catch` so a transient init failure resets `audioStarted = false` instead of wedging audio permanently.
   - Wrapped `AudioContext.resume()` / `close()` and `created.ready` with `Promise.resolve(...)` inside `try/catch`, guarded nullish `input` in `sync()`, isolated `handle.*` / `dispatchDocEvent()` throws (falling back to caption emission when `triggerCue` throws), and isolated every `stop()` teardown step.
3. **Tests**
   - Added regression tests in `apps/web/src/survival/boot.test.ts` and `apps/web/src/survival/audio.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/web exec biome check src/survival`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/survival/boot.test.ts src/survival/audio.test.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
