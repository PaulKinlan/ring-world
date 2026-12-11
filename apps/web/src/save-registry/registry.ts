// The list itself: registerSave, listSaves, and matching a name found in the browser
// against the registered locations.
import {
  isExportedKind,
  type ObservedStore,
  type SaveArea,
  type SaveDefinition,
  type SaveLocation,
} from './types.ts';

const NAME_RE = /^[a-z][a-z0-9-]{0,47}$/;

export interface SaveRegistry {
  /** Adds a store. Throws on a bad or duplicate name, or a location already claimed. */
  registerSave(def: SaveDefinition): void;
  /** Every registered store, sorted by name. `exportedOnly` leaves out caches and the like. */
  listSaves(filter?: { exportedOnly?: boolean }): SaveDefinition[];
  getSave(name: string): SaveDefinition | undefined;
  /** The store that claims this name in this area, if any. */
  ownerOf(area: SaveArea, name: string): SaveDefinition | undefined;
  /** The observed names no registration claims. */
  findUnregistered(observed: readonly ObservedStore[]): ObservedStore[];
}

/** True when the location covers the name. */
export function locationMatches(loc: SaveLocation, area: SaveArea, name: string): boolean {
  if (loc.area !== area) return false;
  return loc.match === 'prefix' ? name.startsWith(loc.name) : name === loc.name;
}

/** True when two locations could both cover one name. */
function locationsOverlap(a: SaveLocation, b: SaveLocation): boolean {
  if (a.area !== b.area) return false;
  const ap = a.match === 'prefix';
  const bp = b.match === 'prefix';
  if (ap && bp) return a.name.startsWith(b.name) || b.name.startsWith(a.name);
  if (ap) return b.name.startsWith(a.name);
  if (bp) return a.name.startsWith(b.name);
  return a.name === b.name;
}

export function createSaveRegistry(): SaveRegistry {
  const byName = new Map<string, SaveDefinition>();

  const ownerOf = (area: SaveArea, name: string): SaveDefinition | undefined => {
    for (const def of byName.values()) {
      if (def.locations.some((loc) => locationMatches(loc, area, name))) return def;
    }
    return undefined;
  };

  return {
    registerSave(def) {
      if (!def || typeof def !== 'object') throw new TypeError('registerSave: no definition');
      if (typeof def.name !== 'string' || !NAME_RE.test(def.name)) {
        throw new TypeError(`registerSave: bad name ${JSON.stringify(def.name)}`);
      }
      if (byName.has(def.name)) throw new Error(`registerSave: "${def.name}" is already there`);
      if (!Number.isInteger(def.version) || def.version < 1) {
        throw new TypeError(`registerSave: "${def.name}" needs a whole version of 1 or more`);
      }
      if (!Array.isArray(def.locations) || def.locations.length === 0) {
        throw new TypeError(`registerSave: "${def.name}" names no location`);
      }
      for (const loc of def.locations) {
        if (typeof loc.name !== 'string' || loc.name.length === 0) {
          throw new TypeError(`registerSave: "${def.name}" has a location with no name`);
        }
        if (loc.area === 'idb' && isExportedKind(def.kind) && !loc.idb) {
          throw new TypeError(`registerSave: "${def.name}" database ${loc.name} has no schema`);
        }
        for (const other of byName.values()) {
          const clash = other.locations.find((o) => locationsOverlap(o, loc));
          if (clash) {
            throw new Error(
              `registerSave: "${def.name}" claims ${loc.area} ${loc.name}, which "${other.name}" already claims`,
            );
          }
        }
      }
      for (const fn of ['dump', 'validate', 'restore'] as const) {
        if (typeof def[fn] !== 'function') {
          throw new TypeError(`registerSave: "${def.name}" has no ${fn}()`);
        }
      }
      byName.set(def.name, def);
    },
    listSaves(filter) {
      const all = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
      return filter?.exportedOnly ? all.filter((d) => isExportedKind(d.kind)) : all;
    },
    getSave: (name) => byName.get(name),
    ownerOf,
    findUnregistered(observed) {
      return observed.filter((o) => ownerOf(o.area, o.name) === undefined);
    },
  };
}
