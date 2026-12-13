// Commit-by-commit synthetic performance ledger schema & validator (#5449).
export interface PassTiming {
  readonly p50: number;
  readonly p95: number;
}

export interface PerfLedgerEntry {
  readonly v: 1;
  readonly commit: string;
  readonly recordedAt: string;
  readonly hostClass: string;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly gpuPassesMs: Readonly<Record<string, PassTiming>>;
  readonly frameTotalMs: Readonly<Record<string, PassTiming>>;
  readonly bundleGzipKb?: Readonly<Record<string, number>>;
  readonly watVsTsRatio?: Readonly<Record<string, number>>;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}: expected plain object`);
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(rec)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label}: forbidden property "${key}"`);
    }
  }
  return rec;
}

function readNonEmptyString(rec: Record<string, unknown>, key: string): string {
  const val = Object.hasOwn(rec, key) ? rec[key] : undefined;
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`ledger entry: "${key}" must be a non-empty string`);
  }
  return val.trim();
}

function readFiniteNonNeg(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label}: expected finite non-negative number`);
  }
  return value;
}

function readTimingMap(raw: unknown, label: string): Readonly<Record<string, PassTiming>> {
  const rec = assertPlainObject(raw, label);
  const out: Record<string, PassTiming> = {};
  for (const [key, val] of Object.entries(rec)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`${label}: forbidden key "${key}"`);
    const item = assertPlainObject(val, `${label}.${key}`);
    out[key] = {
      p50: readFiniteNonNeg(item.p50, `${label}.${key}.p50`),
      p95: readFiniteNonNeg(item.p95, `${label}.${key}.p95`),
    };
  }
  return out;
}

function readOptionalNumericMap(
  raw: unknown,
  label: string,
): Readonly<Record<string, number>> | undefined {
  if (raw === undefined) return undefined;
  const rec = assertPlainObject(raw, label);
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(rec)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`${label}: forbidden key "${key}"`);
    out[key] = readFiniteNonNeg(val, `${label}.${key}`);
  }
  return out;
}

/** Validates an untrusted object into a strict `PerfLedgerEntry` (`v === 1`). */
export function validateLedgerEntry(raw: unknown): PerfLedgerEntry {
  const rec = assertPlainObject(raw, 'ledger entry');
  if (rec.v !== 1) {
    throw new Error(`ledger entry: expected v === 1, got ${String(rec.v)}`);
  }
  const isSoftwareAdapter = rec.isSoftwareAdapter;
  if (typeof isSoftwareAdapter !== 'boolean') {
    throw new Error('ledger entry: "isSoftwareAdapter" must be a boolean');
  }
  const bundleGzipKb = readOptionalNumericMap(rec.bundleGzipKb, 'bundleGzipKb');
  const watVsTsRatio = readOptionalNumericMap(rec.watVsTsRatio, 'watVsTsRatio');

  return {
    v: 1,
    commit: readNonEmptyString(rec, 'commit'),
    recordedAt: readNonEmptyString(rec, 'recordedAt'),
    hostClass: readNonEmptyString(rec, 'hostClass'),
    adapter: readNonEmptyString(rec, 'adapter'),
    isSoftwareAdapter,
    gpuPassesMs: readTimingMap(rec.gpuPassesMs, 'gpuPassesMs'),
    frameTotalMs: readTimingMap(rec.frameTotalMs, 'frameTotalMs'),
    ...(bundleGzipKb !== undefined ? { bundleGzipKb } : {}),
    ...(watVsTsRatio !== undefined ? { watVsTsRatio } : {}),
  };
}
