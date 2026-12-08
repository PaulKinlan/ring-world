# 2026-12-08: sourcemaps PR 1 — resolver and private store (Antigravity, Gemini 4 Neon High)

- Implemented the zero-dependency Source Map v3 resolver and private asset store strictly inside `apps/collector/src/sourcemaps/**` (`Refs #37`, `docs/tasks/sourcemaps.md`):
  - `vlq.ts`: ECMA-426 Base64 VLQ decoder (`decodeVlqValue`, `decodeMappings`) with overflow and corrupt-segment guards.
  - `map.ts`: Source Map v3 parser (`parseSourceMap`), repo-relative path normalisation (`normaliseSourcePath`), and binary-search 1-based `(line, column)` lookup (`lookupPosition`).
  - `frames.ts`: V8 and SpiderMonkey/JSC stack frame parser (`parseStackFrame`, `framePathname`) and canonical V8 formatter (`formatResolvedFrame`) compatible with `apps/collector/src/lib/fingerprint.ts`.
  - `store.ts`: Private Worker-only asset prefix (`SOURCEMAP_PREFIX = '/__sourcemaps__'`), public route blocker (`isBlockedSourceMapPath` matching `.map` and `/__sourcemaps__/*`, including percent-encoded variants), traversal-safe `privateMapPath`, and bounded-LRU `createAssetsMapStore` caching hits and misses.
  - `resolve.ts`: `resolveStack(stack, store, { maxFrames })` resolving the top frames on ingest while preserving unmapped frames.
  - `index.ts`: Barrel export.
  - `sourcemaps.test.ts`: 8 unit tests verifying VLQ round-trips, corrupt inputs, Source Map v3 lookups, V8 + SpiderMonkey resolution, cross-build fingerprint equality via `fingerprint()`, public path blocking, traversal rejection, and LRU eviction.
- Verification:
  - `pnpm --filter @arcward/collector typecheck && lint && test`: 9 test files, 88 tests passed in 2.39 s; Biome clean (42 files).
  - `TURBO_SCM_BASE=origin/main pnpm check`: passed (`repo checks passed: layers, imports, determinism, task files`; 3/3 affected Turbo tasks).
- Follow-up wiring (outside `apps/collector/src/sourcemaps/**`, posted on coordination issue #114):
  - `apps/collector/src/router.ts`: return 404 when `isBlockedSourceMapPath(pathname)`.
  - `apps/collector/src/routes/obs.ts`: resolve top frames on error ingest via `createAssetsMapStore(env.ASSETS, ...)`, store both raw `stack` and `resolved_stack`, and compute `fingerprint(msg, resolvedStack ?? rawStack)`.
  - `apps/collector/migrations/2026-12-08-resolved-stack.sql`: `ALTER TABLE errors ADD COLUMN resolved_stack TEXT;`.
  - `apps/collector/scripts/build-for-deploy.mjs`: relocate `apps/web/dist/**/*.map` into `apps/web/dist/__sourcemaps__/` and strip `sourceMappingURL` comments so maps are private Worker-only assets on both production and preview deploys (zero R2 setup or extra deps).
  - `apps/collector/src/worker.test.ts`: end-to-end test verifying 404 on `.map` and `resolved_stack` in D1.
