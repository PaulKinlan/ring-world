export type CanonicalDeviceClass = 'phone' | 'tablet' | 'desktop' | 'unknown';
export type CanonicalQuality = 'low' | 'medium' | 'high' | 'ultra' | 'unknown';
export type BenchmarksSummaryWindowDays = 7 | 30 | 90;

const WINDOW_MAP: Readonly<Record<string, BenchmarksSummaryWindowDays>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const ALLOWED_DEVICE_CLASSES = new Set<CanonicalDeviceClass>([
  'phone',
  'tablet',
  'desktop',
  'unknown',
]);
const ALLOWED_QUALITIES = new Set<CanonicalQuality>(['low', 'medium', 'high', 'ultra', 'unknown']);

export function canonicalizeDeviceClass(raw: unknown): CanonicalDeviceClass {
  if (typeof raw !== 'string') return 'unknown';
  const norm = raw.trim().toLowerCase() as CanonicalDeviceClass;
  return ALLOWED_DEVICE_CLASSES.has(norm) ? norm : 'unknown';
}

export function canonicalizeQuality(raw: unknown): CanonicalQuality {
  if (typeof raw !== 'string') return 'unknown';
  const norm = raw.trim().toLowerCase() as CanonicalQuality;
  return ALLOWED_QUALITIES.has(norm) ? norm : 'unknown';
}

export function parseWindowDays(url: URL): BenchmarksSummaryWindowDays | null {
  let seenWindow = 0;
  let windowRaw: string | null = null;
  for (const [key, value] of url.searchParams.entries()) {
    if (key !== 'window') return null;
    seenWindow += 1;
    if (seenWindow > 1) return null;
    windowRaw = value;
  }
  if (seenWindow === 0) return 30;
  return windowRaw !== null && Object.hasOwn(WINDOW_MAP, windowRaw)
    ? (WINDOW_MAP[windowRaw] ?? null)
    : null;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function finiteNonNeg(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function fpsFromFrameMs(frameMs: number): number {
  if (!Number.isFinite(frameMs) || frameMs <= 0) return 0;
  return round1(Math.min(240, 1000 / frameMs));
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/no such table/i.test(msg)) return true;
  const cause =
    err instanceof Error && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  if (cause !== undefined) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause ?? '');
    if (/no such table/i.test(causeMsg)) return true;
  }
  return false;
}

export async function safeAll<T>(
  db: D1Database,
  sql: string,
  params: readonly (string | number)[] = [],
): Promise<T[]> {
  try {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const res = await stmt.all<T>();
    return Array.isArray(res.results) ? res.results : [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}
