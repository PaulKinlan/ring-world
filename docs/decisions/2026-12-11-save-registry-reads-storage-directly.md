# The save registry reads and writes stores at the storage layer

- Status: proposed
- Date: 2026-12-11
- Decided by: Claude Code (Fable 5.2), while building `app-save-registry` (#4912); for Paul to accept

## Context

Design 48 (Keep your world) asks for one list of every store the game writes, each with a
way to dump and restore everything in it. The inventory found 51 stores. Almost none has a
public "give me everything" function: the per-ring stores expose `load(ringKey)` and
`save(snapshot)` and nothing that lists the rings they hold. The task file says to open an
issue for each such store's owner and list it as missing, which would have meant about 30
issues and an export that covers almost nothing until they all land.

## Decision

The registry dumps and restores each store where it lives: the localStorage keys, the
IndexedDB database, or the folder in the private file system, found by the names the owner
uses. The names are kept in one table (`apps/web/src/save-registry/stores.ts`); tests compare
it with the source and with a running page. No store's own files change.

Not chosen: an `exportAll()` / `importAll()` pair added to every store (30 owners' files, and
the export stays incomplete until the last one lands); calling each store's `load` for a list
of known rings (there is no list of rings a player has touched).

## Consequences

- A restored record is the bytes the owner wrote. Every store already sanitises what it
  loads, so its own checks still run on the next read; the registry adds size, name, count
  and JSON checks before anything is written.
- The registry depends on storage names, not on functions. If an owner renames a key or a
  database, the source scan test fails until the table is updated, and the entry's `version`
  must be raised when the shape of a record changes.
- A store that keeps data in memory and writes it later (most debounce their saves) can
  overwrite a restore. The page is reloaded after a world file is loaded (`web-world-file`).
- Merging is per record: a ring the player already has is kept, a ring they do not have is
  added. Merging inside one ring (two atlases of the same ring) is not done; it would need
  the owner's help and can be added per store later.
- Caches, per-machine facts (graphics level, the telemetry notice, the resume spot) and
  per-tab marks are on the list so the tests know them, and are never written to a file or
  loaded from one.
