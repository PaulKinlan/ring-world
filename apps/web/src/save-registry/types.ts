// Types of the save registry (task app-save-registry, #4912; design 48 "Keep your world").
// One entry per store the game writes in the browser. Nothing here touches storage.

/** Where a store lives in the browser. */
export type SaveArea = 'local' | 'session' | 'idb' | 'opfs' | 'cache';

/**
 * What a store is for. Only the first three kinds go into a world file:
 * - `world`: what the player changed in a ring (digging, building, cairns, markings).
 * - `progress`: what the player found or achieved (atlas, journals, bookmarks, bests).
 * - `settings`: how the player likes the game (options, accessibility, volumes).
 * - `device`: facts about this machine or this browser profile (graphics level, the
 *   telemetry notice). Never exported: they are wrong on another machine, and a file
 *   from someone else must not answer the telemetry notice for you.
 * - `cache`: can be rebuilt (generated tiles, cached assets). Never exported.
 * - `session`: lives for one tab or one run. Never exported.
 */
export type SaveKind = 'world' | 'progress' | 'settings' | 'device' | 'cache' | 'session';

/** One object store of an IndexedDB database, as its owner creates it. */
export interface IdbStoreSchema {
  readonly name: string;
  /** The owner's `keyPath`, or `null` when keys are passed beside the value. */
  readonly keyPath: string | null;
}

/**
 * A name the store uses in one storage area. `local` and `session`: a key. `idb`: a
 * database name. `opfs`: the name of a file or folder at the root of the private file
 * system. `cache`: a Cache Storage bucket name.
 */
export interface SaveLocation {
  readonly area: SaveArea;
  readonly name: string;
  /** `prefix`: every name that starts with `name` (per-ring keys). Default `exact`. */
  readonly match?: 'exact' | 'prefix';
  /** `idb` only: the version and object stores the owner creates. Needed to restore. */
  readonly idb?: { readonly version: number; readonly stores: readonly IdbStoreSchema[] };
}

/** One thing read from, or to be written to, a store. */
export type SaveRecord =
  | { readonly area: 'local'; readonly key: string; readonly value: string }
  | {
      readonly area: 'idb';
      readonly db: string;
      readonly store: string;
      readonly key: string | number;
      /** A structured-clone value, exactly as the owner stored it. */
      readonly value: unknown;
    }
  | {
      readonly area: 'opfs';
      /** Path from the root of the private file system, `/` separated. */
      readonly path: string;
      readonly bytes: Uint8Array;
    };

/** `replace`: the store ends up holding exactly the records. `merge`: add what is missing. */
export type RestoreMode = 'replace' | 'merge';

export interface ValidationResult {
  readonly ok: boolean;
  /** Plain sentences, one per problem. Empty when `ok`. */
  readonly problems: readonly string[];
}

export interface RestoreReport {
  /** Records written. */
  readonly written: number;
  /** `merge` only: records left out because the player already had one there. */
  readonly kept: number;
  /** `replace` only: records the player had that were removed. */
  readonly removed: number;
}

/** What `registerSave` takes: the shape the task file names, plus what the tests need. */
export interface SaveDefinition {
  /** Stable id, also the section name in a world file. Never rename one. */
  readonly name: string;
  /** Version of the records' shape. Raise it when the owner changes what it stores. */
  readonly version: number;
  readonly kind: SaveKind;
  /** Folder that owns the store, from the repo root. */
  readonly owner: string;
  /** One line for people: what is in it. */
  readonly holds: string;
  /** Every name the store uses. The completeness tests match against these. */
  readonly locations: readonly SaveLocation[];
  /** True when records can hold text a person typed (notes, names). */
  readonly holdsText: boolean;
  /** True when there is one record per ring. */
  readonly perRing: boolean;
  /** True when `restore(…, 'merge')` is allowed. */
  readonly canMerge: boolean;
  /** Everything in the store right now. Empty for kinds that are never exported. */
  dump(): Promise<SaveRecord[]>;
  /** Checks records without writing anything. `restore` runs it first. */
  validate(records: readonly SaveRecord[]): ValidationResult;
  /** Writes records. Rejects, having written nothing, when `validate` fails. */
  restore(records: readonly SaveRecord[], mode: RestoreMode): Promise<RestoreReport>;
}

/** Something found in the browser: an area and the name used there. */
export interface ObservedStore {
  readonly area: SaveArea;
  readonly name: string;
}

/** The parts of the browser the registry uses. Tests pass their own. */
export interface SaveEnv {
  readonly local?: Storage | null;
  readonly session?: Storage | null;
  readonly idb?: IDBFactory | null;
  /** Resolves the root of the private file system, or `null` when there is none. */
  readonly opfsRoot?: (() => Promise<FileSystemDirectoryHandle | null>) | null;
  readonly caches?: CacheStorage | null;
}

/** True for the kinds that go into a world file. */
export function isExportedKind(kind: SaveKind): boolean {
  return kind === 'world' || kind === 'progress' || kind === 'settings';
}
