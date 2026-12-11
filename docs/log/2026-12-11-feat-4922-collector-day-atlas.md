# 2026-12-11 — `collector-day-atlas` (`#4922`): Shared atlas for the Ring of the Day, frozen at midnight UTC

- **Agent / Model:** `[antigravity auto]` (`light`)
- **Task:** `docs/tasks/collector-day-atlas.md` (`Closes #4922`)
- **Design:** `docs/design/51-ring-of-the-day.md` (idea G1, Ring of the day), `docs/design/40-security-and-agent-threat-model.md` (rules S1, S2, §6)
- **Branch:** `antigravity/feat-4922-collector-day-atlas`

## What was built

1. **D1 schema migration (`apps/collector/migrations/2026-12-11-day_atlas.sql`):**
   - `day_atlas_surveys` keyed on `(day_date, identity_hash, sector_id, feature_id)` (`feature_id = 0` for sector-only visits, `>= 1` for verified notable features) with covering indexes `idx_day_atlas_surveys_day_sector` and `idx_day_atlas_surveys_day_feature`.
   - `day_atlas_postcards` keyed on `(day_date, postcard_id)` (SHA-256 content-addressed image metadata, `image/webp | image/jpeg | image/png`, verified pixel dimensions, optional validated `sector_id`) and `day_atlas_postcard_blobs` (D1 BLOB fallback when `DAY_POSTCARDS_BUCKET` R2 binding is absent).
   - `day_atlas_frozen` keyed on `day_date` storing the immutable JSON snapshot once a day ends at `00:00 UTC`.
2. **Server-issued identity (`apps/collector/src/day-atlas/identity.ts`, Threat Model 40 §6 / `#4859` minimum version):**
   - Mints and verifies an HMAC-SHA256 signed `HttpOnly; Secure; SameSite=Strict` cookie (`arcward_id=<p_32hex>.<hmac64hex>`).
   - Rejects tampered or malformed cookies with `401 invalid_identity`, ignores any client-supplied author headers, and fails closed (`503 identity_unconfigured`) outside `ENV=dev` when `IDENTITY_SECRET` is unset.
   - Hashes verified identities per UTC day (`SHA-256("day-atlas-v1:" + date + ":" + playerId)`) before storing in D1 so one identity counts once per feature and once per sector without storing raw player IDs or enabling cross-day tracking.
3. **Authoritative ring validation (`apps/collector/src/day-atlas/ring.ts`):**
   - Resolves `ringOfTheDay(date)` + `ringSpecFromName` + `ringContext` (LRU-cached, `<= 4` daily rings, `<= 256` sectors/ring).
   - Accepts canonical sector keys (`"i/j"`) or pronounceable sector words (`decodeSector`), checks sector existence with `sectorBoundsFor(spec, i, j)`, and verifies any supplied `featureId` (positive integer or `"i/j/id"` ref matching the sector) against the actual generated `sectorFeatures(ctx, i, j)` list.
   - Rejects unknown sector/feature IDs (`400`) and any extra/free-text JSON fields (`400 unexpected_field`).
