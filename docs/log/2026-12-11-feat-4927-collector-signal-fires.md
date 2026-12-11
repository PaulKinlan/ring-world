# Collector signal fires (`#4927`)

- **Tool / Model:** Antigravity (`swarm render-trees`)
- **Task:** [`docs/tasks/collector-signal-fires.md`](../tasks/collector-signal-fires.md) (`Closes #4927`)
- **Design:** [`docs/design/52-signal-fires-on-the-arch.md`](../design/52-signal-fires-on-the-arch.md)
- **Branch:** `antigravity/feat-4927-collector-signal-fires`

## What changed

### 1. Collector persistence, strict validation, S2 rate limits, and scheduled purge (`apps/collector/`)
- Added D1 migration [`apps/collector/migrations/2026-12-11-signal_fires.sql`](../../apps/collector/migrations/2026-12-11-signal_fires.sql) defining `signal_fires` (`id`, `ring_key`, `author_id`, `ts0`, `s`, `u`, `h`, `lit_at_s`, `burns_out_at_s`) with lookup indexes on `(ring_key, burns_out_at_s, lit_at_s)`, `(ring_key, author_id, burns_out_at_s)`, and `(burns_out_at_s)`.
- Added [`apps/collector/src/signal-fires/validate.ts`](../../apps/collector/src/signal-fires/validate.ts):
  - `POST /r/:ring/fires` strictly accepts `{ pos: { ts0, s, u, h } }` ONLY (`400 invalid_input` on any unexpected top-level or nested key so no text, label, or arbitrary metadata can enter).
  - `POST /r/:ring/fires/:id/feed` strictly accepts empty body or `{}` ONLY (`400 invalid_input` on any extra field).
  - Traversals (`..`, `\\`, `\0`, control bytes) and normal SPA routes (`/r/:ring`, `/r/:ring/...`) remain untouched.
- Added [`apps/collector/src/signal-fires/store.ts`](../../apps/collector/src/signal-fires/store.ts) and [`apps/collector/src/signal-fires/route.ts`](../../apps/collector/src/signal-fires/route.ts):
  - `GET` / `HEAD /r/:ring/fires`: returns alight fires only (`Cache-Control: public, max-age=60`), NEVER including `author_id` / player identifiers (`id`, `pos`, `litAtS`, `burnsOutAtS` only).
  - `POST /r/:ring/fires`: enforces server-issued identity via `resolveServerIdentity` (`HttpOnly; SameSite=Strict` HMAC-SHA256 `arcward_id` cookie, failing closed `503` without `IDENTITY_SECRET` outside `ENV=dev` and `401` on tampered cookies), S2 fail-closed dual rate limits (`RL_WORLD_WRITE_ID` + `RL_WORLD_WRITE_IP`) and hourly in-memory author quota (`24/hr` per identity) before D1 writes, plus server-enforced caps: `3` alight fires per author per ring, `50 m` minimum 3D wrap-aware distance, `4096` alight cap per ring, and `12 h` initial burn.
  - `POST /r/:ring/fires/:id/feed`: verifies `resolveServerIdentity`, enforces dual S2 rate limits, and extends `burnsOutAtS` by `+12 h`, capped at `now + 24 h`.
  - Canonical preset `ringKey` bounds resolution (`resolveRingBounds`) checks `presets` by slug and canonical `ringKey(spec)`.
  - `purgeExpiredSignalFires(db, nowS)`: batched D1 delete of burnt-out fires wired into the Worker [`scheduled`](../../apps/collector/src/worker.ts) handler and [`wrangler.jsonc`](../../apps/collector/wrangler.jsonc) cron trigger (`"0 * * * *"`).
- Updated [`apps/collector/src/router.ts`](../../apps/collector/src/router.ts) to lazily `await import('./signal-fires/route.ts')` before the `/r/` SPA HTML handler (avoiding eager `@arcward/ringspec` imports on unrelated routes).
- Extended [`apps/collector/src/lib/rate-limit-coverage.test.ts`](../../apps/collector/src/lib/rate-limit-coverage.test.ts) with the D1 migration and `signal-fires` fail-closed `429` coverage (`fires:id:` + `fires:ip:`).
- Added unit tests ([`signal-fires.test.ts`](../../apps/collector/src/signal-fires/signal-fires.test.ts)) and live `workerd` + local D1 tests ([`signal-fires.worker.test.ts`](../../apps/collector/src/signal-fires/signal-fires.worker.test.ts)).

