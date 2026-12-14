import type { ContentIssue, JsonModules, Loaded } from '../load.ts';
import { assertSupported, checkSchema, type Schema } from '../schema-check.ts';
import waterLookSchema from '../schemas/water-look.schema.json' with { type: 'json' };
import type { WaterLook } from './types.ts';

export const WATER_LOOK_SCHEMA: Schema = waterLookSchema as Schema;
let waterSchemaChecked = false;

function ensureWaterSchemaSupported(): void {
  if (waterSchemaChecked) return;
  assertSupported(WATER_LOOK_SCHEMA);
  waterSchemaChecked = true;
}

/** The look every province uses when its style names none, or names one that does not exist. */
export const DEFAULT_WATER_LOOK = 'default';

export interface LoadedWaterLooks {
  /** All looks, sorted by ASCII key. */
  readonly looks: readonly WaterLook[];
  /** Raw file entries in the same order, for validation messages. */
  readonly files: readonly Loaded<WaterLook>[];
  /** Index into `looks` by key. */
  readonly byKey: ReadonlyMap<string, WaterLook>;
}

/** What the cross-file checks need to know about province styles. */
export interface WaterLookRefs {
  readonly provinceStyles: readonly { readonly id: string; readonly waterLook?: string }[];
}

function unwrap(mod: unknown): unknown {
  if (typeof mod === 'object' && mod !== null && Object.hasOwn(mod, 'default')) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

function keyOf(data: unknown): string {
  if (typeof data === 'object' && data !== null && Object.hasOwn(data, 'key')) {
    const key = (data as { key: unknown }).key;
    if (typeof key === 'string') return key;
  }
  return '';
}

function baseName(file: string): string {
  if (typeof file !== 'string') return '';
  return (file.split(/[/\\]/).pop() ?? file).replace(/\.json$/, '');
}

/** Loads globbed water-look JSON modules, sorted by ASCII key (determinism). Does not validate. */
export function loadWaterLooks(modules: JsonModules): LoadedWaterLooks {
  const entries =
    modules && typeof modules === 'object' && !Array.isArray(modules)
      ? Object.entries(modules)
      : [];
  const files: Loaded<WaterLook>[] = entries
    .map(([file, mod]) => {
      const raw = unwrap(mod);
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { file, data: raw as WaterLook };
      }
      const { $schema: _ignored, ...data } = raw as Record<string, unknown>;
      return { file, data: data as unknown as WaterLook };
    })
    .sort((a, b) => {
      const x = keyOf(a.data);
      const y = keyOf(b.data);
      if (x !== y) return x < y ? -1 : 1;
      return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
    });
  const looks = Object.freeze(files.map((f) => f.data));
  const byKey = new Map<string, WaterLook>();
  for (const look of looks) {
    const k = keyOf(look);
    if (k && !byKey.has(k)) byKey.set(k, look);
  }
  return { looks, files: Object.freeze(files), byKey };
}

/**
 * Checks every water look against its schema and the cross-file rules: unique keys,
 * file names that match keys, a `default` look, and every province style's
 * `waterLook` naming a look that exists. Returns an empty list when all is well.
 */
export function validateWaterLooks(loaded: LoadedWaterLooks, refs: WaterLookRefs): ContentIssue[] {
  const issues: ContentIssue[] = [];
  const add = (file: string, message: string) => issues.push({ file, message });
  if (
    !loaded ||
    typeof loaded !== 'object' ||
    Array.isArray(loaded) ||
    !Array.isArray(loaded.files)
  ) {
    add('water/', 'loaded water looks missing');
    return issues;
  }

  ensureWaterSchemaSupported();
  for (const entry of loaded.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      add('water/', 'malformed loaded water look entry');
      continue;
    }
    const file = typeof entry.file === 'string' ? entry.file : 'water/';
    for (const m of checkSchema(entry.data, WATER_LOOK_SCHEMA)) add(file, m);
  }
  if (issues.length > 0) return issues;

  const seen = new Map<string, string>();
  for (const { file, data } of loaded.files) {
    const prev = seen.get(data.key);
    if (prev !== undefined) add(file, `key ${JSON.stringify(data.key)} is already used by ${prev}`);
    seen.set(data.key, file);
    if (baseName(file) !== data.key)
      add(file, `file name must be "${data.key}.json" to match its key`);
  }

  const hasKey = (k: string): boolean =>
    loaded.byKey instanceof Map ? loaded.byKey.has(k) : seen.has(k);

  if (!hasKey(DEFAULT_WATER_LOOK)) {
    add('water/', `there must be a "${DEFAULT_WATER_LOOK}" water look for styles that name none`);
  }

  const safeRefs = refs && typeof refs === 'object' && !Array.isArray(refs) ? refs : undefined;
  const refStyles =
    safeRefs && Object.hasOwn(safeRefs, 'provinceStyles') && Array.isArray(safeRefs.provinceStyles)
      ? safeRefs.provinceStyles
      : [];
  for (const ps of refStyles) {
    // A malformed style file (e.g. `null`) is reported by the province-style checks; skip it here.
    if (typeof ps !== 'object' || ps === null || Array.isArray(ps)) continue;
    const waterLook = Object.hasOwn(ps, 'waterLook') ? ps.waterLook : undefined;
    if (waterLook !== undefined && (typeof waterLook !== 'string' || !hasKey(waterLook))) {
      add(
        `province-styles/${typeof ps.id === 'string' ? ps.id : 'unknown'}.json`,
        `waterLook: no water look "${String(waterLook)}"`,
      );
    }
  }
  return issues;
}

/**
 * The look for a province style: the one its `waterLook` names, else `default`.
 * An unknown style id also gets `default`.
 */
export function resolveWaterLook(
  loaded: LoadedWaterLooks,
  refs: WaterLookRefs,
  provinceStyleKey: string,
): WaterLook {
  if (
    !loaded ||
    typeof loaded !== 'object' ||
    Array.isArray(loaded) ||
    !(loaded.byKey instanceof Map)
  ) {
    throw new Error(`no "${DEFAULT_WATER_LOOK}" water look`);
  }
  const safeRefs = refs && typeof refs === 'object' && !Array.isArray(refs) ? refs : undefined;
  const refStyles =
    safeRefs && Object.hasOwn(safeRefs, 'provinceStyles') && Array.isArray(safeRefs.provinceStyles)
      ? safeRefs.provinceStyles
      : [];
  const match =
    typeof provinceStyleKey === 'string'
      ? refStyles.find(
          (p) =>
            p &&
            typeof p === 'object' &&
            !Array.isArray(p) &&
            Object.hasOwn(p, 'id') &&
            p.id === provinceStyleKey,
        )
      : undefined;
  const named =
    match && Object.hasOwn(match, 'waterLook') && typeof match.waterLook === 'string'
      ? match.waterLook
      : undefined;
  const look =
    (named !== undefined ? loaded.byKey.get(named) : undefined) ??
    loaded.byKey.get(DEFAULT_WATER_LOOK);
  if (!look) throw new Error(`no "${DEFAULT_WATER_LOOK}" water look`);
  return look;
}
