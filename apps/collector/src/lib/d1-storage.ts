import type { Env } from '../env.ts';
import { isPreviewTelemetrySplit, isTelemetrySplit, worldDb } from './d1.ts';

/** Cloudflare D1 per-database size cap (10 GiB). */
export const D1_MAX_BYTES = 10 * 1024 * 1024 * 1024;

/** Warning threshold surfaced on `/admin/api/summary` (~5 GiB, 50% of D1 cap, #6166). */
export const D1_WARN_BYTES = 5 * 1024 * 1024 * 1024;

export interface D1DatabaseSizeReport {
  readonly binding: string;
  readonly bytes: number | null;
  readonly overWarn: boolean;
}

export interface D1StorageSummary {
  readonly split: boolean;
  readonly warnBytes: number;
  readonly maxBytes: number;
  readonly telemetry: D1DatabaseSizeReport;
  readonly world?: D1DatabaseSizeReport;
  readonly warnings: readonly string[];
}

function formatGiB(bytes: number): string {
  return (bytes / (1024 * 1024 * 1024)).toFixed(2);
}

/**
 * Measures the on-disk byte size of a D1/SQLite database via `pragma_page_count()` and
 * `pragma_page_size()` (falling back to `meta.size_after` or `PRAGMA` statements). Returns `null`
 * if the runtime or test mock does not expose database sizing.
 */
export async function measureD1Bytes(db: D1Database): Promise<number | null> {
  try {
    const res = await db
      .prepare(
        'SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()',
      )
      .all<{ bytes?: unknown }>();
    const row = res?.results?.[0];
    if (row && typeof row.bytes === 'number' && Number.isFinite(row.bytes) && row.bytes >= 0) {
      return row.bytes;
    }
    const metaSize = (res?.meta as { size_after?: unknown } | undefined)?.size_after;
    if (typeof metaSize === 'number' && Number.isFinite(metaSize) && metaSize > 0) {
      return metaSize;
    }
  } catch {
    // Fall through to PRAGMA fallback or null.
  }
  try {
    const countRow = await db.prepare('PRAGMA page_count').first<{ page_count?: unknown }>();
    const sizeRow = await db.prepare('PRAGMA page_size').first<{ page_size?: unknown }>();
    const pages = countRow?.page_count;
    const pageSize = sizeRow?.page_size;
    if (
      typeof pages === 'number' &&
      Number.isFinite(pages) &&
      pages >= 0 &&
      typeof pageSize === 'number' &&
      Number.isFinite(pageSize) &&
      pageSize > 0
    ) {
      return pages * pageSize;
    }
  } catch {
    // Fake test DB mocks may reject PRAGMA SQL.
  }
  return null;
}

/**
 * Inspects telemetry and (when split) world D1 database sizes for `/admin/api/summary`,
 * emitting operator warnings whenever either database meets or exceeds `warnBytes` (~5 GB).
 */
export async function inspectStorageSummary(
  env: Env,
  dbName: 'prod' | 'preview',
  telemetry: D1Database,
  opts: { readonly warnBytes?: number; readonly maxBytes?: number } = {},
): Promise<D1StorageSummary> {
  const warnBytes = opts.warnBytes ?? D1_WARN_BYTES;
  const maxBytes = opts.maxBytes ?? D1_MAX_BYTES;
  const split = dbName === 'prod' ? isTelemetrySplit(env) : isPreviewTelemetrySplit(env);
  const telemetryBinding =
    dbName === 'prod'
      ? env.TELEMETRY_DB
        ? 'TELEMETRY_DB'
        : 'OBS_DB'
      : env.TELEMETRY_DB_PREVIEW
        ? 'TELEMETRY_DB_PREVIEW'
        : 'OBS_DB_PREVIEW';

  const world = dbName === 'prod' && split ? worldDb(env) : undefined;
  const [telemetryBytes, worldBytes] = await Promise.all([
    measureD1Bytes(telemetry),
    world ? measureD1Bytes(world) : Promise.resolve(null),
  ]);

  const warnings: string[] = [];
  const telemetryOverWarn = telemetryBytes !== null && telemetryBytes >= warnBytes;
  if (telemetryOverWarn) {
    warnings.push(
      `telemetry D1 database (${telemetryBinding}) is ${formatGiB(telemetryBytes)} GiB, exceeding the ${formatGiB(warnBytes)} GiB warning threshold (${formatGiB(maxBytes)} GiB D1 cap)`,
    );
  }

  let worldReport: D1DatabaseSizeReport | undefined;
  if (world) {
    const worldBinding = env.WORLD_DB ? 'WORLD_DB' : 'OBS_DB';
    const worldOverWarn = worldBytes !== null && worldBytes >= warnBytes;
    worldReport = {
      binding: worldBinding,
      bytes: worldBytes,
      overWarn: worldOverWarn,
    };
    if (worldOverWarn) {
      warnings.push(
        `world D1 database (${worldBinding}) is ${formatGiB(worldBytes)} GiB, exceeding the ${formatGiB(warnBytes)} GiB warning threshold (${formatGiB(maxBytes)} GiB D1 cap)`,
      );
    }
  }

  return {
    split,
    warnBytes,
    maxBytes,
    telemetry: {
      binding: telemetryBinding,
      bytes: telemetryBytes,
      overWarn: telemetryOverWarn,
    },
    ...(worldReport ? { world: worldReport } : {}),
    warnings,
  };
}
