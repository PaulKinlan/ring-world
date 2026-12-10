# 2026-12-10: M4 Shared-World Echo-Stones Server Sync, Audio Storage & Moderation (`Refs #193`)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/feat-193-collector-echo-stones`
- **Issue:** Refs `#193` (M4 Shared-World Echo-Stones D1 sync, optional R2 + D1 BLOB audio storage, and moderation in `apps/collector/`)

## Summary of Changes

1. **D1 Migration (`apps/collector/migrations/2026-12-10-echo-stones.sql`):**
   - Added `echo_stones` (Level-5 `2,048 m` region coords `(rs, ru)`, closed `timbre`/`cadence` CHECK constraints, `pos_json`/`normal_json`, optional `audio_key`, required accessible `transcript`, `hidden`, `report_count`, `UNIQUE (ring_key, object_id)`, and region/author indexes).
   - Added `echo_stone_audio` (`audio_key` SHA-256 PK, `content_type`, `byte_length`, optional `r2_key`, fallback `blob`, `created_at`) and `echo_stone_reports` (`PRIMARY KEY (ring_key, object_id, reporter_id)`).
2. **Authoritative Validator (`apps/collector/src/echo-stones/validate.ts`):**
   - Reuses `deltaPosS` / `floorMod` / `TILE_BASE_M` (`@arcward/core`) and `parseRingKey`/`parseAuthorId`/`parseRegionCoord`/`WORLD_REGION_EDGE_M` (`routes/world-validate.ts`).
   - Enforces `35 m` wrap-safe protected spawn/landmark zones, closed timbre/cadence catalogs, finite unit-normalized surface normals, required non-empty accessible transcripts (`1..280` chars, rejecting control chars and `<`/`>`), optional 64-hex SHA-256 `audioKey`, `<= 128 KiB` (`131,072 B`) audio clips with `OggS` (`4f 67 67 53`) / EBML (`1a 45 df a3`) magic-byte verification, `agent:` anti-spoofing, and authoritative region coordinate derivation.
3. **Store & Optional R2 + D1 Fallback (`apps/collector/src/echo-stones/store.ts`):**
   - Content-addressed SHA-256 audio storage via `crypto.subtle.digest('SHA-256', ...)`: writes to `env.ECHO_AUDIO_BUCKET` (`echo-stones/<audioKey>`, `blob = NULL`) when bound, otherwise stores raw BLOB in D1 `echo_stone_audio` (`INSERT OR IGNORE`, idempotent), and reads R2 first with D1 fallback (normalizing D1 `number[]` / `ArrayBuffer` / `Uint8Array` BLOBs).
   - Placement enforces protected zones (`403 protected_zone`), same-author idempotent replay (`200`) vs conflict (`409`), existing `audioKey` check (`400`), and per-author hourly rate limits (`12/hr` human, `4/hr` agent -> `429`).
   - Region queries filter `hidden = 0`, optional `hideAgents`, and per-viewer reported exclusions (`viewerId`); `reportEchoStone` records idempotent per-reporter reports and auto-hides globally at `>= 3` distinct reports.
4. **HTTP Routes & Wiring (`apps/collector/src/routes/echo-stones.ts`, `src/env.ts`, `src/router.ts`):**
   - Wired `PUT /_/w/:ringKey/echo-stones/audio`, `GET/HEAD /_/w/:ringKey/echo-stones/audio/:audioKey` (`nosniff`, `public, max-age=31536000, immutable`), `POST /_/w/:ringKey/echo-stones`, `GET/HEAD /_/w/:ringKey/echo-stones/:rs/:ru` (`no-store`), and `POST /_/w/:ringKey/echo-stones/:objectId/report`.
   - Added optional `ECHO_AUDIO_BUCKET?: R2Bucket` on `Env` without touching `wrangler.jsonc` or `wrangler.preview-migrations.jsonc`.
5. **Tests (`echo-stones.test.ts`, `routes/echo-stones.test.ts`, `routes/echo-stones.worker.test.ts`):**
   - Unit tests covering both mock `R2Bucket` and D1 BLOB fallback paths, route tests, and real Wrangler `workerd` + D1 migration E2E tests.

## Off-GPU Verification

- `pnpm --filter @arcward/collector lint` (`biome check .`): PASS (`107` files, `0` warnings/infos, `0` fixes)
- `pnpm --filter @arcward/collector typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/collector build`: PASS (`collector dry-run build passed in 1.4 s`)
- `pnpm --filter @arcward/collector exec vitest run --repeats 10 src/echo-stones/echo-stones.test.ts src/routes/echo-stones.test.ts`: PASS (`2/2` files, `7/7` tests x10 in `223 ms`)
- `pnpm --filter @arcward/collector test:node`: PASS (`37/37` files, `286/286` tests in `6.34 s`, incl. live Wrangler `workerd` + D1 E2E `src/routes/echo-stones.worker.test.ts`)
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks)
- `#8544` IP & absolute host path scan: `0` hits across all owned files

## Final `[gpu-lock]` Verification

- Merged latest `origin/main` (`d0f8883be`) cleanly (`0` edits in `apps/collector/` beyond Part-1 PASS `9d917b09f`).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on `b2b5fa9fa` (identical code to final pushed commit):
  - **`pnpm check passed on b2b5fa9fa in 15 s`**
  - `repo checks`: `17/17` passed
  - `typecheck, lint, Node tests, and build (affected)`: passed in `10.8 s` (`@arcward/collector:lint` `107` files clean, `@arcward/collector:typecheck` clean, `@arcward/collector:test:node` **`37/37` files / `286/286` tests in `8.75 s`** incl. live `workerd` + D1 `src/routes/echo-stones.worker.test.ts`, `@arcward/collector:build` dry-run passed in `2.6 s`, `@arcward/web:build` passed in `3.55 s`)
