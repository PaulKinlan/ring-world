# Splitting Raw Telemetry from Shared-World D1 Storage (`#6166`)

All Collector routes isolate raw telemetry (`reports`, `errors`, `events`, `spans`, `hists`, `counts`, `perf_runs`) via `telemetryDb(env)` (`env.TELEMETRY_DB ?? env.OBS_DB`) and gameplay, moderation, push, and email-routing state via `worldDb(env)` (`env.WORLD_DB ?? env.OBS_DB`).

When neither `TELEMETRY_DB` nor `WORLD_DB` is bound, both helpers fall back cleanly to `OBS_DB` (`arcward_obs`), preserving existing single-database production and preview deployments with zero downtime.

## Two-Step Cloudflare Cutover (Recommended: dedicated `arcward_telemetry`)

Because `arcward_obs` already contains existing shared-world, push, email, and moderation tables in production, creating a dedicated `arcward_telemetry` database (`TELEMETRY_DB`) avoids migrating any gameplay rows.

### Step 1: Provision & initialize `arcward_telemetry` (and preview)

Run from `apps/collector` with Cloudflare credentials:

```sh
# 1. Create the dedicated telemetry D1 databases
npx wrangler d1 create arcward_telemetry
npx wrangler d1 create arcward_telemetry_preview

# 2. Apply all telemetry-only migrations in order on fresh databases.
# For existing databases, execute only files not yet applied (including session-clients).
for file in migrations-telemetry/*.sql; do
  npx wrangler d1 execute arcward_telemetry --remote --file="$file" || exit 1
  npx wrangler d1 execute arcward_telemetry_preview --remote --file="$file" || exit 1
done
```

### Step 2: Bind `TELEMETRY_DB` and deploy

Add `TELEMETRY_DB` (top-level + `previews`) and `TELEMETRY_DB_PREVIEW` (top-level for `/admin` `?db=preview` reads and hourly preview retention) in `apps/collector/wrangler.jsonc`:

```jsonc
// Top-level d1_databases:
{ "binding": "TELEMETRY_DB", "database_name": "arcward_telemetry", "database_id": "<prod-uuid>" },
{ "binding": "TELEMETRY_DB_PREVIEW", "database_name": "arcward_telemetry_preview", "database_id": "<preview-uuid>" }

// previews.d1_databases:
{ "binding": "TELEMETRY_DB", "database_name": "arcward_telemetry_preview", "database_id": "<preview-uuid>" }
```

Once deployed:

- Raw telemetry writes (`/_/obs`, `/_/reports`, `/_/perf-run`), `/admin/api/*`, `/_/dev/recent`, and hourly `purgeRawTelemetry` (`7d` for `spans`, `30d` for the remaining five tables, up to `300k` span rows/hr) target `TELEMETRY_DB` exclusively.
- Shared-world writes (`/_/w/*`, `/mcp`, `/_/push/*`, `/admin/email`, `RegionShardDO`) keep using `OBS_DB` (or `WORLD_DB` if later bound separately).
- `GET /admin/api/summary` reports `storage.split: true`, byte sizes per database, and warnings whenever either database reaches `5 GiB` (`50%` of D1's `10 GiB` cap).
- After 30 days (once historical rows in `arcward_obs` are no longer needed), old raw telemetry rows in `arcward_obs` can be cleared with batched `DELETE`s or `DROP TABLE`s.

### Alternative: dedicated `WORLD_DB` (`arcward_world`)

If you prefer leaving `OBS_DB` (`arcward_obs`) for telemetry and moving gameplay to a separate `arcward_world` database, apply `apps/collector/migrations/` to `arcward_world`, migrate gameplay rows, and bind `WORLD_DB` in `wrangler.jsonc`. `worldDb(env)` routes all gameplay, moderation, push, and email queries to `WORLD_DB` automatically.