### 2. Shared signal-fires client merge (`apps/web/src/signal-fires/`)
- Updated [`apps/web/src/signal-fires/model.ts`](../../apps/web/src/signal-fires/model.ts): added `SharedFireRecord`, `setSharedFires()`, `upsertSharedFire()`, `removeSharedFire()`, and merged `fireInReach()` / `rows()` / `renderLists()` deduplicating within `1 m` (preferring server IDs for feeding) while leaving `localStorage` purely local.
- Added [`apps/web/src/signal-fires/remote.ts`](../../apps/web/src/signal-fires/remote.ts): `detectSharedSignalFiresWorld()` matches `detectSharedEchoWorld` (`/w/<ring>` or `app.route?.kind === 'shared'`; strictly silent with zero fetches/timers on `/` and `/r/...`), polls `/r/:ring/fires` every `60 s`, and posts strictly `{ pos }` (`POST /r/:ring/fires`) and `{}` (`POST /r/:ring/fires/:id/feed`) with `credentials: 'same-origin'` (no player identity stored in `localStorage`).
- Wired [`apps/web/src/signal-fires/boot.ts`](../../apps/web/src/signal-fires/boot.ts) so shared fires feed `SignalFiresPass` (`near`/`far`) and panel rows alongside local ones, falling back cleanly to local storage when offline/5xx.
- Added [`apps/web/src/signal-fires/remote.test.ts`](../../apps/web/src/signal-fires/remote.test.ts) and extended [`apps/web/src/signal-fires/boot.browser.test.ts`](../../apps/web/src/signal-fires/boot.browser.test.ts).

## Budget & Size Estimate (10,000 alight fires)
Measured via `estimateSignalFiresSize(10_000)` in `apps/collector/src/signal-fires/store.ts`:
- `fireCount`: `10,000`
- `avgJsonBytesPerFire`: `127 B` (`{ id, pos: { ts0, s, u, h }, litAtS, burnsOutAtS }`, no author ID)
- `totalJsonBytes`: `1,270,064 B` (`1,240.3 KiB`) uncompressed; `~423,355 B` (`~413 KiB`) gzipped
- `estimatedD1Bytes`: `3,200,000 B` (`~3.05 MiB` at `~320 B/row` including 3 indexes)

## Checks run
- Targeted verification:
  - `@arcward/collector` `tsc --noEmit` + `vitest run` (`signal-fires.test.ts`, `signal-fires.worker.test.ts`, `rate-limit-coverage.test.ts`): `3/3` files, `7/7` tests PASS (`3.02 s`, live `workerd` + D1 multi-client light/list/feed & SPA `/r/` preservation).
  - `@arcward/web` `biome check`, `tsc --noEmit`, `vitest run --project node` (`model.test.ts`, `remote.test.ts`): `2/2` files, `12/12` tests PASS (`783 ms`).
- Off-GPU workspace check after merging `origin/main` (`d8d62ac0b`, incl. `PR #5139` `resolveServerIdentity`) & addressing Part-1 audit (`#12539`):
  - `pnpm check --browser=none` (`fb7bfacd6`, `0 cached`): PASSED in `62 s` (`19/19` repo checks in `5.7 s`, `8/8` Turbo tasks PASS).
  - `@arcward/collector`: `biome check .` (`130` files), `tsc --noEmit`, `test:node` **`48/48` files / `343/343` tests** PASS (`38.67 s`, incl. `signal-fires.test.ts`, `signal-fires.worker.test.ts` in live `workerd` + D1, `day-atlas.worker.test.ts`, `rate-limit-coverage.test.ts`), and `collector dry-run build` PASS.
  - `@arcward/web`: `biome check .` (`1,241` files), `tsc --noEmit`, `vite build`, `test:node` **`332/332` files / `1,974/1,974` tests** PASS (`49.19 s`).
- Real Chromium check (`0` code delta after merging `origin/main` `cb9475fa9`):
  - Uncached `@arcward/web:test:browser` (`0 cached`, `1m09.71s`): `chromium-isolated` **`117/117` files / `394/394` tests** PASS in `31.05 s` (incl. `src/signal-fires/boot.browser.test.ts` `7/7` in `58 ms`); `chromium` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** PASS in `36.39 s` (`2` skipped in `skeleton-shared.browser.test.ts`).
  - Final `pnpm check --strict` executed on final commit SHA before Ready for Review.
