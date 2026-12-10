# 2026-12-10 — Walking-Skeleton Flags & Wire Hardening

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-web-skeleton-flags-wire-hardening`
- **Scope:** `apps/web/src/skeleton/{flags,flags.test,wire,wire.test}.ts`

## What changed

1. **`apps/web/src/skeleton/flags.ts`:**
   - Guarded `flagsOn(names, all)` against non-iterable `names`, non-string entries inside `names`, and nullish/array/inherited-property entries inside `all` (`Object.hasOwn(f, 'name')` and `Object.hasOwn(f, 'defaultEnabled')`).
   - Hardened `applyFlagsStaggered` with `!Array.isArray(opts)` + `Object.hasOwn` (`ownOpt`) across all option fields so inherited `Object.prototype` keys never leak in, guarded non-Set or throwing `immediateNames.has`, guarded non-function `onStop`/`onError`, and skipped malformed/array flag entries cleanly.
2. **`apps/web/src/skeleton/wire.ts`:**
   - Replaced Float64-overflow-prone modular sum in `safeWrappedDeltaS` with overflow-safe `mulModFinite` + `addModFinite` so near-`Number.MAX_VALUE` circumferences and `ts0` values remain finite (`-0 -> 0`).
   - Hardened `viewSpeedMps` against array `pos` inputs (`-0 -> 0`) and `statusText` against `-0` height formatting (`-0.0 m` -> `0.0 m`) and unexpected mode strings.
   - Subscribed `statusLine` to `app.onRingChange` to clear cached `last` position and `speed` across ring transitions (preventing bogus inter-ring speed spikes), guarded missing `parent`/`document`/`dataset`, non-finite `a.x`/`a.y`, and malformed `view` payloads.
   - Hardened `startSkeleton` (`opts` validation, string-only `workerFlags`, null-safe `statusParent`, `try/catch` isolation around `attachBareRootLaunchers`) and `statusMessages` (`dataset`/`firstFrame`/`addEventListener` guards).
3. **Tests (`flags.test.ts`, `wire.test.ts`):**
   - Added regression tests covering non-iterable `names`, inherited/array `opts` and flags, throwing `immediateNames.has`, near-`1e308` wrapped circumference overflow, `-0` height normalization, and array `pos` inputs.

## Verification

- `./node_modules/.bin/biome check apps/web/src/skeleton/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/skeleton/`): **4/4 files, 22/22 PASS (`2.96 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.44 s`)**
