// Schema-free content folder loading and sorting helpers so runtime callers can
// tree-shake unused content folders and validation schemas cleanly (#6295).

/** What `import.meta.glob(..., { eager: true })` returns for JSON files. */
export type JsonModules = Record<string, unknown>;

export interface Loaded<T> {
  file: string;
  data: T;
}

function unwrap(mod: unknown): unknown {
  if (typeof mod === 'object' && mod !== null && Object.hasOwn(mod, 'default')) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

function idOf(data: unknown): string | number {
  if (typeof data === 'object' && data !== null && Object.hasOwn(data, 'id')) {
    const id = (data as { id: unknown }).id;
    if (typeof id === 'string' || typeof id === 'number') return id;
  }
  return '';
}

function byId<T extends { id: string | number }>(a: Loaded<T>, b: Loaded<T>): number {
  const x = idOf(a.data);
  const y = idOf(b.data);
  const xFinNum = typeof x === 'number' && Number.isFinite(x);
  const yFinNum = typeof y === 'number' && Number.isFinite(y);
  if (xFinNum && yFinNum) {
    if (x !== y) return x < y ? -1 : 1;
  } else if (xFinNum !== yFinNum) {
    return xFinNum ? -1 : 1;
  } else {
    const sx = String(x);
    const sy = String(y);
    if (sx !== sy) return sx < sy ? -1 : 1;
  }
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

/** Loads and deterministically sorts one folder of globbed JSON modules without schemas. */
export function loadFolder<T extends { id: string | number }>(
  modules: JsonModules | undefined,
): Loaded<T>[] {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return [];
  return Object.entries(modules)
    .map(([file, mod]) => {
      const raw = unwrap(mod);
      // Anything that is not an object is kept as is, so validation reports it with its file name.
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { file, data: raw as T };
      }
      const { $schema: _ignored, ...data } = raw as Record<string, unknown>;
      return { file, data: data as unknown as T };
    })
    .sort(byId);
}

/** Extracts the parsed data records from a loaded folder entry list. */
export function folderData<T>(entries: readonly Loaded<T>[]): T[] {
  return entries.map((entry) => entry.data);
}

/** Formats an arbitrary lookup key safely without interpolating objects or throwing on symbols. */
export function safeKeyText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value;
}
