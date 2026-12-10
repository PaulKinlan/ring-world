# 2026-12-10: Bundle all 24 AudioWorklet loaders via `?worker&url` (`#4780`)

Tool: Antigravity (`gemini-flash-next`). Issue: `#4780`. PR: `#4782`.

## Root cause

**24 of 37** AudioWorklet loaders in `packages/audio/src/*/start.ts` resolved `./worklet.ts` with `new URL('./worklet.ts', import.meta.url).href` instead of Vite's `?worker&url` import (`import WORKLET_URL from './worklet.ts?worker&url'`, used by the other 13 modules and documented in `packages/audio/AGENTS.md`):

- **23 loaders >= 4,096 B** emitted verbatim copies of raw TypeScript source into `apps/web/dist/assets/worklet-*.ts` (`4,356`–`6,832 B`, containing TypeScript syntax and unresolved `./engine.ts`/`./types.ts`/`./shared.ts`/`./voice.ts` imports), which Cloudflare Assets serves with `Content-Type: video/mp2t` and `X-Content-Type-Options: nosniff`.
- **1 loader (`packages/audio/src/music/start.ts`, `3,141 B` < 4,096 B `assetsInlineLimit`)** was base64-inlined into the main JS chunk as `data:video/mp2t;base64,...`, causing `audioWorklet.addModule(url)` to reject silently and fall back to offline `AudioBuffer` blooms.
- **0 of those 24 modules** had `.browser.test.ts` Chromium `addModule` test coverage (unit tests passed `mock://...` `workletUrl`).

## Changes

- Switched all **24** `packages/audio/src/*/start.ts` loaders to static `import WORKLET_URL from './worklet.ts?worker&url'` (`musicWorkletUrl` in `music/start.ts`), keeping `opts?.workletUrl` overrides intact so existing unit tests keep passing unchanged:
  - 16 former top-level `WORKLET_URL` modules: `alpine-glacier`, `beacon-chimes`, `biome-ambience`, `builders-gate`, `cylinder-resonance`, `desert-canyon`, `excavation-bed`, `habitat-acoustics`, `maglev-transit`, `shelter-hearth`, `soaring-wind`, `storm-audio`, `traversal-audio`, `unified-worklet`, `volcanic-geothermal`, `water-acoustics`.
  - 7 former `defaultWorkletUrl()` modules: `aurora-choir`, `cave-drip`, `coral-lagoon`, `obsidian-steppe`, `redwood-canopy`, `salar-saltflats`, `tidal-estuary`.
  - 1 former inline `try { new URL('./worklet.ts', import.meta.url).href }` module: `music`.
- Added source invariant guard `apps/web/src/audio/worklet-dist.test.ts` asserting all `37` `audioWorklet.addModule` loaders in `packages/audio/src/` use Vite `?worker&url` and 0 use raw `new URL(..., import.meta.url)`.
- Added production build guard `apps/web/dev/worklet-dist.test.ts` running an isolated `viteBuild` into `os.tmpdir()` and asserting `0` emitted `.ts` files, `0` `video/mp2t` URIs across JS chunks, and `37` self-contained `(worklet|wind)-*.js` bundles with `0` cross-chunk static `import` statements.
- Added Chromium browser test `packages/audio/src/all-worklets.browser.test.ts` loading all `23` `start*` worklet processors in `OfflineAudioContext` + rendering finite audio, and verifying `createAmbientMusicController` boots `arcward-music` on a live `AudioContext` (`stats.blocks > 0`, `stats.active === true`).

## Verification

- `pnpm --filter @arcward/web build`: `37` `(worklet|wind)-*.js` self-contained bundles emitted (`0` `.ts` files in `apps/web/dist/`, `0` `video/mp2t` occurrences in `*.js`, `0` cross-chunk imports).
- `pnpm --filter @arcward/audio lint` (`478` files), `typecheck`, `test:node` (`101/101` files, `581/581` tests): passed.
- Uncached full `pnpm check` on `daedc4cb6`: **`pnpm check passed on daedc4cb6 in 34 s`** (`19/19` repo checks in `8.7 s`; `@arcward/web:lint` `982` files, `typecheck`, `build`, `test:node` `276/276` files / `1,557/1,557` tests; `@arcward/audio:test:browser` **`15/15` files / `34/34` tests** uncached in `7.3 s`, including `src/all-worklets.browser.test.ts` in `840 ms`).
