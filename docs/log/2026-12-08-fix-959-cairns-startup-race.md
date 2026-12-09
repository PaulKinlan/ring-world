# 2026-12-08: Fix `signal-cairns` vs `mountUi` async startup race & live preview verification (#959)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#959` (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-959-cairns-startup-race`
- **Pull Request:** `PR #963` (`Closes #959`)

## What changed

1. **Async startup race (`SIGNAL_CAIRNS_READY_EVENT`):**
   - `packages/ui/src/panels/cairns/types.ts` & `packages/ui/src/index.ts`: added and exported `SIGNAL_CAIRNS_READY_EVENT = 'arcward:signal-cairns-ready'`.
   - `packages/ui/src/panels/cairns/panel.ts`: dispatches `SIGNAL_CAIRNS_READY_EVENT` synchronously on `document` right after attaching its `SIGNAL_CAIRNS_EVENT` listener.
   - `apps/web/src/cairns/boot.ts`: subscribes to `SIGNAL_CAIRNS_READY_EVENT` (cleaned up on `stop()`) and invokes `publish()`, ensuring late `mountUi()` receives `{ active: true }`, saved cairns, counts, and `?cairn=` arrival preview.
2. **Live `?cairn=` permalink arrival preview across `replaceState`:**
   - Diagnosed on initial Cloudflare Preview (`https://c1c52b96-arcward.kinlan-test.workers.dev`): `apps/web/src/app.ts` calls `history.replaceState(..., link(a))` (`url-sync` / `appendKeptQueryExtras`) before `?flags=signal-cairns` calls `apply(app)`, stripping `?cairn=<kind>.<code>` from `location.search`.
   - `apps/web/src/flags/signal-cairns.ts`: added `configure(opts)` to capture `(opts.location ?? globalThis.location)?.search` before `replaceState`, forwarding `capturedSearch` to `attachSignalCairns(app, { search })`.
   - `apps/web/src/cairns/boot.ts`: resets `arrivalPreview = null` in `offRingChange` on live ring hot-swap.
3. **Separate shortcut collision filed (`#974`):**
   - Live Cloudflare Preview testing also uncovered that always-mounted `packages/ui/src/panels/share/panel.ts` binds `KeyB` on `document` (`Save current vista (B)` + `e.preventDefault()`) ahead of `apps/web/src/cairns/boot.ts` on `window`. Filed `#974` (`found`, `bug`, `size-S`) rather than mutating out-of-scope `share/panel.ts` inside `#959`.
4. **Regression tests:**
   - `packages/ui/src/panels/cairns/cairns.test.ts`: asserts `SIGNAL_CAIRNS_READY_EVENT`.
   - `packages/ui/src/panels/cairns/cairns.browser.test.ts`: verifies pre-mount dispatch replay + panel update budget.
   - `apps/web/src/flags/signal-cairns.test.ts`: verifies `configure(opts)` + `spec: undefined` cleanup.
   - `apps/web/src/cairns/boot.test.ts`: verifies `configure()` preserves `?cairn=beacon.0000` when `window.location.search` drops it, replays on `SIGNAL_CAIRNS_READY_EVENT`, and clears `arrivalPreview` on ring swap.
   - `apps/web/src/flags/signal-cairns.browser.test.ts`: extracts shared `createFakeUiApi` helper and asserts `flag.apply(app)` resolving before `mountUi()` unhides `[data-panel="cairns"]` and renders `.aw-cairn-open-btn` + `.aw-cairn-arrival`.

## Measurements & verification

- `pnpm exec biome check --write packages/ui/ apps/web/`: `264` files checked, `0` errors (`80 ms`).
- `pnpm --filter @arcward/ui typecheck`: PASS.
- `pnpm --filter @arcward/web typecheck`: PASS (`tsconfig.json` + `tsconfig.node.json`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: `17/17` files, `78/78` tests PASS (`249 ms`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `41/41` files, `238/238` tests PASS (`5.30 s`, including `cairns/store.test.ts` `5/5`, `flags/signal-cairns.test.ts` `3/3`, `cairns/boot.test.ts` `1/1`).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/cairns/cairns.browser.test.ts`: `1/1` file, `5/5` tests PASS (`898 ms`, `panelUpdate=0.0139 ms` vs `0.200 ms` budget).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/signal-cairns.browser.test.ts`: `1/1` file, `2/2` tests PASS (`1.03 s`).
- `pnpm --filter @arcward/web build`: PASS (`408` modules transformed, `504 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- Initial live Cloudflare Preview (`https://c1c52b96-arcward.kinlan-test.workers.dev/r/amber-hollow?t=0.35&flags=signal-cairns&cairn=beacon.0000&telemetry=off`, `5860fb7`): `HTTP 200`, `crossOriginIsolated: true`, `[data-panel="cairns"]` visible (`Place Cairn0`), `.aw-cairn-open-btn` opens `.aw-cairn-dialog` cleanly with `0` console/page errors; uncovered `?cairn=` `replaceState` drop (fixed in this branch) and `share/panel.ts` `KeyB` collision (filed as `#974`). Post-push Cloudflare Preview verification for the `?cairn=` fix is recorded on `PR #963`.
