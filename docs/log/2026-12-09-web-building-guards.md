# 2026-12-09 — Hardening `apps/web/src/building` (`audio`, `store`, `boot`, `render-bridge`)

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Audited and hardened `apps/web/src/building/{audio,store,boot,render-bridge}.ts` alongside their Node Vitest regression suites (`boot.test.ts`, `render-bridge.test.ts`), touching only files inside `apps/web/src/building/` and this log file (`0` edits to `packages/core`, `workers/render.ts`, `packages/*/src/index.ts`, or `pnpm-lock.yaml`).

- **`apps/web/src/building/audio.ts`**:
  - Migrated live accessibility syncing onto `subscribeAudioA11yPreferences` and `AUDIO_CAPTIONS_CUE_EVENT` from `../audio/a11y-bridge.ts`, removing the static `@arcward/ui` runtime import (eliminating Vite `[INEFFECTIVE_DYNAMIC_IMPORT]` pressure) and ensuring initial `AUDIO_A11Y_SETTINGS_EVENT` replays as well as live `AUDIO_A11Y_CHANGE_EVENT` updates apply to `monoAudio` and `effectsGain`.
  - Guarded `computeBuildingPartPan` and `computeBuildingAcoustics` against non-positive/non-finite `circumferenceM` and non-finite `part.pos`/`viewPos` coordinates; isolated `dispatchDocEvent`, `createAudio`, `handle.*`, `sync`/`onPlace`/`onRemove`, and post-`stop()` callbacks (`resumeAfterSwap = false; hasParts = false; a11ySub.stop()`).
- **`apps/web/src/building/store.ts`**:
  - Added strict array/object rejection (`Array.isArray`), bounded `ringKey` normalization, safe `ts0` magnitude bounds in `sanitizePart`, and caller-mutation isolation in `createMemoryBuildingStore` & `createBrowserBuildingStore` (`sanitizeBuildingRecord` on `save` & `load` so mutating caller arrays/positions after `save()` cannot corrupt stored ring records).
- **`apps/web/src/building/boot.ts`**:
  - Fixed `doc.querySelector?.('.aw-ui.aw-clean') !== null` (`undefined !== null === true`) hotkey lockout bug on minimal documents lacking `querySelector`.
  - Validated `BuildingActionDetail` (`isValidBuildingPartKind` own-property check against `BUILDING_PART_KIND_ID`, finite `deltaDeg`, boolean `snapEnabled`), `circumferenceM > 0`, finite `readLivePosAndYaw` coordinates, and cleared `lastHud = null` on `stop()`.
  - Wrapped `obs.event`, `emitEvent`, `store.load`/`store.save`, `audioBridge.*`, `app.readCurrentView`/`readLiveView`, and `opts.onRenderSync` in clean error boundaries.
- **`apps/web/src/building/render-bridge.ts`**:
  - Made `bindPort` idempotent (`if (activePort === port) return;`), added strict `isValidBatchPayload` array-length/integer validation before updating `latestState` or invoking `BuildingPass.setBuildingBatch`, and clamped transfer slice length across all 12 SoA buffers in `createBuildingRenderSender`.
- **Tests (`apps/web/src/building/{boot,render-bridge}.test.ts`)**:
  - Added Node Vitest coverage for stub-document `Shift+B`, `AUDIO_A11Y_SETTINGS_EVENT` replay, caller-mutated save isolation, tampered action rejection (`__proto__`), throwing DOM/storage/render mocks, idempotent port re-binds, invalid batch rejection, and device-recovery `onPasses` replay.

## Verification

- `pnpm exec biome check apps/web/src/building/ docs/log/2026-12-09-web-building-guards.md`
- `pnpm --filter @arcward/web exec vitest run --project node src/building/boot.test.ts src/building/render-bridge.test.ts`
- `pnpm --filter @arcward/web exec vitest run --project node`
- `node tools/check/src/cli.ts`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
