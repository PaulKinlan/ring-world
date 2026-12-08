# 2026-12-08 — Synchronous early `atlas` listener in `app-atlas-store` flag (#576)

- **Agent:** Antigravity `gemini-pro-next` (`player-controller`)
- **Branch:** `antigravity/fix-576-atlas-early-handler` (off `origin/main` `422ec69`)
- **Issue:** `Closes #576`

## Root cause

`apps/web/src/flags/app-atlas-store.ts` kicked off `import('../atlas-store/boot.ts')` before
calling `attachAtlasStore(app)` (which subscribes via `sim.on('atlas', ...)`). When the sim
worker emitted its initial `atlas` snapshot before the dynamic chunk settled, `Channel.#onMessage`
logged `Error: no handler for 'atlas'` and dropped that initial snapshot.

## Changes (4 code/test files + log)

- [apps/web/src/flags/app-atlas-store.ts](../../apps/web/src/flags/app-atlas-store.ts):
  returns early when `!app.spec || !app.sim`; registers a tiny synchronous `app.sim.on('atlas', ...)`
  listener before triggering `import('../atlas-store/boot.ts')`, storing the latest pre-import
  snapshot per `ringKey` in a local `Map` (keeping `atlas-store/boot.ts` lazy-loaded with zero
  extra eager runtime imports). Once the chunk loads, copies `pending`, releases the temporary
  listener synchronously in the same microtask turn right before invoking `attachAtlasStore(app, ...)`
  (and releases cleanly on synchronous teardown or dynamic import rejection).
- [apps/web/src/atlas-store/boot.ts](../../apps/web/src/atlas-store/boot.ts) &
  [apps/web/src/atlas-store/index.ts](../../apps/web/src/atlas-store/index.ts):
  added optional `initialSnapshot` on `BindAtlasOptions` (seeding `earlySnapshot` only when
  `ringKey === activeRingKey`, reusing the existing `deliver()` logic so stored or rejected
  records are never overwritten) and optional `AttachAtlasStoreOptions` (`initialSnapshot` /
  `initialSnapshots`) on `attachAtlasStore()`.
- [apps/web/src/flags/app-atlas-store.test.ts](../../apps/web/src/flags/app-atlas-store.test.ts):
  3 Node regressions using a real `MessageChannel` `Channel` verifying (1) zero transport
  `onError` callbacks when sim sends `atlas` immediately after synchronous `flag.apply(app)`,
  (2) immediate unsubscribe with zero stray attachment when disposed mid-import, and (3)
  `bindAtlasChannel` `initialSnapshot` handoff for empty unrejected, populated, rejected, and
  mismatched-`ringKey` cases.

## Verification

- `pnpm exec biome check` (`4` files) — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS (lazy `atlas-store` `boot-*.js` chunk preserved).
- `pnpm --filter @arcward/web exec vitest run src/flags/app-atlas-store.test.ts` — PASS (`1/1` file, `3/3` tests).
- `0` Mac GPU touched; CI runs the full `@arcward/web` isolated + copy browser suite (including `src/atlas-store/store.browser.test.ts` and `src/skeleton/skeleton.browser.test.ts`).
