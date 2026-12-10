# 2026-12-10 — M4 Shared-World Echo-Stones Web Sync Client (`Refs #193`)

- **Agent:** `player-controller` (`[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/feat-193-web-echo-stones-remote`
- **Issue:** `Refs #193` (final web sync piece complementing collector Echo-Stones `PR #4705`)

## What Was Built

Implemented the M4 shared-world HTTP sync client for `?flags=echo-stones` strictly inside `apps/web/src/echo-stones/`:

1. **`apps/web/src/echo-stones/remote.ts`** — `createSharedEchoStonesClient` matching `apps/collector/src/routes/echo-stones.ts` and `apps/collector/src/echo-stones/validate.ts` bit-for-bit:
   - **Strict zero-network guarantee on `/r/` untouched worlds & bare `/`:** detects shared worlds via `detectSharedEchoWorld` (`app.route?.kind === 'shared'` when present, otherwise `isSharedWorldPathname(pathname)` checking `/w` / `/w/`). When `sharedMode === false`, schedules zero timers and performs zero `fetch` calls across `start()`, `setPosition()`, `pollRegion()`, `pollNow()`, `uploadAudio()`, `fetchAudio()`, `placeStone()`, and `reportStone()`.
   - **`PUT /_/w/:ringKey/echo-stones/audio`:** client-side pre-flight checks `audio/ogg` (`OggS`) / `audio/webm` (`EBML`) magic bytes and `4..131,072 B` (`128 KiB`) limit before fetching; sends `X-Arcward-Author-Id` and `X-Arcward-Author-Kind` headers; parses response prototype-safely (`Object.hasOwn`).
   - **`GET /_/w/:ringKey/echo-stones/audio/:audioKey`:** enforces strict `/^[0-9a-f]{64}$/` client-side guard before calling `fetch`; enforces `<= 128 KiB` download cap.
   - **`POST /_/w/:ringKey/echo-stones`:** sends canonical `{ objectId, authorId, authorKind, timbre, cadence, pos, normal, audioKey?, transcript, createdSimS }`; handles `201` / `200` idempotent replay, `403 protected_zone`, `409 conflict`, `429 rate_limited`, `400`/`413`/`415`/`5xx`, and network/abort errors cleanly without throwing.
   - **`GET /_/w/:ringKey/echo-stones/:rs/:ru?since=&limit=&viewerId=&hideAgents=1`:** exact Level-5 `2,048 m` wrap-safe region math (`regionForEchoPos`, `regionsNearEchoPos` for `64 m` seam margin), per-region cursor tracking (`since` -> `nextSeq`), prototype-safe response parsing, bounded remote stone cache (`512`), `viewerId` per-reporter exclusion, and `hideAgents=1` filtering with cursor reset on `true -> false`.
   - **`POST /_/w/:ringKey/echo-stones/:objectId/report`:** hides the stone immediately in local memory before awaiting network response, posts `{ reporterId, reason }`, idempotent, never throws.
   - **Per-author mute & lifecycle cleanup:** `muteAuthor` / `unmuteAuthor` / `isAuthorMuted` / `getMutedAuthors`, `visibilitychange` + `online` listeners, ring-change generation guard + abort, and `stop()` cancelling all poll timers and aborting every active `AbortController`.

2. **`apps/web/src/echo-stones/boot.ts`** — wired `createSharedEchoStonesClient` into `attachEchoStones` (strictly lazy-loaded inside `?flags=echo-stones`, adding `0` bytes to bare `/`):
   - Merges visible remote Echo-Stones into `ECHO_STONES_EVENT`, spatial proximity hum, `playStone(id)`, and `maybeAutoPlayNearby(pos)` with wrap-safe `deltaPosS` distance, O'Neill Option B window bay guards, and remote `transcript` labels.
   - Exposes `remote`, `reportStone(objectId, reason?)`, `muteAuthor(authorId)`, `unmuteAuthor(authorId)`, and `setHideAgents(hide)` on `EchoStonesController` — reporting or muting stops active playback immediately and removes matching stones from UI & spatial audio.
   - On `/w/`, submits placed stones to `POST /_/w/:ringKey/echo-stones` using collision-free shared `objectId`s and rolls back cleanly on `403 protected_zone` while displaying non-throwing status messages on `409` / `429`.
   - `stop()` cleanly calls `remote.stop()`, cancelling all timers and in-flight `AbortController` requests.

3. **Tests:**
   - `apps/web/src/echo-stones/remote.test.ts` (`7` tests): route detection + strict `/r/` zero-network silence, Level-5 `2,048 m` wrap-safe region & seam math, audio pre-flight magic/size/`64-hex` guards, `POST` `201`/`200`/`403`/`409`/`429` handling, region cursor progression + `viewerId` + `hideAgents=1` + prototype-pollution safety + `muteAuthor` + immediate `reportStone`, `stop()` timer + `AbortController` cancellation, and Rule-9 `measureBudget`.
   - `apps/web/src/echo-stones/boot.test.ts` (`9` tests, `+2` new integration tests): asserts `fetch` is called `0` times on `/r/` across startup/movement/placement/reporting/teardown, and verifies full `/w/` sync, immediate playback stop & UI removal on `muteAuthor` and `reportStone`, `403 protected_zone` rollback, and `onRingChange` reset.

## Verification

### Off-GPU Checks
- `pnpm exec biome check apps/web/src/echo-stones/{remote,remote.test,boot,boot.test}.ts`: `Checked 4 files in 13ms. No fixes applied.` (`0` warnings, `0` errors)
- `pnpm --filter @arcward/web run typecheck`: `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json` PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/echo-stones/remote.test.ts src/echo-stones/boot.test.ts --repeats 10`: **`2 passed (2)` files / `16 passed (16)` tests x10 PASS** (`remote.test.ts` `7/7` in `66 ms`; `boot.test.ts` `9/9`, Rule-9 `viewTick` `0.0061–0.0106 ms` vs `0.25 ms` budget)
- `pnpm check --browser=none`: **PASS in `13 s`** (`17/17` repo checks; `@arcward/web:lint`, `@arcward/web:typecheck`, `@arcward/web:build` `2302` modules, `@arcward/web:test:node` **`265 passed (265)` files / `1514 passed (1514)` tests**)

### Full GPU / Browser Check (`[gpu-lock]`)
- Merged latest `origin/main` (`de4571576`, incl. collector Echo-Stones `PR #4705` and `#173` bridges) cleanly with `0` conflicts (`MT_RC=0`, `0` `.ts` edits beyond Part-1 PASS `c76e7b724`).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on uncached merge commit **`9682a8e20`** (identical `.ts` to final pushed commit):
  - **`pnpm check passed on 9682a8e20 in 47 s`**
  - `repo checks`: **`17/17` passed in `2.9 s`**
  - `typecheck, lint, Node tests, and build (affected)`: **passed in `10.0 s`** (`@arcward/web:lint` `961` files `0` warnings `0` fixes, `tsc --noEmit` PASS, `@arcward/web:build` `2315` modules transformed, `@arcward/web:test:node` **`267 passed (267)` files / `1524 passed (1524)` tests**)
  - `browser tests (@arcward/web)`: **passed in `32.1 s`** (`chromium-isolated` **`94 passed (94)` files / `243 passed (243)` tests**; `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests**, pre-existing `skeleton-shared.browser.test.ts` copy-fallback skip)
