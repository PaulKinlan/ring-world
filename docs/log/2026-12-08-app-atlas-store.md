# 2026-12-08 — app-atlas-store (#460): browser-local IndexedDB atlas persistence

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#460` (`[app-atlas-store] Keep the atlas between visits`, spec `docs/tasks/app-atlas-store.md`, M1.6 wave 6)
Branch: `antigravity/feat-460-app-atlas-store` (off `origin/main` `967009b`)

## Status

Staged as a **draft** pull request while upstream additive dependency `#456` (`contract-explore`, `PR #466`, `66597b3`) is in flight. Once `#456` lands on `main`, merge `origin/main`, delete `apps/web/src/atlas-store/contract-mirror.ts`, import the contract types and `MainToSim`/`SimToMain` `loadAtlas`/`atlas` variants directly from `@arcward/core` (removing the localized channel cast in `boot.ts`), verify CI, and mark Ready for Review. End-to-end reload persistence on a deployed preview with `?flags=sim-atlas,app-atlas-store` also awaits Wave 7 `sim-atlas`.

## Changes

Strictly new files under `apps/web/src/atlas-store/**`, the auto-discovered flag file `apps/web/src/flags/app-atlas-store.ts` (per `docs/ops/skeleton.md`), and this log — zero edits to existing files and zero `packages/core` or network touches:

- `apps/web/src/atlas-store/contract-mirror.ts`: temporary local mirror matching `docs/tasks/contract-explore.md` and `PR #466` (`66597b3`) wire shapes (`ATLAS_VERSION = 1`, `FEATURE_KIND_IDS` `peak: 0 .. waterfall: 6`, `FeatureRef`, `Waypoint`, `AtlasEntry`, `AtlasSnapshot`, `loadAtlas: { snapshot }`, `atlas: { snapshot }`).
- `apps/web/src/atlas-store/validate.ts`: `validateAtlasRecord` (envelope version + strict structural check over `entries` and `waypoints`, looping in chunks of `2,000` and yielding a macrotask whenever a slice reaches `8 ms` so 10,000+ entries never block the main thread past the `50 ms` task budget) and `readRingSummary`.
- `apps/web/src/atlas-store/store.ts`: `createAtlasStore(opts?)` returning `{ load, save, rings, flush, dispose }` over IndexedDB database `'arcward-atlas'` (version `1`, object store `'rings'`, `keyPath: 'ringKey'`). Coalesces rapid `save()` calls per ring key to at most one `readwrite` transaction every `5,000 ms` (default) and begins the transaction synchronously on `pagehide` when the handle is already open. Leaves unknown-version and corrupt records untouched in IndexedDB, omits them from both `load()` and `rings()`, and emits `obs.event('atlas.store.rejected', { reason, foundVersion? })` with zero ring keys, coordinates, labels, or entry counts. Handles missing, throwing, blocked, or erroring IndexedDB and failed write transactions silently without throwing or rejecting so the game runs cleanly with an in-visit atlas only.
- `apps/web/src/atlas-store/boot.ts`: `bindAtlasChannel` and `attachAtlasStore` — keyed by `ringKey(app.spec)` after `setRing` (`app.started`), subscribes to `atlas` messages before posting `loadAtlas` (including `null`), avoids overwriting a rejected existing record when sim echoes an empty initial snapshot after `loadAtlas(null)` (resuming normal writes once a non-empty snapshot arrives), ignores snapshots for non-active ring keys, and flushes queued writes before closing on teardown.
- `apps/web/src/atlas-store/index.ts`: module barrel exports.
- `apps/web/src/flags/app-atlas-store.ts`: `?flags=app-atlas-store` `FeatureFlag` keeping `../atlas-store/boot.ts` behind a dynamic `import()` (builds to a separate `boot-*.js` chunk, `6.02 kB` / `2.27 kB` gzip).
- `apps/web/src/atlas-store/store.browser.test.ts`: real browser IndexedDB tests (fresh DB per test deleted in `afterEach`) covering debounce coalescing + synchronous `pagehide` flush + cross-instance round trip, per-ring isolation + `rings()`, corrupt/unknown-version rejection left intact in IndexedDB + privacy-safe `atlas.store.rejected` telemetry, unavailable/throwing/erroring IndexedDB graceful boot, `bindAtlasChannel` boot wiring + empty-echo protection for rejected records, 10,000-entry load timing, and zero `fetch`/`sendBeacon` calls.

## Verification

- `pnpm exec biome check apps/web/src/atlas-store apps/web/src/flags/app-atlas-store.ts` — PASS (`7` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web build` — PASS.
- `pnpm --filter @arcward/web exec vitest run src/atlas-store/store.browser.test.ts` (`chromium-isolated`) — PASS (`1/1` file, `6/6` tests, `212 ms`).
  - Measured 10,000-entry load (IndexedDB read + full shape validation): **`7.90 ms`** (budget: `< 50 ms`; CI ceiling: `500 ms` per `AGENTS.md` rule 9).
- `pnpm --filter @arcward/web exec vitest run --config vitest.copy.config.ts src/atlas-store/store.browser.test.ts` (`chromium` copy fallback) — PASS (`1/1` file, `6/6` tests, `216 ms`; 10,000-entry load **`8.40 ms`**).
- `pnpm --filter @arcward/web exec vitest run src/skeleton/skeleton.browser.test.ts` — PASS (`1/1` file, `10/10` tests, `17.25 s`, prior to the `rings()` full-validation tightening in `store.ts`; verifies `?flags=app-atlas-store` discovery cleanly without affecting defaults).
