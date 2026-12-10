// Source Map v3 parser and binary-search position lookup.
import { decodeMappings, type MappingSegment } from './vlq.ts';

/** Decoded Source Map v3 ready for repeated lookups. */
export interface ParsedSourceMap {
  readonly sources: readonly string[];
  readonly names: readonly string[];
  readonly lines: readonly (readonly MappingSegment[])[];
}

/** Resolved original source location (1-based line and column). */
export interface OriginalPosition {
  readonly source: string;
  readonly line: number;
  readonly column: number;
  readonly name?: string;
}

/**
 * Cleans a Source Map `sources` entry: joins optional `sourceRoot`, removes leading
 * relative hops (`../../`) and query strings, and keeps a short repo-relative path.
 */
export function normaliseSourcePath(raw: string, sourceRoot = ''): string {
  if (typeof raw !== 'string') return '';
  const root = typeof sourceRoot === 'string' ? sourceRoot : '';
  const joined = root ? `${root.replace(/\/+$/, '')}/${raw.replace(/^\/+/, '')}` : raw;
  const cleaned = joined.replace(/[?#].*$/, '').replace(/\\/g, '/');
  const parts: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/') || raw;
}

/** Parses a Source Map v3 JSON string. Returns `null` if invalid or unsupported. */
export function parseSourceMap(json: string): ParsedSourceMap | null {
  if (typeof json !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const version = Object.hasOwn(obj, 'version') ? obj.version : undefined;
  const rawSources = Object.hasOwn(obj, 'sources') ? obj.sources : undefined;
  const rawMappings = Object.hasOwn(obj, 'mappings') ? obj.mappings : undefined;
  if (version !== 3) return null;
  if (!Array.isArray(rawSources) || typeof rawMappings !== 'string') return null;

  const rawSourceRoot = Object.hasOwn(obj, 'sourceRoot') ? obj.sourceRoot : undefined;
  const sourceRoot = typeof rawSourceRoot === 'string' ? rawSourceRoot : '';
  const sources = rawSources.map((s) =>
    typeof s === 'string' ? normaliseSourcePath(s, sourceRoot) : '<unknown>',
  );
  const rawNames = Object.hasOwn(obj, 'names') ? obj.names : undefined;
  const names = Array.isArray(rawNames)
    ? rawNames.map((n) => (typeof n === 'string' ? n : ''))
    : [];

  return {
    sources,
    names,
    lines: decodeMappings(rawMappings),
  };
}

/**
 * Looks up a 1-based `(line, column)` generated position in `map`.
 * Returns the greatest-lower-bound mapping on that generated line, or `null`.
 */
export function lookupPosition(
  map: ParsedSourceMap,
  line1: number,
  column1: number,
): OriginalPosition | null {
  if (
    !map ||
    !Array.isArray(map.lines) ||
    !Array.isArray(map.sources) ||
    !Number.isInteger(line1) ||
    !Number.isInteger(column1) ||
    line1 < 1 ||
    column1 < 1
  ) {
    return null;
  }
  const segments = map.lines[line1 - 1];
  if (!Array.isArray(segments) || segments.length === 0) return null;

  const targetCol = column1 - 1;
  let lo = 0;
  let hi = segments.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const seg = segments[mid] as MappingSegment;
    if (seg.genCol <= targetCol) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return null;

  const match = segments[best] as MappingSegment;
  if (match.source < 0 || match.origLine < 0 || match.origCol < 0) return null;
  const source = map.sources[match.source];
  if (!source) return null;
  const name = match.name >= 0 && Array.isArray(map.names) ? map.names[match.name] : undefined;
  return {
    source,
    line: match.origLine + 1,
    column: match.origCol + 1,
    ...(name ? { name } : {}),
  };
}