4. **Routes & midnight-UTC freeze (`apps/collector/src/day-atlas/{path,validate,store,route}.ts`, `apps/collector/src/router.ts`, `apps/collector/src/env.ts`):**
   - `POST /day/:date/survey` — strict `{ sectorId, featureId? }` JSON (`<= 4 KiB`), dual per-identity + per-IP rate limiting (`RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP` + isolate hourly quotas, `#4862`), `201` on new find, `200` (`duplicate: true`) on repeat by the same identity.
   - `GET /day/:date/atlas` (`HEAD` supported) — compact JSON (`sectors` capped at 512, `features` capped at 2,048, `postcards` capped at 64), zero player names or identity hashes. Live today responses clamp `Cache-Control: public, max-age=N` to `<= 15 s` and never cross `00:00 UTC`. Past dates (`< todayUTC`) freeze idempotently into `day_atlas_frozen` and serve `Cache-Control: public, max-age=31536000, immutable` with `ETag` (`304` on `If-None-Match`). Pre-epoch dates (`< 2026-12-11`) return an empty immutable frozen document with zero D1 writes. Future dates (`> todayUTC`) return `404` (`no-store`) without revealing tomorrow's ring.
   - `POST /day/:date/postcard` (optional `?sector=<sectorId>`) — accepts `image/webp`, `image/jpeg`, or `image/png` up to `256 KiB` and `2048×2048 px`, verifying container magic bytes (PNG IHDR, JPEG SOI+SOF, WebP VP8/VP8L/VP8X) and enforcing caps of `4` postcards/identity/day and `64` postcards/day.
   - `GET /day/:date/postcard/:postcardId` (`HEAD` supported) — day-scoped immutable binary image delivery with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Cache-Control: public, max-age=31536000, immutable`.
   - `freezeDayAtlas` and `freezePendingPastDays` exported for scheduled midnight-UTC runs, alongside immediate clock-enforced `409 day_frozen` on writes and atomic lazy freeze on first read.
5. **Tests written first & rate-limit coverage:**
   - `apps/collector/src/day-atlas/day-atlas.test.ts` (7 test cases: path isolation, unknown sector/feature & free-text refusal, per-identity dedup & tampered cookie rejection, midnight-UTC rollover freeze & `304`/`immutable`, future-date secrecy & pre-epoch zero-write guard, postcard MIME/magic/dimension/size/cap/R2/cross-day/405/HEAD/prod-secret checks, and 1,000-player scale benchmark).
   - `apps/collector/src/day-atlas/day-atlas.worker.test.ts` (live Cloudflare Workers `workerd` + D1 migration E2E suite).
   - `apps/collector/src/lib/rate-limit-coverage.test.ts` updated per `apps/collector/AGENTS.md` to verify dual per-identity + per-IP `429` enforcement on both `POST /day/:date/survey` and `POST /day/:date/postcard`.

## Load estimate for 1,000 players (per UTC day)

Assumptions for an active daily ring with **1,000 players** over 24 hours (with a 3× peak-hour concentration factor, i.e., ~125 active players in the busiest hour):

| Workload dimension | Per-player / unit | Daily total (1,000 players) | Peak rate (3× busy hour) | Notes / limits |
| --- | --- | --- | --- | --- |
| Survey writes (`POST /day/:date/survey`) | 10 unique finds + 5 retries = 15 req | **15,000 req / day** (`<= 10,000` D1 row inserts) | **~0.52 req/s** (~31 req/min) | `INSERT OR IGNORE` single PK probe; `RL_WORLD_WRITE_ID` 30/min, `RL_WORLD_WRITE_IP` 60/min; sector feature sets LRU-cached (`<= 256` sectors/ring) so warm validation is `< 0.01 ms` CPU. |
| Live atlas reads (`GET /day/:date/atlas`) | 1 on arrival + 1/min for 15 min = 16 req | **16,000 req / day** (uncached worst case); **<= 5,760 origin hits / day** with 15 s cache | **~0.56 req/s** (or `<= 0.07/s` per PoP with `max-age=15`) | 4 indexed D1 queries (`5.41 ms` measured in SQLite at 10k rows); capped to `512` sectors / `2,048` features / `64` postcards. |
| Postcard uploads (`POST /day/:date/postcard`) | ~10% of players offer 1 postcard (capped at 64/day) | **<= 64 stored postcards / day** (~100 attempts) | Negligible (`< 0.01 req/s`) | Capped at `256 KiB` each (`<= 16 MiB/day` worst case, `~2.7 MiB/day` typical at ~42 KiB WebP); stored in R2 (`DAY_POSTCARDS_BUCKET`) when bound or D1 BLOB fallback. |
| Frozen past-day reads (`GET /day/:date/atlas` after 00:00 UTC) | 1 fetch per gallery visit | Any volume (CDN-absorbed) | **~1 origin hit / PoP forever** | Persisted once in `day_atlas_frozen`; single PK read measured at **`0.0104 ms`**; served with `Cache-Control: public, max-age=31536000, immutable` + `ETag` `304`. |
| D1 row budget (per day) | ~10 survey rows/player + 64 postcards + 1 frozen row | **~10,130 rows / day** (~1.2 MiB SQLite incl. indexes) | — | Annual raw growth ~3.7M rows (~440 MiB/yr) vs D1 10 GB paid DB limit; `day_atlas_surveys` rows for frozen days can also be pruned safely once archived in `day_atlas_frozen`. |
| D1 write/read quota headroom | Cloudflare D1 Paid: 25B rows read/mo, 50M rows written/mo | ~300K rows written/mo (**0.6%** of included quota); ~58M rows read/mo if uncached, ~20M with `max-age=15` (**0.08%** of included quota) | Well inside single-D1 latency envelope | Zero Durable Objects needed for daily counts; no cross-day write contention. |

### Measured synthetic 1,000-player benchmark (Node 25 `node:sqlite`, `2026-12-11-day_atlas.sql`)

Seeded **1,000 distinct players × 10 surveys** (`10,000` rows across `80` sectors / `240` features) + **64 postcards** (`42 KiB` metadata each):

- `10,000` `day_atlas_surveys` inserts (transactional): **`17.56 ms`** (`1.76 µs/row`)
- Live 4-query `GET /day/:date/atlas` aggregation: **`5.41 ms`**
- Frozen `day_atlas_frozen` PK read (mean of 100): **`0.0104 ms`**
- Serialized `DayAtlasDocument` payload size: **`42,010 B` raw**, **`3,034 B` gzip**, **`1,723 B` brotli**

## Verification

- `pnpm --filter @arcward/collector exec vitest run src/day-atlas/day-atlas.test.ts src/day-atlas/day-atlas.worker.test.ts src/lib/rate-limit-coverage.test.ts` — PASS (`3/3` files, `11/11` tests, including live `workerd` + D1 migrations).
- Full `pnpm install --frozen-lockfile && pnpm check` result recorded on PR comment.
