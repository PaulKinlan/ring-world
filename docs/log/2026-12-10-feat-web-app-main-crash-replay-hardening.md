# 2026-12-10 — Core `@arcward/web` App Shell, Crash-Replay & A11y-Settings Hardening

- **Tool / model:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-web-app-main-crash-replay-hardening`
- **Scope (`100%` disjoint):** `apps/web/src/app.ts`, `apps/web/src/app.test.ts`, `apps/web/src/crash-replay/{boot,boot.test}.ts`, `apps/web/src/a11y-settings/{boot,boot.test}.ts`

## What changed

1. **`apps/web/src/app.ts`:**
   - Isolated every subscriber inside `updateBackingSize` (`qualityListeners`) and `updateRing` (`ringListeners`) via `[...listeners]` snapshot + `try/catch` (`obs.error`) so one throwing listener never blocks remaining subscribers or aborts ring swaps/quality switches.
   - Wrapped all `history.replaceState` calls in `safeReplaceState(hist, url)` so sandboxed iframes or Safari rate-limit `SecurityError` DOMExceptions never crash `startApp`, `setQuality`, `updateRing`, or URL sync.
   - Capped `opts.genWorkers` to `[1, 16]` (preventing unbounded worker spawning), clamped finite `opts.urlSyncMs` to `[0, 3_600_000]` (preventing `NaN` 0 ms floods and 32-bit timer overflow), and added overflow-safe `safeAppDeltaS` (`TILE_BASE_M`, finite at `ts0 = 1e305`) inside `isSwapSnapshotPending`.
   - Hardened `setQuality` (rejects invalid runtime quality strings), `updateRing` (nullish/array guard), `onQualityChange`/`onRingChange` (non-function guard), `readAddress` (non-string `pathname`/`search`, non-function `random`), `show` (nullish `el`), and `watchSize` (safe fallback when `ResizeObserver` is unavailable or `observe`/`disconnect` throws).

2. **`apps/web/src/crash-replay/boot.ts`:**
   - Clamped `refreshMs` to `[250, 3_600_000]` (preventing 32-bit `setInterval` wrap), tightened `safeOpts` with `!Array.isArray(opts)`, paused periodic snapshot refreshes when `doc.visibilityState === 'hidden'`, upgraded `onKeyDown` to walk the full `composedPath()` and check `[aria-modal="true"]:not([hidden])` (with `try/catch` around `hasOpenModalDialog`), and split `.aw-ui.aw-clean`/`.aw-clean` into separate `querySelector` calls.

3. **`apps/web/src/a11y-settings/boot.ts`:**
   - Added UTF-8 byte-length cap (`utf8ByteLength(raw) <= MAX_A11Y_PREFERENCES_BYTES`) before `JSON.parse` in `parsePreferencesRawWithOverride`, tightened `safeOpts` with `!Array.isArray(opts)`, and guarded throwing `StorageEvent` getters inside `onStorage`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/app.ts apps/web/src/app.test.ts apps/web/src/crash-replay/ apps/web/src/a11y-settings/`: PASS (0 issues)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/app.test.ts src/crash-replay/ src/a11y-settings/ src/skeleton/bundle-diet.test.ts`: PASS
- `./node_modules/.bin/vite build apps/web`: PASS
