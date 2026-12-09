# 2026-12-09 — Hardening `apps/web/src/system-space` & `apps/web/src/atlas-store`

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Audited and hardened `apps/web/src/system-space/{audio,boot,render-bridge,store}.ts` and `apps/web/src/atlas-store/{boot,store}.ts` alongside their existing Node Vitest suites (`system-space/{audio,boot}.test.ts`, `atlas-store/store.test.ts`), leaving `atlas-store/store.browser.test.ts`, `packages/core`, `workers/render.ts`, `packages/*/src/index.ts`, and `pnpm-lock.yaml` completely untouched.

- **`apps/web/src/system-space/boot.ts`**:
  - Fixed `doc.querySelector?.('.aw-ui.aw-clean') !== null` (`undefined !== null === true`) hotkey lockout bug in `shouldIgnoreSystemSpaceHotkey` on minimal stub documents lacking `querySelector`.
  - Added `isFinitePos`, `dispatchDocEvent` (`CustomEvent` fallback + `try/catch`), and `safeObsEvent`; isolated `readCurrentView`, `readLiveView`, `onRenderSnapshot`, `offRingChange`, `restorePreLaunchMode`, and `audioBridge.stop()` against host listener/teardown throws.
  - Guarded `onAction` (`systemId` string check, strict `'gate' | 'jump-drive'` method check), `onRingChange` (`!next` + `ringKey`/`rimPortsForRing` catch), and `stop()` (`dialogOpen = false`, wrapped cleanup).
- **`apps/web/src/system-space/audio.ts`**:
  - Wrapped `factory`, `dispatchDocEvent`, `updateSnapshot`, `triggerEvent`, `setSeed`, `setVolume`, `unlock`, `dispose`, and post-`stop()` `a11ySub` updates in `if (stopped)` + `try/catch` boundaries; clamped `dockPan`/`pan` to `[-1, 1]` (`clampFinite`) and `intensity` to `[0, 1]`; kept live `subscribeAudioA11yPreferences` + `AUDIO_CAPTIONS_CUE_EVENT` clean.
- **`apps/web/src/system-space/store.ts`**:
  - Rejected arrays and prototype-polluting system IDs (`__proto__`, `constructor`, `prototype`), blocked CR/LF characters in persisted `address` fields, and shallow-cloned returned entries in `list()`, `find()`, and `registerRing()` so caller mutations cannot corrupt stored state.
- **`apps/web/src/system-space/render-bridge.ts`**:
  - Made `bindPort` strictly idempotent (`if (activePort === port) return;`), validated `setState` payloads (non-empty `ringKey <= 256`, non-array object `snapshot` with boolean `active`), and guarded `ringKey(...)` calls in `onRing`/`onPasses`.
- **`apps/web/src/atlas-store/{store,boot}.ts`**:
  - Wrapped `eventTarget?.addEventListener('pagehide', ...)` in `try/catch`, rejected array/oversized-`ringKey` payloads in `save()`, guarded disposed timer flush callbacks (`if (!disposed) void flush()`), and guarded `channelAtlasLink.onAtlas` against null/malformed `sim` messages.
- **Tests (`apps/web/src/system-space/{audio,boot}.test.ts`, `apps/web/src/atlas-store/store.test.ts`)**:
  - Added regression assertions for minimal stub-document `Shift+U`, prototype-ID & array rejection in `DiscoveredUniverseStore`, entry clone isolation, idempotent `bindPort` + invalid `setState` rejection, throwing DOM/factory/controller mocks, clamped `pan`/`intensity`, `atlas-store` `addEventListener` throws, and malformed sim `atlas` messages.

## Verification

- `pnpm exec biome check apps/web/src/system-space/ apps/web/src/atlas-store/ docs/log/2026-12-09-web-system-space-atlas-guards.md`
- `pnpm --filter @arcward/web exec vitest run --project node src/system-space/audio.test.ts src/system-space/boot.test.ts src/atlas-store/store.test.ts`
- `pnpm --filter @arcward/web exec vitest run --project node`
- `node tools/check/src/cli.ts`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
