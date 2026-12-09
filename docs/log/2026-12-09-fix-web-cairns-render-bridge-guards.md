# 2026-12-09 — Harden `apps/web/src/cairns/` render-bridge & `boot.ts` hotkey/lifecycle guards

- **Agent:** `render-taa` (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-web-cairns-render-bridge-guards` (branched from `origin/main@c80ebb08`)
- **Scope:** Defensive runtime guards and regression unit tests in `apps/web/src/cairns/render-bridge.ts`, `apps/web/src/cairns/boot.ts`, `apps/web/src/cairns/render-bridge.test.ts`, and `apps/web/src/cairns/boot.test.ts`. Preserved `apps/web/src/cairns/permalink.ts`, `apps/web/src/flags/`, `workers/render.ts`, `packages/core`, lockfile, and workflows untouched.

## What was done

1. **`apps/web/src/cairns/render-bridge.ts`:**
   - Added `-0` -> `+0` normalization (`zeroNorm`) across clamped/sanitized numbers in `clampFinite` and `pos.{ts0,s,u,h}`.
   - Enforced `!Array.isArray(...)` and `Object.hasOwn` checks in `sanitizeSignalCairnItem` (`raw` and `posRaw`), `isSignalCairnsPortMessage`, and `onPortMessage`.
   - Added `safeRingKey(spec)` rejecting null/array/throwing ring specs and clearing active takers cleanly.
   - Deduped `bindPort(port)` (`if (activePort === port) return;`), isolated `removeEventListener` / `close` / `addEventListener` / `start` in `try/catch`, and guarded `Array.isArray(passes)` + null takers in `onPasses`.

2. **`apps/web/src/cairns/boot.ts`:**
   - Normalized `-0` -> `+0` in `clamp01`.
   - Hardened `shouldIgnoreCairnHotkey`: added `e.isComposing`, Shadow DOM target inspection via `e.composedPath()[0]` alongside `e.target` and `doc?.activeElement`, and separate `dialog[open]` + `[aria-modal="true"]:not([hidden])` checks wrapped in `try/catch` (keeping exact-selector compatibility with simple `querySelector` stubs such as `src/flags/signal-cairns.test.ts`).
   - Rejected array/non-object `detail` payloads in `onAction` and `onA11ySettings`.
   - Isolated every cleanup step in `stop()` (`offView`, `offRingChange`, `motionQuery.removeEventListener`, DOM/window `removeEventListener`, `renderSender.clear`, owned `renderSender.close`, inactive panel dispatch, and `store.flush()` / owned `store.dispose()`) inside `safeCall` / `.catch(() => {})` so an earlier throw cannot strand teardown.

3. **Regression unit tests:**
   - `apps/web/src/cairns/render-bridge.test.ts`: array rejections, `-0` normalization, `bindPort` same-port dedupe (`addEventListener` called once), array `MessagePort` payloads ignored, non-array `passes` / throwing-spec isolation.
   - `apps/web/src/cairns/boot.test.ts`: `shouldIgnoreCairnHotkey` (`isComposing`, Shadow DOM `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`), plus `stop()` throwing `offView` / `offRingChange` / `renderSender.clear` / owned `renderPort.postMessage` still closing owned `renderPort`, dispatching `active: false`, and flushing `store` once.

## Checks & measurements

- `pnpm exec biome check apps/web/src/cairns/boot.ts apps/web/src/cairns/boot.test.ts apps/web/src/cairns/render-bridge.ts apps/web/src/cairns/render-bridge.test.ts`: PASS (`Checked 4 files in 35ms`)
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run src/cairns src/flags/signal-cairns.test.ts --project node`: PASS (`4/4` files, `19/19` tests)
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`122/122` files, `587/587` tests)
- `pnpm --filter @arcward/web build`: PASS (`✓ built in 764ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
