# 2026-12-08 — app-atlas-store (#460): browser-local IndexedDB atlas persistence

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#460` (`[app-atlas-store] Keep the atlas between visits`, spec `docs/tasks/app-atlas-store.md`, M1.6 wave 6)
Branch: `antigravity/feat-460-app-atlas-store` (off `origin/main` `967009b`)

## Status

Merged `contract-explore` (`#456`, `PR #466`, `7014306`) cleanly with zero conflicts, deleted `apps/web/src/atlas-store/contract-mirror.ts`, removed the temporary channel cast in `boot.ts`, and wired all types and `MainToSim` / `SimToMain` `loadAtlas` / `atlas` handlers directly against `@arcward/core` (`7` strictly new files, zero edits to existing files). Ready for review. End-to-end reload persistence on a deployed preview with `?flags=sim-atlas,app-atlas-store` awaits Wave 7 `sim-atlas`.

## Changes

Strictly new files under `apps/web/src/atlas-store/**`, the auto-discovered flag file `apps/web/src/flags/app-atlas-store.ts` (per `docs/ops/skeleton.md`), and this log — zero edits to existing files and zero `packages/core` or network touches:

- Imports `ATLAS_VERSION`, `AtlasEntry`, `AtlasSnapshot`, `FEATURE_KIND_IDS`, `FeatureKind`, `FeatureRef`, `Waypoint`, and the typed `MainToSim` / `SimToMain` `loadAtlas` / `atlas` messages directly from `@arcward/core` (temporary `contract-mirror.ts` removed after `7014306`).
- `apps/web/src/atlas-store/validate.ts`: `validateAtlasRecord` (envelope version + strict structural check over `entries` and `waypoints`, looping in chunks of `2,000` and yielding a macrotask whenever a slice reaches `8 ms` so 10,000+ entries never block the main thread past the `50 ms` task budget) and `readRingSummary`.
- `apps/web/src/atlas-store/store.ts`: `createAtlasStore(opts?)` returning `{ load, save, rings, flush, dispose }` over IndexedDB database `'arcward-atlas'` (version `1`, object store `'rings'`, `keyPath: 'ringKey'`). Coalesces rapid `save()` calls per ring key to at most one `readwrite` transaction every `5,000 ms` (default) and begins the transaction synchronously on `pagehide` when the handle is already open. Leaves unknown-version and corrupt records untouched in IndexedDB, omits them from both `load()` and `rings()`, and emits `obs.event('atlas.store.rejected', { reason, foundVersion? })` with zero ring keys, coordinates, labels, or entry counts. Handles missing, throwing, blocked, or erroring IndexedDB and failed write transactions silently without throwing or rejecting so the game runs cleanly with an in-visit atlas only.
- `apps/web/src/atlas-store/boot.ts`: `bindAtlasChannel` and `attachAtlasStore` — keyed by `ringKey(app.spec)` after `setRing` (`app.started`), subscribes to `atlas` messages before posting `loadAtlas` (including `null`), avoids overwriting a rejected existing record when sim echoes an empty initial snapshot after `loadAtlas(null)` (resuming normal writes once a non-empty snapshot arrives), ignores snapshots for non-active ring keys, and flushes queued writes before closing on teardown.
- `apps/web/src/atlas-store/index.ts`: module barrel exports.
- `apps/web/src/flags/app-atlas-store.ts`: `?flags=app-atlas-store` `FeatureFlag` keeping `../atlas-store/boot.ts` behind a dynamic `import()` (builds to a separate `boot-*.js` chunk, `6.09 kB` / `2.29 kB` gzip).
- `apps/web/src/atlas-store/store.browser.test.ts`: real browser IndexedDB tests (fresh DB per test deleted in `afterEach`) covering debounce coalescing + synchronous `pagehide` flush + cross-instance round trip, per-ring isolation + `rings()`, corrupt/unknown-version rejection left intact in IndexedDB + privacy-safe `atlas.store.rejected` telemetry, unavailable/throwing/erroring IndexedDB graceful boot, `bindAtlasChannel` boot wiring + empty-echo protection for rejected records, 10,000-entry load timing, and zero `fetch`/`sendBeacon` calls.

## Verification

- `pnpm exec biome check apps/web/src/atlas-store apps/web/src/flags/app-atlas-store.ts` — PASS (`6` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web build` — PASS (`382 ms`, lazy `boot-*.js` chunk `6.09 kB` / `2.29 kB` gzip).
- `pnpm --filter @arcward/web exec vitest run src/atlas-store/store.browser.test.ts` (`chromium-isolated`) — PASS (`1/1` file, `6/6` tests, `226 ms`).
  - Measured 10,000-entry load (IndexedDB read + full shape validation): **`8.22 ms`** (budget: `< 50 ms`; CI ceiling: `500 ms` per `AGENTS.md` rule 9).
- `pnpm --filter @arcward/web exec vitest run --config vitest.copy.config.ts src/atlas-store/store.browser.test.ts` (`chromium` copy fallback) — PASS (`1/1` file, `6/6` tests, `212 ms`; 10,000-entry load **`8.70 ms`**).
- `pnpm --filter @arcward/web exec vitest run src/skeleton/skeleton.browser.test.ts` — PASS (`1/1` file, `10/10` tests, `17.25 s`, run on initial commit verifying `?flags=app-atlas-store` discovery cleanly without affecting defaults).

## Round 2 (Copilot review fixes)

Addressed all 3 valid round-1 Copilot review threads (`16:40:05Z`):
1. `boot.ts` (`PRRT_kwDOWKvz287BTdVC`): kept write suppression active for the entire visit (`rejectedForVisit = true`) whenever `load()` rejects an existing corrupt or unknown-version record, so `sectorsVisited: 1` or new in-visit discoveries never overwrite the preserved record.
2. `boot.ts` (`PRRT_kwDOWKvz287BTdWE`): held incoming `atlas` messages in `earlySnapshot` while `store.load()` is pending so tearing down mid-load cannot flush an initial snapshot over saved data; on restore or rejection `earlySnapshot` is dropped ahead of `loadAtlas` (sim sends its authoritative post-`loadAtlas` snapshot), and on a genuinely empty store it is queued once `load()` resolves to `null`.
3. `store.ts` (`PRRT_kwDOWKvz287BTdXP`): wrapped default `globalThis.indexedDB` getter access in `defaultIndexedDb()` (`try/catch` returning `null`) for restricted/opaque-origin contexts where reading the getter throws `SecurityError`.

Added regression coverage in `store.browser.test.ts` for all three cases. Verified (`biome check` 6/6, `@arcward/web typecheck`, `tools/check`, `vite build` `323 ms` `boot-*.js` `6.14 kB` / `2.31 kB` gzip, `store.browser.test.ts` **6/6** on both `chromium-isolated` `223 ms` / `8.16 ms` 10k load and `chromium` copy `220 ms` / `8.80 ms` 10k load).
