// Catches a store that was added without registering it, by reading the source (Node).
// The browser test beside this one does the same against a running page; this one also
// sees stores behind flags that are off.
import { describe, expect, it } from 'vitest';
import { ATLAS_DB_NAME, ATLAS_DB_VERSION, ATLAS_STORE_NAME } from '../atlas-store/store.ts';
import { CAIRNS_IDB_NAME, CAIRNS_IDB_STORE, CAIRNS_OPFS_DIR } from '../cairns/store.ts';
import { DIGGING_IDB_NAME, DIGGING_IDB_STORE, DIGGING_OPFS_DIR } from '../digging/store.ts';
import { locationMatches } from './registry.ts';
import { listSaves, SAVE_SPECS } from './stores.ts';
import type { SaveArea } from './types.ts';

// Every source file of the page and the packages, as text. Tests and this folder are left out.
const SOURCES: Record<string, string> = import.meta.glob<string>(
  [
    '../**/*.ts',
    '../../../../packages/*/src/**/*.ts',
    '!**/*.test.ts',
    '!**/*.d.ts',
    '!../save-registry/**',
    '!**/node_modules/**',
  ],
  { query: '?raw', import: 'default', eager: true },
);

/** Storage-looking names in the source that are not stores, each with the reason. */
const NOT_STORAGE = new Map<string, string>([
  ['arcward.app', 'the site address'],
  ['arcward.audio.peekSharedAudioGestureContext', 'a Symbol.for key, in memory only'],
  ['arcward.detmathSeed.bootstrappedScopes', 'a Symbol.for key, in memory only'],
  ['arcward.renderWorker.prewarmedScopes', 'a Symbol.for key, in memory only'],
  ['arcward-testkit-browser-slots', 'a Web Locks name in the test kit'],
]);

const claimed = (name: string, areas?: readonly SaveArea[]): boolean =>
  SAVE_SPECS.some((spec) =>
    spec.locations.some(
      (loc) =>
        (!areas || areas.includes(loc.area)) &&
        // A literal may be a full name, or the prefix constant itself.
        (locationMatches(loc, loc.area, name) || (loc.match === 'prefix' && loc.name === name)),
    ),
  );

const LITERAL = /['"`](arcward[.:-][^'"`\s$]*)/g;
const USES_FILES_OR_DB = /indexedDB|createObjectStore|getDirectory\s*\(|caches\.open|\.caches\b/;
const DIRECT_KEY = /\.(?:getItem|setItem|removeItem)\(\s*['"`]([^'"`$]+)/g;

describe('every store in the source is registered', () => {
  const files = Object.entries(SOURCES);

  it('finds the source', () => {
    expect(files.length).toBeGreaterThan(500);
  });

  it('has no unregistered storage name', () => {
    const missing: string[] = [];
    for (const [path, text] of files) {
      const where = path.replace(/^(\.\.\/)+/, '');
      const filesOrDb = USES_FILES_OR_DB.test(text);
      const candidates = new Set<string>();
      for (const m of text.matchAll(LITERAL)) {
        const name = m[1] as string;
        // Dotted names are storage keys by convention. Colon names are mostly event
        // names; the versioned ones (":v1") and the prefixes (ending ":") are keys.
        if (name.startsWith('arcward.')) candidates.add(name);
        else if (name.startsWith('arcward:') && (/:v\d+(:|$)/.test(name) || name.endsWith(':')))
          candidates.add(name);
        // Hyphen names are databases, folders and caches, but only in files that use them.
        else if (name.startsWith('arcward-') && filesOrDb && !/\.(png|bin|json)$/.test(name))
          candidates.add(name);
      }
      for (const m of text.matchAll(DIRECT_KEY)) candidates.add(m[1] as string);
      for (const name of candidates) {
        if (NOT_STORAGE.has(name) || claimed(name)) continue;
        missing.push(`${where}: ${name}`);
      }
    }
    expect(
      missing,
      'These names look like browser storage and are not in save-registry/stores.ts. ' +
        'Register each one (see apps/web/src/save-registry/README.md), or add it to ' +
        'NOT_STORAGE in this test with the reason.',
    ).toEqual([]);
  });
});

describe('the table matches what the owners export', () => {
  const idb = (name: string) => {
    for (const spec of SAVE_SPECS) {
      const loc = spec.locations.find((l) => l.area === 'idb' && l.name === name);
      if (loc) return loc.idb;
    }
    return undefined;
  };

  it('atlas, cairns and digging', () => {
    expect(idb(ATLAS_DB_NAME)).toEqual({
      version: ATLAS_DB_VERSION,
      stores: [{ name: ATLAS_STORE_NAME, keyPath: 'ringKey' }],
    });
    expect(idb(CAIRNS_IDB_NAME)?.stores[0]?.name).toBe(CAIRNS_IDB_STORE);
    expect(idb(DIGGING_IDB_NAME)?.stores[0]?.name).toBe(DIGGING_IDB_STORE);
    expect(claimed(CAIRNS_OPFS_DIR, ['opfs'])).toBe(true);
    expect(claimed(DIGGING_OPFS_DIR, ['opfs'])).toBe(true);
  });

  it('keeps the private blueprint library on this device and out of world files', () => {
    const owner = 'apps/web/src/sidekick/library';
    const library = SAVE_SPECS.filter((spec) => spec.owner === owner);
    expect(library).toMatchObject([{ kind: 'device', holdsText: true }]);
    expect(library[0]?.locations).toEqual([{ area: 'local', name: 'arcward.blueprints.v1' }]);
    expect(listSaves({ exportedOnly: true }).some((save) => save.owner === owner)).toBe(false);
  });

  it('no name is listed twice', () => {
    const names = SAVE_SPECS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
