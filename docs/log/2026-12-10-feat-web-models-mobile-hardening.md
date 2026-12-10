# 2026-12-10 — Web Models & Mobile Quality/Shell Hardening (PR #152)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Branch:** `antigravity/feat-web-models-mobile-hardening`
- **Scope:** `apps/web/src/models/{packer,tile-cache,render-bridge,boot,render-bridge.test}.ts`, `apps/web/src/mobile/{shell,quality/governor,quality/tier,quality/unsupported,quality/governor.test}.ts`

## What Was Fixed & Hardened

1. **`apps/web/src/models/{packer,tile-cache,render-bridge,boot}.ts`:**
   - Exported overflow-safe `wrapModelSiteAbsS` & `safeModelSiteDeltaS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`) wired into `packModelInstancesInto`.
   - Fixed prototype-key leaks in `selectModelIndexForSite` (`Object.hasOwn(manifestIndex.byKind, site.modelKind)`) and `appendCraftModelInstance` (`Object.hasOwn(CRAFT_MODEL_IDS, tier)` & `Object.hasOwn(CRAFT_MODEL_PLACEMENT, tier)`); guarded `opts.maxDistM: NaN` / `opts.maxInstances: NaN` / negative `count` / non-`Float32Array` `out` / array `opts`/`camera`/`craft` (`safeOpts`, `0` raw `opts.` leaks).
   - Bounded `ModelSiteTileCache` `maxTiles` (`MAX_MODEL_SITE_TILES = 1024`) and `radiusM` (`MAX_MODEL_SITE_RADIUS_M = 8192`) to prevent unbounded tile loops on extreme options; guarded nullish/array `opts`/`spec`/`camera`, non-function `query`, and isolated `obs.error`/`obs.hist`.
   - Fixed `takesModels`/`takesExternalCraftModel` null-pass `TypeError` crashes in `render-bridge.ts`; exported `MAX_MODELS_RING_KEY_CHARS = 256`; enforced `!Array.isArray` + `Object.hasOwn` across `isModelsPortMessage` & `onPortMessage`; isolated `obs.error`/`baseHooks`/port/scope/sender.
   - Hardened `attachModels` with `safeOpts` (`0` raw `opts.` leaks), `sanitizeBaseUrl` (C0/DEL/C1 rejection), `res.body?.cancel?.()` on rejected fetches, `Object.hasOwn` in `isValidManifest`, and isolated camera/ring/telemetry hooks.
2. **`apps/web/src/mobile/{shell,quality/governor,quality/tier,quality/unsupported}.ts`:**
   - Guarded nullish/array `opts` (`safeOpts`, `0` raw `opts.` leaks) and `-0 -> 0` in `createResolutionGovernor`.
   - Hardened `browserTierEnv`, `configureTier`, and `applyTier` with `safeOpts`, `Object.hasOwn` + `!Array.isArray` on fatal worker messages & obs records, and isolated `matchMedia`/`addEventListener`/`addSink`/`obs.event`.
   - Hardened `unsupportedText` & `showUnsupported` against nullish/array `browser`/`opts` and headless `!doc`.
   - Exported `MOBILE_SHELL_CSS` adding `:focus-visible` outlines, all 5 Clean View selectors for `.aw-mobile-hint`/`.aw-mobile-full`, and `@media (forced-colors: active)` (`forced-color-adjust: auto`, zero `!important`), plus `safeOpts` (`0` raw `opts.` leaks).

## Verification
- `./node_modules/.bin/biome check apps/web/src/models/ apps/web/src/mobile/`: **14 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/models/ src/mobile/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 30/30 PASS (`1.29 s`; `modelSitesFor = 0.0015 ms/tile`, budget `1.0 ms/tile`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.43 s`)**
