# 2026-12-09 — `test(web/a11y-settings): harden runtime & add boot tests` (`#1890`)

- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft` worker, `0` Mac GPU held)
- **Branch:** `antigravity/feat-web-a11y-settings-tests` (from `origin/main@8e820715`)
- **Task:** `#1890` (`Refs #1364` `?flags=a11y-settings`)

## What changed

1. **Runtime hardening (`apps/web/src/a11y-settings/boot.ts`)**:
   - Fixed `onChange` (`A11Y_SETTINGS_CHANGE_EVENT`) to ignore non-plain/array payloads (`!isPlainRecord(detail)`) and merge partial patches over active preferences (`mergePreferencesPatch`) via `@arcward/ui` `normalizeA11yPreferences`, preventing partial audio/accessibility updates (such as `{ monoAudio, effectsGain }`) from clobbering active `uiScale`, `highContrast`, `reducedMotion`, or `captionScale`.
   - Fixed `resolveInitialPreferences` (`parsePreferencesRaw`) to read `storage.getItem(A11Y_SETTINGS_STORAGE_KEY)` once safely, preserve OS `(prefers-reduced-motion: reduce)` across missing, malformed, non-object, or partial-without-`reducedMotion` storage entries, and catch throwing `matchMedia` / `getItem` / `localStorage` getters.
   - Added cross-tab `storage` listener (`onStorage`) for `arcward.a11y.v1` and `localStorage.clear()` (`key === null`), with clean teardown on `stop()`.
   - Returned shallow copies from `getPreferences()`, `broadcastActivate()`, and `onApplyPreferences` so external callers cannot mutate controller state, null-guarded `next?.spec?.name` inside `onRingChange`, null-guarded minimal `doc.documentElement` stubs, and guarded `onReady` after `stop()`.
2. **Off-GPU unit, persistence & lifecycle tests (`apps/web/src/a11y-settings/boot.test.ts`)**:
   - Verifies `?flags=a11y-settings` stays off bare `/` defaults (`SKELETON_DEFAULT_FLAGS`, `resolveSkeletonDefaultFlags`).
   - Covers missing/corrupt/non-object/partial `localStorage` fallback to OS `prefers-reduced-motion`, clamping out-of-bounds/non-finite fields, and private-mode throwing getters.
   - Covers partial `A11Y_SETTINGS_CHANGE_EVENT` patching, malformed array/primitive payload rejection, and reference-mutation isolation.
   - Verifies `READY` late-mount replay, distinct `onRingChange` activation, cross-tab `storage` synchronization + clearing, idempotent `stop()` listener/token cleanup, and Rule-9 CPU budget via `@arcward/perfkit` `measureBudget`.

## Measurements & Checks

- `pnpm biome check --write apps/web/src/a11y-settings`: `Checked 2 files in 7ms. No fixes applied.`
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run --project node src/a11y-settings src/flags/a11y-settings.test.ts src/audio/a11y-bridge.test.ts src/building/boot.test.ts`: **4/4 files (19/19 tests) passed** in `929ms`.
  - `[web-a11y-settings] onChange=0.00055 ms/event (raw=0.00055 ms, budget 0.50 ms, factor=1.00)` (Rule-9 10x CI limit: `< 5.0 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web build`: PASS (`748 modules transformed`, `✓ built in 659ms`).
