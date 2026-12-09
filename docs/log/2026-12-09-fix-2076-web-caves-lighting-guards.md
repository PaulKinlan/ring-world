# 2026-12-09 — Fix #2076: Web Caves-Lighting Hotkey, Interval, Seams & Render-Bridge Guards

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #2076
- **Branch:** `antigravity/fix-2076-web-caves-lighting-guards`

## Summary of Changes

Strictly scoped to `apps/web/src/caves-lighting/{boot.ts,render-bridge.ts,boot.test.ts}`:

1. **`apps/web/src/caves-lighting/boot.ts`**
   - Fixed `shouldIgnoreCavesHotkey()` evaluating `doc.querySelector?.('.aw-ui.aw-clean') !== null` to `true` (`undefined !== null`) on stub `Document` objects lacking `querySelector`, guarded nullish `e`/`doc`, and added `.aw-ui[hidden]` suppression.
   - Sanitized `opts.intervalMs` via `sanitizeIntervalMs()` (preserving `0` for deterministic tests, falling back to `CAVES_LIGHTING_POLL_MS` on `NaN`/`Infinity`/negative, and clamping positive finite intervals into `[16, 60_000]`).
   - Guarded `evalGroundH()`, `refreshShafts()`, and `sampleNow()` against throwing/non-finite `getGroundHeightM()`, degenerate `spec.circumferenceM <= 0`, and throwing worldgen helpers (`sharedMainRingContext`, `heightAt`, `caveEntrancesNear`, `caveSampleInto`).
   - Guarded `onRingChange()` against missing `next?.spec`, sanitized `colorRgb` and extreme `pos.ts0` overflow (`safeAbsSM`) in `placeLampAtPlayer()` / `toShaftItem()`, isolated `opts.onRenderState?.()` and `ringKey()` inside `emitState()`, and isolated every teardown step in `stop()`.
2. **`apps/web/src/caves-lighting/render-bridge.ts`**
   - Added `if (activePort === port) return;` in `bindPort()` to prevent duplicate `'message'` listener registration when re-binding the same port.
   - Validated `Array.isArray(state.shafts)` / `Array.isArray(state.pointLights)` and object `state.headlamp` in `onPortMessage()`, and guarded `ringKey()` throws in `onRing()` / `onPasses()`.
3. **Tests**
   - Expanded `apps/web/src/caves-lighting/boot.test.ts` with regression coverage for all guards above.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm exec biome check apps/web/src/caves-lighting`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/caves-lighting/boot.test.ts`: PASS
