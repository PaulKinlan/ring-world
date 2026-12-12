# 2026-12-11 — `web-world-screen-atlas` (`#4899`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Task:** `docs/tasks/web-world-screen-atlas.md` (`#4899` — W4: The hand-held atlas as the first screen in the world) behind `?flags=world-screens`
**Status:** Draft PR awaiting `[chromium-slot]` browser/Metal-3 screenshot run (upstream `#4898` `PR #5177` merged onto `main` at `d7f389afe`; temporary `pass-mirror.ts` deleted & replaced with direct `@arcward/render` wiring + Render Worker `render-bridge.ts`)

## What was built

- `apps/web/src/flags/web-world-screen-atlas.ts` + updated `README.md` (`pnpm --filter @arcward/web flags:doc`, `274` flags total with `world-screens` as `page + render`): registers `?flags=world-screens` (`defaultEnabled: false`) behind lazy `import('../world-screens/boot.ts')` (`0 B` on bare `/`, `bundle-diet.test.ts` PASS) and hands off a private Render Worker `MessagePort` (`__arcwardWorldScreensPort`) via `configure(boot)`.
- `apps/web/src/world-screens/render-bridge.ts`: lazy Render Worker bridge (`attachWorldScreensRenderBridge`, auto-discovered by `apps/web/src/workers/render-bridges-lazy.ts` with zero eager bundle cost) that registers the dedicated drawable host `OffscreenCanvas` (`offscreen.getContext('webgpu')`), uploads transferred `ElementImage` / `ImageBitmap` `WorldScreenTransferFrame` captures into per-screen `rgba8unorm` `GPUTexture`s (`drawElementImageToTexture` / `copyElementImageToTexture` / `copyExternalImageToTexture`), drives `@arcward/render` `WorldScreensPass.setScreens(...)` (`0` screens when lowered = `0` draws), and clears cleanly on `onRing` / `'clear'`.
- `apps/web/src/world-screens/atlas/pose.ts`: Ringworld camera-relative hand-held tablet math (`computeAtlasTabletPose`, `basisFromCameraLook`, `buildScreenRay`, `smoothstep01`) producing `@arcward/render` `WorldScreenPose` & `WorldScreenRay` via `normalisePos` (`220 ms` raise/lower, `0 ms` with `prefers-reduced-motion`).
- `apps/web/src/world-screens/atlas/model.ts`: `createWorldScreenAtlasController` reuses live `apps/web/src/ring-atlas` `<dialog.aw-atlas-dialog>` without copying (`createWorldScreen({ element, autoOpenPanel: false })`), converts modal opening to inline drawable rendering when HTML-in-canvas is supported, streams captured frames inside `'paint'` callbacks over `renderPort`, forwards `@arcward/render` `hitWorldScreen` hits to `screen.pointerAt(u, v, type)`, preserves native `Alt+Shift+Z` fallback when unsupported, and returns focus cleanly to the game canvas on lowering.
- `apps/web/src/world-screens/boot.ts`: lazily attaches to live `ring-atlas` DOM, creates a hidden `content="drawable"` host `<canvas>` when supported (Route 3 worker path), runs rAF transition loop only while active, forwards pointer rays, handles `onRingChange`, and restores DOM cleanly on `stop()`.
- `apps/web/src/world-screens/atlas/atlas.test.ts` & `atlas.browser.test.ts`: Node + browser tests covering flag contract, pose/seam math, `@arcward/render` `hitWorldScreen`, lazy `render-bridge.ts` frame upload/clear, native fallback focus return, and DOM restoration on `stop()`.

## Checks & measurements

- `pnpm --filter @arcward/web exec tsc --noEmit`, `biome check`, `flags-doc.test.ts`, `wire.test.ts`, `bundle-diet.test.ts`, `atlas.test.ts`, and `pnpm check --browser=none`: verified after `#4898` direct swap.
- Live Chromium `atlas.browser.test.ts`, full uncached `pnpm check --strict`, and Metal-3 in-world + fallback screenshots: queued on `@render-sky`'s upcoming `[chromium-slot]` turn.
