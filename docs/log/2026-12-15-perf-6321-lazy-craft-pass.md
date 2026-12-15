# 2026-12-15 — Move dormant CraftPass out of default-passes (`Closes #6321`)

- **Branch:** `antigravity/perf-6321-lazy-craft-pass` (base: `origin/main` `0299f09bf`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/frame/default-passes.ts`, `packages/render/src/frame/passes-lazy.ts`, `packages/render/src/frame/passes-lazy.test.ts`, `docs/log/2026-12-15-perf-6321-lazy-craft-pass.md`

## Problem & Baseline

- Baseline `origin/main@0299f09bf` `apps/web` build:
  - `default-passes-DHmFNsuR.js`: `2,471,905 B` raw / `746,658 B` gzip.
- `packages/render/src/frame/default-passes.ts` eagerly bundles `../craft/pass.ts` (`CraftPass`, `particles.ts`, `wasm`, `craft.wgsl`) inside `DEFAULT_PASS_MODULES` (`DEFAULT_BOOT_PASS_IDS` / `!../craft/pass.ts` negative glob in `passes-lazy.ts`), even though Craft stays dormant on bare `/` until activated (`KeyG`, telemetry, or `?flags=craft`).
