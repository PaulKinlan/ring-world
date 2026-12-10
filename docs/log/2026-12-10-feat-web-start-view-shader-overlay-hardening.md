# 2026-12-10 — Web Shader Debug Overlay & Start-View Integration Hardening

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Branch:** `antigravity/feat-web-start-view-shader-overlay-hardening`
- **Scope:**
  - `apps/web/src/integration/shader-debug-overlay.ts`
  - `apps/web/src/integration/shader-debug-overlay.test.ts`
  - `apps/web/src/integration/start-view-client.ts`
  - `apps/web/src/integration/start-view-worker.ts`
  - `apps/web/src/integration/start-view.ts`
  - `apps/web/src/integration/start-view-search.ts`
  - `apps/web/src/integration/start-view.test.ts`

## What Changed

1. **`shader-debug-overlay.ts`**
   - Hardened `formatDistanceM`, `formatProbeReadout`, and `buildGpuBudgetRows` against nullish/non-iterable payloads, non-`Map` inputs, negative `p50`, and `-0` formatting artifacts.
   - Hardened `shouldIgnoreShaderDebugKey` with nullish event guards, IME `keyCode === 229`, full `composedPath()` traversal inside `try/catch`, and guarded modal queries while intentionally preserving Clean View (`aw-clean`) functionality.
   - Added `safeOpts` (`0` raw `opts.` leaks), headless `document`/`parent` guards, `100dvw` + `box-sizing: border-box`, guarded `getBoundingClientRect` / `window.innerWidth`, `!Array.isArray(records)` + nullish record filtering in the telemetry sink, and `try/catch` isolation around `app.render?.send`, `app.render?.on`, `app.hub?.addSink`, and DOM/window listeners.
2. **`start-view-client.ts` & `start-view-worker.ts`**
   - Normalized `opts` via `safeOpts` (`0` raw `opts.` leaks) in `findStartPlace` and isolated `obs.event` calls.
   - Validated worker responses with `!Array.isArray` + `Object.hasOwn` and structural `StartView` validation (`isValidStartView`) so malformed `{ ok: true, view: null }` payloads fall back cleanly instead of throwing.
   - Isolated every cleanup step (`removeEventListener`, `signal.removeEventListener`, `worker.terminate`) in per-step `try/catch` so throwing listener teardown never leaks the worker.
   - Guarded `startStartViewWorker` against nullish scope/request payloads via `Object.hasOwn` and isolated `scope.postMessage`.
3. **`start-view.ts` & `start-view-search.ts`**
   - Upgraded `safeWrappedAbsS` to exact modular doubling (`addModFinite`) with zero intermediate overflow even for extreme `ts0 = 1e305+` and huge `circumferenceM`; reused it inside `findFeatureLandingSteps` (replacing raw `absS`) and reused shared `yieldToPage` (fixing `ch.port2` leak in `start-view.ts`).
   - Hardened `signedRingDeltaS` against non-finite inputs, `circumferenceM <= 0`, extreme `toS - fromS` overflow, and `-0`.
   - Guarded `facingAngleDiffRad`, `needsSectorLanding`, `findFeatureLandingSteps`, `sectorFeaturesFromPool`, `createSectorFeatureWorkerPool` (per-step `dispose` isolation + fallback on constructor/postMessage failure), `findSectorLandingPlace` (`safeOpts`, nullish `sectorList`, isolated `obs.event`), `collectOverlooksSteps` (`safeOpts`), `applyStartView`, and `findStartPlaceOnMain`.

## Verification
- `biome check` on touched files: **0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`shader-debug-overlay`, `start-view`, `start-view-overlooks`, `bundle-diet`): **PASS**
- `pnpm --filter @arcward/web build`: **PASS**
