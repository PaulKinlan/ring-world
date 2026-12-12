# 2026-12-11 — `web-world-screen-atlas` (`#4899`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Task:** `docs/tasks/web-world-screen-atlas.md` (`#4899` — W4: The hand-held atlas as the first screen in the world) behind `?flags=world-screens`
**Status:** Ready for review & merge (`PR #5181`, `Closes #4899`; upstream `#4898` `PR #5177` merged onto `main` at `d7f389afe`; live Metal-3 Chrome 159 in-world & fallback screenshots verified with `0` console/page errors).

## What was built

- `apps/web/src/flags/web-world-screen-atlas.ts` + updated `README.md` (`pnpm --filter @arcward/web flags:doc`, `274` flags total with `world-screens` as `page + render`): registers `?flags=world-screens` (`defaultEnabled: false`) behind lazy `import('../world-screens/boot.ts')` (`0 B` on bare `/`, `bundle-diet.test.ts` PASS) and hands off a private Render Worker `MessagePort` (`__arcwardWorldScreensPort`) via `configure(boot)`.
- `apps/web/src/world-screens/render-bridge.ts`: lazy Render Worker bridge (`attachWorldScreensRenderBridge`, auto-discovered by `apps/web/src/workers/render-bridges-lazy.ts` with zero eager bundle cost) that retains and configures the dedicated drawable host `OffscreenCanvas` (`offscreen.getContext('webgpu')` + `configure({ device, format, alphaMode: 'premultiplied' })` so Chromium's `queue.drawElementImageToTexture` resolves `ElementImage` contexts cleanly), uploads transferred `ElementImage` / `ImageBitmap` `WorldScreenTransferFrame` captures into per-screen `rgba8unorm` `GPUTexture`s, drives `@arcward/render` `WorldScreensPass.setScreens(...)` (`0` screens when lowered = `0` draws), and clears cleanly on `onRing` / `'clear'`.
- `apps/web/src/world-screens/atlas/pose.ts`: Ringworld camera-relative hand-held tablet math (`computeAtlasTabletPose`, `basisFromCameraLook`, `buildScreenRay`, `smoothstep01`) producing `@arcward/render` `WorldScreenPose` & `WorldScreenRay` via `normalisePos` (`220 ms` raise/lower, `0 ms` with `prefers-reduced-motion`).
- `apps/web/src/world-screens/atlas/model.ts`: `createWorldScreenAtlasController` reuses live `apps/web/src/ring-atlas` `<dialog.aw-atlas-dialog>` without copying (`createWorldScreen({ element, autoOpenPanel: false })`), converts modal opening to inline drawable rendering when HTML-in-canvas is supported (ignoring stale async `'close'` events when `[open]` remains active), streams captured frames inside `'paint'` callbacks over `renderPort`, forwards `@arcward/render` `hitWorldScreen` hits to `screen.pointerAt(u, v, type)`, preserves native `Alt+Shift+Z` fallback when unsupported, and returns focus cleanly to the game canvas on lowering.
- `apps/web/src/world-screens/boot.ts`: lazily attaches to live `ring-atlas` DOM, creates a hidden `content="drawable"` host `<canvas>` when supported (Route 3 worker path), runs rAF transition loop only while active, forwards pointer rays + synchronous keydown focus checks (`Escape` / `KeyZ`), handles `onRingChange`, and restores DOM cleanly on `stop()`.
- `apps/web/src/world-screens/atlas/atlas.test.ts` & `atlas.browser.test.ts`: Node + browser tests covering flag contract, pose/seam math, `@arcward/render` `hitWorldScreen`, lazy `render-bridge.ts` host configuration/frame upload/clear, native fallback focus return, and DOM restoration on `stop()`.

## Live Metal-3 verification & screenshots

Captured from production `apps/web/dist` served over COOP/COEP in headless Chromium 159 (`Google Chrome for Testing` / Playwright `chromium-1255`, `--enable-unsafe-webgpu`, `1280x720`, `?flags=world-screens,no-first-light,no-ui-onboarding-and-privacy,no-weather,no-weather-precip`, pressed `Alt+Shift+Z`):

- **In-world tablet mode (`tablet-in-world.png`):** `protoSupported: true`, `drawProto: true`, `hasDrawableCanvas: true`, `data-aw-world-screen-inline="true"`, `dialogOpen: true`, `isModal: false`, **`errors: []` (`0` console/page errors)** — visually inspected live `Arcward World Atlas & Bookmarks` DOM rendered crisply inside the 3D hand-held tablet bezel in front of the ring terrain, trees, and sky band.
- **Native fallback mode (`atlas-fallback.png`, `--disable-blink-features=CanvasDrawElement`):** `protoSupported: false`, `drawProto: false`, `hasDrawableCanvas: false`, `inlineAttr: null`, `dialogOpen: true`, `isModal: true`, **`errors: []` (`0` console/page errors)** — visually inspected standard `Alt+Shift+Z` modal dialog preserved cleanly.

## Checks & measurements

- `pnpm exec biome check apps/web/src/world-screens apps/web/src/flags/web-world-screen-atlas.ts`: Checked 7 files, 0 issues.
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (0 errors).
- `pnpm --filter @arcward/web exec vitest run src/world-screens/atlas/atlas.test.ts`: `4/4` PASS.
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --repeats 3 src/world-screens/atlas/atlas.browser.test.ts`: `2/2` PASS (3 repeats).
- Live Metal-3 screenshots (`tablet-in-world.png`, `atlas-fallback.png`): `0` console/page errors; recorded on `PR #5181` alongside full uncached `TURBO_FORCE=true pnpm check --strict` receipt on latest commit.
