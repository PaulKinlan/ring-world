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
- Pending compiled `vite build` asset inspection + Stage 1 off-GPU `pnpm check --strict --browser=none` receipt, then Stage 2 `[chromium-slot]` full `pnpm check --strict`.
