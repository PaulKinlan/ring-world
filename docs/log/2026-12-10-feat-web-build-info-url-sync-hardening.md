# 2026-12-10 — Core Web `build-info.ts` & `url-sync.ts` Hardening (`apps/web/src/{build-info,url-sync}.ts`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-build-info-url-sync-hardening`

## What I did

Hardened core bare-`/` web metadata and URL sync utilities (`apps/web/src/{build-info.ts,url-sync.ts}`):

1. **`apps/web/src/build-info.ts`**
   - Guarded `resolveWebBuildInfo(env)` against nullish, array, and prototype-inherited `env` objects (`!Array.isArray` + `Object.hasOwn`) and stripped C0/C1/DEL control characters + length caps (`MAX_BUILD_META_CHARS = 64`) on `ARCWARD_BUILD` and `ARCWARD_BUILD_TIME`.
   - Hardened `publishBuildInfoToDocument(doc, info)` against nullish `info`, frozen/read-only `documentElement.dataset` writes (`try/catch`), non-GitHub `commitUrl` values, and protocol-relative (`//...`) `healthUrl` paths.
2. **`apps/web/src/url-sync.ts`**
   - Guarded `throttle(write, minIntervalMs, clock)` against non-function `write` and partial/nullish `clock` objects (`resolveClock`), added `performance` fallback on `realClock.now` and `.unref?.()` on `realClock.setTimeout`.
   - Made `stop()` terminal so subsequent `push()`/`flush()` calls after teardown cannot re-arm timers or emit stale URL updates.
3. **Regression tests (`build-info.test.ts`, `url-sync.test.ts`)**
   - Added unit regression coverage for prototype/nullish/array `env`, control-char stripping, `javascript:`/`//` URL rejection, frozen `dataset` isolation, post-`stop()` no-ops, and non-function `write` / partial `Clock` objects.

## Verification

- `pnpm exec biome check apps/web/src/build-info.ts apps/web/src/build-info.test.ts apps/web/src/url-sync.ts apps/web/src/url-sync.test.ts`: **4 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/build-info.test.ts src/url-sync.test.ts src/skeleton/bundle-diet.test.ts`: **3/3 files, 11/11 PASS (`865 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,178` modules, `1.29 s`)**
