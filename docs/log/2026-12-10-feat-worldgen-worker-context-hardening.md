# 2026-12-10 — `@arcward/worldgen` Worker & `RingContext` Lifecycle, Prototype & Batch Buffer Hardening (PR `#139`)

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-worldgen-worker-context-hardening`
- **Owned files touched:**
  - `packages/worldgen/src/worker.ts`
  - `packages/worldgen/src/worker.test.ts`
  - `packages/worldgen/src/context/ring-context.ts`
  - `packages/worldgen/src/context/ring-context.test.ts`
  - `docs/log/2026-12-10-feat-worldgen-worker-context-hardening.md`

## What changed & bugs fixed

1. **`packages/worldgen/src/worker.ts`:**
   - Guarded `registerJobHandlers(modules)` and `startWorldgenWorker(scope, handlers)` against nullish/array/non-Map inputs with descriptive `RangeError`s.
   - Replaced prototype-walking `'jobs' in m && 'index' in m` with `isPlainRecord(m)` + `Object.hasOwn` across `init`, `setRing`, and `GenJob` payloads; enforced `Number.isSafeInteger(msg.index)` and `isPlainRecord(m.spec)` / `isPlainRecord(job)` (rejecting arrays and inherited fields).
   - Isolated `onError` and `onRejection` event property reads inside `try/catch` and added `stopped` guards inside scope/job message callbacks so post-`stop()` messages never run handlers against cleared contexts.
2. **`packages/worldgen/src/context/ring-context.ts`:**
   - Guarded `ringContext(spec)` against array specs, prototype-inherited `seed`/`gen`, whitespace-only or colon-containing `gen`, and non-finite `builderPeriodS`.
   - Guarded `provincePeriodSOf()`, `evalBuilderRowTerms()`, `sampleProvinceInto()`, `sampleProvinceBatch()`, and `provinceBlendAt()` against array `spec`/`ctx`, nullish/malformed `out` buffers, non-finite/fractional `count`, and missing/non-TypedArray batch buffers.
3. **Tests (`packages/worldgen/src/worker.test.ts`, `packages/worldgen/src/context/ring-context.test.ts`):**
   - Added regression tests covering invalid `registerJobHandlers`/`startWorldgenWorker` args, prototype-inherited `init` keys, non-safe-integer `index`, throwing `ErrorEvent`/`PromiseRejectionEvent` getters, array `setRing`/`GenJob` payloads, array/inherited `ringContext` specs, colon `gen`, malformed `out` buffers, and nullish/infinite `sampleProvinceBatch` calls.

## Verification

- `pnpm exec biome check packages/worldgen/src/worker.ts packages/worldgen/src/worker.test.ts packages/worldgen/src/context/ring-context.ts packages/worldgen/src/context/ring-context.test.ts`: **4 files, 0 issues**
- `pnpm exec tsc -p packages/worldgen/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/worldgen` Node Vitest (`src/worker.test.ts src/context/`): **3/3 files, 13/13 PASS (`991 ms`; WASM parity `5.06x`/`4.15x`/`2.00x`)**
