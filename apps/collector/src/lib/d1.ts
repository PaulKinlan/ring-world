import type { Env } from '../env.ts';

/**
 * Shared-world, moderation, push, and account-ops D1 database.
 * Uses dedicated `WORLD_DB` when bound, falling back to `OBS_DB`.
 */
export function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

/**
 * Raw telemetry D1 database (`spans`, `events`, `hists`, `counts`, `reports`, `errors`, `perf_runs`).
 * Uses dedicated `TELEMETRY_DB` when bound, falling back to `OBS_DB`.
 */
export function telemetryDb(env: Env): D1Database {
  return env.TELEMETRY_DB ?? env.OBS_DB;
}

/** Preview telemetry D1 database, readable only from production (`ENV=prod`). */
export function telemetryPreviewDb(env: Env): D1Database | undefined {
  return env.ENV === 'prod' ? (env.TELEMETRY_DB_PREVIEW ?? env.OBS_DB_PREVIEW) : undefined;
}

/** True when production gameplay/world data and raw telemetry target separate D1 bindings. */
export function isTelemetrySplit(env: Env): boolean {
  return telemetryDb(env) !== worldDb(env);
}

/** True when preview telemetry uses a separate binding from the shared preview database. */
export function isPreviewTelemetrySplit(env: Env): boolean {
  if (!env.TELEMETRY_DB_PREVIEW) return false;
  return env.TELEMETRY_DB_PREVIEW !== env.OBS_DB_PREVIEW;
}
