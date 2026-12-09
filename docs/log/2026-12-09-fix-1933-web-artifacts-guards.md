# 2026-12-09 — Harden `apps/web/src/artifacts/` chime a11y bridge, store flush serialization & non-finite guards (`#1933`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `m2-audio`)
- **Issue:** `#1933`
- **Branch:** `antigravity/fix-1933-web-artifacts-guards`

## What changed

1. **`apps/web/src/artifacts/boot.ts`**
   - Wired `subscribeAudioA11yPreferences` (`apps/web/src/audio/a11y-bridge.ts`) into `attachPhysicalArtifacts()` so `ChimeAudioHandle` hydrates and responds live to `?flags=a11y-settings` (`setVolume(0.7 * ambienceGain)` and `setParams({ mono: monoAudio })` instead of hardcoded `mono: false`), unsubscribing cleanly on `stop()`.
   - Sanitized `top.pan` and `top.gain` before dispatching `AUDIO_SOUNDSCAPE_CUE_EVENT` and calling `chimeAudio.setParams(...)`.
   - Validated finite `RingPos` and `look` angles across `readView()`, `currentPose()`, `offView`, `initialSpawnAnchor`, `initialView`, and `onRingChange()`, guarded `horizontalDistSq()` and speed estimation against degenerate `circumferenceM <= 0`, and guarded `onRingChange` against missing `next.spec`.
   - Added `doc.activeElement` check to `shouldIgnoreArtifactHotkey()` so `KeyY` does not fire while an editable element holds focus.
   - Separated invalid chime scale (`REJECT_MESSAGES['invalid-scale']`) vs invalid chime material (`REJECT_MESSAGES['invalid-material']`) errors in `place-chime`.
   - Wrapped `featureSourceFactory` invocation in `try/catch` (matching `waterFactory`) and tightened `loadRing()`'s `earlyOps` deduplication to compare position and payload so a distinct pre-load placement at `simTimeS === 0` (`seq === 1`) is never dropped.

2. **`apps/web/src/artifacts/store.ts`**
   - Serialized concurrent `flush()` calls via `inFlightFlush` + a `while (pending.size > 0)` drain loop so `stop()`'s `store.flush().finally(() => store.dispose())` awaits active OPFS/IDB writes instead of closing `openDb` mid-transaction, and concurrent saves never race on OPFS `createWritable()`.
   - Wrapped `db.close()` calls in `safeCloseDb()` (`try/catch`) and guarded `load()` against non-finite or non-positive `circumferenceM`.

3. **Tests**
   - Added dedicated `apps/web/src/artifacts/boot.test.ts` covering live `a11y-settings` chime audio integration + teardown, `doc.activeElement` hotkey guard, distinct scale vs material rejection errors, throwing `featureSourceFactory`, non-finite view/ring guards, and pre-load `simTimeS === 0` early-placement preservation.
   - Extended `apps/web/src/artifacts/store.test.ts` with serialized concurrent `flush()` / empty-pending `flush()` / degenerate `circumferenceM` regression coverage.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check apps/web/src/artifacts`: PASS (`5` files, `0` issues)
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- Node Vitest (`src/artifacts/boot.test.ts`, `src/artifacts/store.test.ts`, `src/flags/physical-artifacts.test.ts`): **3/3 files, 11/11 tests PASS**
- Chromium isolated Vitest (`src/flags/physical-artifacts.browser.test.ts`): **1/1 file, 3/3 tests PASS**
