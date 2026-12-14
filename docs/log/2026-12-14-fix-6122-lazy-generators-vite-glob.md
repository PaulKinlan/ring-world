# 2026-12-14 — fix lazy generator loading in Vite/Rolldown bundles (#6122)

- **Issue:** `#6122` (`Closes #6122`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/fix-6122-lazy-generators-vite-glob`

## Root Cause

`packages/worldgen/src/generators/lazy.ts` gated `import.meta.glob(...)` with `typeof import.meta.glob === 'function'`.
When Vite/Rolldown compiles browser and worker bundles (`vite build`, `startPrebundledBenchServer`, and production Cloudflare builds), it transforms `import.meta.glob(...)` into `Object.assign({ ... })` **without stripping `typeof import.meta.glob === 'function'`**.
At browser/worker runtime `typeof import.meta.glob` is `'undefined'`, so `RAW_LAZY_MODULES` evaluated to `{}`, `LAZY_LOADERS` was empty (`size === 0`), and `ensureWorldGenerator()` silently returned `ringV1Generator` for all 26 pluggable generators (`archipelago-v1`, `cloud-forest-v1`, `terraced-garden-v1`, `redwood-calderas-v1`, `bioluminescent-fjords-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, etc.).

## Fix

- **`packages/worldgen/src/generators/lazy.ts`:** Removed the `typeof import.meta.glob === 'function'` guard around `import.meta.glob(...)` and wrapped the unguarded macro call in `try { RAW_LAZY_MODULES = import.meta.glob(...); } catch { RAW_LAZY_MODULES = {}; }` so Vite/Rolldown expands `Object.assign({ ... })` unconditionally in browser and worker bundles while raw Node imports outside Vite degrade gracefully without crashing (`registerAllWorldGenerators()` stays available for Node/`workerd`).
- **`packages/worldgen/src/generators/lazy.test.ts`:** Added regression test verifying 100% 1:1 coverage against all `*-v1.ts` files on disk and forbidding `typeof import.meta.glob` guards in `lazy.ts`.

## Verification

- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/lazy.test.ts`: `5/5` passed.
- `pnpm --filter @arcward/web build` (`3276` modules in `2.22 s`) + compiled `apps/web/dist/assets/*.js` inspection: `badGlobGuards: 0`, `lazyLoaderFiles: 9`.
- Raw Node ESM import of `packages/worldgen/src/generators/lazy.ts`: succeeded without crashing (`meta: 1`).
- Stage 1 off-GPU `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on `c5fc36e48`: passed in `102 s` (`repo checks` `23/23`, `14/14` uncached tasks, `bundle-budget: passed`).
- Stage 2 Metal 3 strict `pnpm check --strict` runs on the final pushed commit and is recorded on `PR #6123`.
