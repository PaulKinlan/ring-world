# 2026-12-14 — fix lazy generator loading in Vite/Rolldown bundles (#6122)

- **Issue:** `#6122` (`Closes #6122`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/fix-6122-lazy-generators-vite-glob`

## Root Cause

`packages/worldgen/src/generators/lazy.ts` gated `import.meta.glob(...)` with `typeof import.meta.glob === 'function'`.
When Vite/Rolldown compiles browser and worker bundles (`vite build`, `startPrebundledBenchServer`, and production Cloudflare builds), it transforms `import.meta.glob(...)` into `Object.assign({ ... })` **without stripping `typeof import.meta.glob === 'function'`**.
At browser/worker runtime `typeof import.meta.glob` is `'undefined'`, so `RAW_LAZY_MODULES` evaluated to `{}`, `LAZY_LOADERS` was empty (`size === 0`), and `ensureWorldGenerator()` silently returned `ringV1Generator` for all 26 pluggable generators (`archipelago-v1`, `cloud-forest-v1`, `terraced-garden-v1`, `redwood-calderas-v1`, `bioluminescent-fjords-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, etc.).

## Fix

- **`packages/worldgen/src/generators/lazy.ts`:** Replaced the `import.meta.glob` ternary with an explicit static dynamic-import `LAZY_LOADERS` `Map` covering all 26 non-default `*-v1.ts` generators. Zero generators are imported eagerly (bare `/` stays free of unused generator code), Vite/Rolldown preserves individual lazy code-split chunks, and raw Node ESM / `workerd` work identically without Vite macro magic.
- **`packages/worldgen/src/generators/lazy.test.ts`:** Added regression test verifying 100% 1:1 coverage against all `*-v1.ts` files on disk and forbidding `typeof import.meta.glob` in `lazy.ts`.

## Verification

- `pnpm --filter @arcward/worldgen typecheck` & `vitest run --project node src/generators/lazy.test.ts`: `5/5` passed (including disk parity across all 26 non-default `*-v1.ts` generators and forbidding `typeof import.meta.glob`).
- `pnpm --filter @arcward/web build`: `3276` modules built cleanly in `2.22 s`; asset inspection across `apps/web/dist/assets/*.js` confirmed `0` remaining `typeof import.meta.glob` guards and `55` generator/loader chunks emitted (`badGlobGuards: 0, lazyLoaderFiles: 55`).
- Pending Stage 1 off-GPU `pnpm check --strict --browser=none` receipt, then Stage 2 `[chromium-slot]` full `pnpm check --strict`.
