# 2026-12-09 — Fix #2110: `@arcward/transport` `heap.ts`, `snapshot.ts` & `port.ts` guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Issue:** #2110  
**Branch:** `antigravity/fix-2110-transport-guards`

## What changed
- `packages/transport/src/heap.ts` (`IndexedHeap`):
  - Wrapped `#up` and `#down` sift loops in `try { ... } finally { items[i] = item; item.heapIndex = i; }` so a throwing `less()` comparator never leaves duplicate items or broken `heapIndex` invariants.
  - Validated `typeof less === 'function'` in the constructor (`RangeError`), guarded nullish `item` in `push()` (`RangeError`) and `has()`/`update()`/`remove()` (`false` / no-op), and tightened `has()` index bounds check.
- `packages/transport/src/snapshot.ts` (`SnapshotWriter`, `SnapshotReader`):
  - Rejected `msg.v !== PROTOCOL_VERSION` unconditionally in `SnapshotReader.receive()` (previously gated behind `import.meta.env.DEV`, silently accepting wrong versions in production).
  - Validated `source === null || isShared(source)` in `SnapshotReader` so passing a plain `ArrayBuffer` throws `RangeError` instead of falsely setting `shared = true`.
  - Validated `buffer`, `opts`/`opts.name`, `opts.ports`, and `fn` (`RangeError` instead of `TypeError`) across `SnapshotWriter` and `SnapshotReader`, and guarded `ev?.data` in `SnapshotReader.listen()`.
- `packages/transport/src/port.ts` (`listen`, `errorText`):
  - Validated `port` and `fn` (`RangeError`), rolled back `removeEventListener` if `port.start?.()` throws, and made the returned unsubscribe callback idempotent and error-isolated.
  - Guarded `errorText()` against null-prototype (`Object.create(null)`) and throwing-`toString()` objects.
- `packages/transport/src/heap.test.ts` & `packages/transport/src/snapshot.browser.test.ts`:
  - Added TDD regression tests covering comparator throws, `listen()` rollback, `errorText()` edge cases, plain-`ArrayBuffer` shared source rejection, and wrong-version snapshot rejection.

## Verification
- TDD: before patching, all 3 new tests in `heap.test.ts` failed (`new IndexedHeap(null)` did not throw, `listen()` leaked listener on `start()` throw, `SnapshotWriter(buf, null)` threw `TypeError`).
- After patching:
  - `@arcward/transport` Node tests (`heap.test.ts`, `index.test.ts`, `stress.test.ts`, `lifecycle.test.ts`): **4/4 files, 18/18 tests PASS** (`355 ms`)
  - `@arcward/transport` Chromium `chromium-isolated` (`snapshot.browser.test.ts`): **1/1 file, 4/4 tests PASS** (`327 ms`, `reads=15874, torn=0, distinct=9800`)
  - `@arcward/transport` `tsc --noEmit`: PASS
  - `biome check packages/transport/src/{heap,snapshot,port,heap.test,snapshot.browser.test}.ts`: PASS (`0` issues)
  - `node tools/check/src/cli.ts`: PASS
