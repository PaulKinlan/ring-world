# Fix #6161 — Abort `onupgradeneeded` in `openIdbReadonly` (`main-red`)

## Root cause

`openIdbReadonly` in `apps/web/src/exploration-history/sources-idb.ts` called `idb.open(name)` without an `onupgradeneeded` handler for `arcward-atlas`, `arcward-field-journal-v1`, and `arcward-day-postcards`. Whenever those databases did not yet exist (for example when `exploration-history.browser.test.ts` opened the History dialog before `save-registry/storage.browser.test.ts`), Chrome initialized an empty version `1` IndexedDB database with `0` object stores before `db.objectStoreNames.contains(expectedStore)` closed it.

Because `arcward-field-journal-v1` now existed at version `1` without a `journals` object store, `createFieldJournalStore({ forceBackend: 'idb' })` (`idb.open(name, 1)`) did not receive `onupgradeneeded`, hit `NotFoundError` opening the `journals` transaction, and silently fell back to `'mem'`, causing `save-registry/storage.browser.test.ts` (`dump()` expecting `['idb']`) to fail with `expected [] to deeply equal [ 'idb' ]`.

Reproduction on clean `origin/main` (`7e59ac765`):

- `env -u CI pnpm --filter @arcward/web exec vitest run --project chromium-isolated --sequence.shuffle.files --sequence.seed=1 src/exploration-history/exploration-history.browser.test.ts src/save-registry/storage.browser.test.ts` failed at `src/save-registry/storage.browser.test.ts:77` (`AssertionError: expected [] to deeply equal [ 'idb' ]`, `2.37 s`).

## Changes

- `apps/web/src/exploration-history/sources-idb.ts`: In `openIdbReadonly`, attach `req.onupgradeneeded` to abort the upgrade transaction (`req.transaction?.abort()`) so missing databases are never created as empty `v1` schemas, and call `ev?.preventDefault?.()` in `req.onerror` when `abortedUpgrade` caused the expected `AbortError`, returning `{ db: null }` without surfacing a false error. Real IndexedDB open errors (where `onupgradeneeded` did not fire) continue returning `{ db: null, error }`.
- `apps/web/src/exploration-history/exploration-history.test.ts`: Added Node unit coverage verifying `openIdbReadonly` aborts `onupgradeneeded` across `arcward-atlas`, `arcward-field-journal-v1`, `arcward-day-postcards`, and `loadDayPostcardObjectUrl`, prevents default on abort error, leaves `sectionErrors` empty, and still surfaces `sectionErrors` on real open errors.
- `apps/web/src/exploration-history/exploration-history.browser.test.ts`: Added real-Chromium regression test verifying `readExplorationSnapshotFromBrowser` and `loadDayPostcardObjectUrl` do not create empty `v1` databases when absent, and subsequent `createFieldJournalStore({ forceBackend: 'idb' })` stays on `'idb'` and dumps `['idb']` cleanly.

## Verification

- `apps/web/src/exploration-history/exploration-history.test.ts` (`vitest --project node`): `7 passed (7)` in `145 ms`.
- `pnpm --filter @arcward/web lint`: `1738` files checked in `460 ms`, `0` fixes.
- `pnpm --filter @arcward/web typecheck`: `0` errors (`tsconfig.json` and `tsconfig.node.json`).
- Full off-GPU Stage 1 (`pnpm check --strict --browser=none`) and real-Chromium Stage 2 (`pnpm check --strict`) results are recorded on the pull request comments for this fix.
