# 2026-12-15 — Prune Unused `unified-worklet` Audio Prototype (`#6450`, `#5374`)

- **Role:** `[antigravity render-terrain]`
- **Branch:** `antigravity/chore-6450-prune-unified-worklet` (off `origin/main@5c3826ada`)
- **Issue:** Closes `#6450` (`#5374` #5 bloat pruning)

## Summary
- Audited dormant/0-caller modules across `@arcward/audio`, `@arcward/render`, and `apps/web` on `origin/main`:
  - `packages/audio/src/unified-worklet/**` (`13` files, `3,575` LOC incl. `.wat`, `176 KB` on disk, `3,075 B` dedicated `unified-worklet-kernel.wasm`, plus `voice.ts: 740` in `god-files-allowlist.json`) had **`0` runtime callers** anywhere in `apps/web/` (omitted from `apps/web/dist` per `apps/web/dev/worklet-dist.test.ts:268`).
  - `apps/web/src/audio-director/` standardized on lazy per-feature AudioWorklets via `AudioDirectorEngineLoaders` and consolidated `dsp-wasm/noise-svf-simd` engines.
- Pruned `packages/audio/src/unified-worklet/**` cleanly:
  - Deleted `packages/audio/src/unified-worklet/**` (`13` files).
  - Regenerated `packages/audio/src/index.ts` via `tools/check/src/exports-cli.ts` (`export * from './unified-worklet/public.ts'` removed).
  - Removed `unified-worklet` references from `packages/audio/src/{workbench.test,worklets.test,all-worklets.browser.test,biome-voices.bench,dsp-core.bench}.ts`, `apps/web/src/audio/worklet-dist.test.ts` (`37 -> 36`), and `tools/check/src/ratchets/god-files-allowlist.json` (`"packages/audio/src/unified-worklet/voice.ts": 740`).
  - Left `apps/web/dev/worklet-dist.test.ts:264` `jsAssets` cap untouched.
