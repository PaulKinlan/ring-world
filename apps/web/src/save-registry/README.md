# Save registry

One list of everything the game saves in the browser (task `app-save-registry`, #4912;
design `docs/design/48-keep-your-world.md`). The world file (`.arcward`, #4913) writes what
is on this list and nothing else.

```ts
import { listSaves } from './save-registry/index.ts';

for (const save of listSaves({ exportedOnly: true })) {
  const records = await save.dump();           // everything in that store
  save.validate(records);                      // { ok, problems }, writes nothing
  await save.restore(records, 'replace');      // or 'merge' where save.canMerge
}
```

The page imports this folder lazily via `skeleton/secondary-boot.ts` (`persistence-ui.ts`
and `persistence.ts`), so it is off the bare-`/` initial chunk but wired for secondary boot.

## If a test sent you here

You added something that writes to localStorage, sessionStorage, IndexedDB, the private
file system or Cache Storage. Add one entry to `SAVE_SPECS` in `stores.ts`:

| Field | What to put |
| --- | --- |
| kind | `world` (the player changed a ring), `progress` (found or achieved), `settings`, `device` (true of this machine only), `cache` (can be rebuilt) or `session` (one tab). Only the first three go into a world file. |
| name | Short, lower case, never renamed afterwards: it is the section name in world files. |
| owner | Your folder. |
| locations | Every key, key prefix, database (with its tables and key paths), folder or cache name you use. |
| `perRing`, `holdsText` | One record per ring; records can hold text a person typed. |
| `maxRecordBytes` | Your own size cap, if you have one. |

Name new storage so it starts with `arcward` (keys: `arcward.<feature>.v1`). The tests look
for that. A test that opens its own database or folder puts `-test-` in the name.

If a name the scan found is not storage at all (an address, an event name), add it to
`NOT_STORAGE` in `stores.test.ts` with the reason.

## The tests

- `stores.test.ts` (Node) reads the source of the page and every package and fails on a
  storage-looking name that no entry claims. It sees stores behind flags that are off.
- `completeness.browser.test.ts` starts the default page in Chromium, watches what it
  opens and writes, lists the browser's databases, keys, folders and caches, and fails on
  any that no entry claims.
- `storage.browser.test.ts` saves through a real store, loses the data, restores it from
  the records and loads it back through the store.
- `registry.test.ts` covers the rules: validation, replace, merge, refusals.

## How it works, and its limits

Stores are dumped and restored where they live, by name, without calling into the features
(decision `2026-12-11-save-registry-reads-storage-directly`). Reload the page after a
restore: stores keep data in memory and write it back later. Merge adds records the player
does not have (per ring, per key) and keeps theirs where both exist.
