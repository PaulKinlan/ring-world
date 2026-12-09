# 2026-12-09 — `#1099` PR 2/2 (`apps/web` Lazy `?flags=craft` Web Audio Bridge)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`, `@render-trees`)
- **Issue:** `Closes #1099`, `Refs #331` (M2 Craft progression, decision `2026-12-08-flying-craft-in-m2`)
- **Branch:** `antigravity/feat-1099-craft-audio-web`
- **Scope:** Strictly `apps/web/src/craft/{audio,audio.test}.ts` + lazy dynamic import inside `apps/web/src/flags/craft.ts` + session log. Zero `packages/core` or `pnpm-lock.yaml` edits; strictly gated behind `?flags=craft` (OFF by default, `0` bytes / `0` worklet nodes on default pages).

## What was implemented

1. **Lazy Web Audio craft bridge (`apps/web/src/craft/audio.ts`):**
   - `attachCraftAudio(app, opts?)`: binds `createCraftAudioController()` from `@arcward/audio` to `subscribeCraftTelemetry(app, ...)` from `apps/web/src/craft/bridge.ts`.
   - Registers passive `pointerdown` and `keydown` listeners to call `ctrl.unlock()` strictly on first user gesture (`25-audio.md`), removing both listeners immediately after unlock or on `stop()`.
   - Resets craft audio cleanly to silent idle (`tier: 'none', mounted: false, speedMps: 0, boostActive: false`) on `app.onRingChange`.
   - Idempotent `stop()` removes gesture/telemetry/ring listeners and disposes the controller cleanly.
2. **Lazy flag wiring (`apps/web/src/flags/craft.ts`):**
   - Dynamically imports `../craft/audio.ts` inside `flag.apply(app)` only when `?flags=craft` is active (code-splits into a standalone `0.71 kB` / `0.44 kB gzip` chunk — `0` bytes loaded on default pages) and guards async teardown via `stopped`.
3. **Unit tests (`apps/web/src/craft/audio.test.ts`):**
   - Verified TDD red before implementation, then green covering first-gesture unlock & listener cleanup, `CraftTelemetry` streaming, ring-switch silence reset, early-stop gesture removal, and idempotent disposal.

## Verification & Measurements

- **TDD Red:** `pnpm --filter @arcward/web exec vitest run --project node src/craft/audio.test.ts` failed cleanly before implementation.
- **Node tests (`@arcward/web`):** `src/craft/` `2/2` files, `4/4` tests PASS (`craft.test.ts` `2/2`, `audio.test.ts` `2/2`).
- **Chromium `chromium-isolated`:** `apps/web/src/flags/craft.browser.test.ts` `1/1` file, `2/2` tests PASS (`3.61 s`).
- **Static & build:** `pnpm biome check apps/web/src/craft apps/web/src/flags/craft.ts` (`6` files, `0` errors, `0` warnings), `node tools/check/src/cli.ts` PASS, `pnpm --filter @arcward/web typecheck` PASS, `pnpm --filter @arcward/web build` PASS (`473` modules, `526 ms`; lazy `audio-*.js` chunk `0.71 kB` / `0.44 kB gzip`).
