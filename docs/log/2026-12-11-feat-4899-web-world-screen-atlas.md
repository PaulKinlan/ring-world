# 2026-12-11 — `web-world-screen-atlas` (`#4899`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Task:** `docs/tasks/web-world-screen-atlas.md` (`#4899` — W4: The hand-held atlas as the first screen in the world) behind `?flags=world-screens`
**Status:** Draft PR (staged in parallel behind `#4898` `PR #5177` via clean structural mirror matching `@render-post`'s `WorldScreensPass` / `hitWorldScreen` contract)

## What was built

- `apps/web/src/flags/web-world-screen-atlas.ts` + updated `README.md` (`pnpm --filter @arcward/web flags:doc`): registers `?flags=world-screens` (`defaultEnabled: false`) behind lazy `import('../world-screens/boot.ts')` so bare `/` adds `0 B` (`bundle-diet.test.ts` PASS).
- `apps/web/src/world-screens/atlas/pass-mirror.ts`: temporary structural mirror matching `#4898` (`WorldScreenInput`, `WorldScreenPose`, `WorldScreenRay`, `WorldScreenHit`, `hitWorldScreen`, `worldScreenRayFromView`). Ready to delete and wire to `@arcward/render` (`packages/render/src/world-screens`) + Render Worker texture channel once `PR #5177` merges.
- `apps/web/src/world-screens/atlas/pose.ts`: Ringworld camera-relative hand-held tablet math (`computeAtlasTabletPose`, `basisFromCameraLook`, `buildScreenRay`, `smoothstep01`), using `normalisePos` from `@arcward/core` for seam-safe precision across ring wraps, facing back toward the viewer (`yawRad = lookYaw + pi`, gentle reading tilt) over a `220 ms` raise/lower transition (`0 ms` when `prefers-reduced-motion` is active).
- `apps/web/src/world-screens/atlas/model.ts`: `createWorldScreenAtlasController` reuses the live `apps/web/src/ring-atlas` `<dialog class="aw-atlas-dialog">` without copying (`createWorldScreen({ element, autoOpenPanel: false })`), converts modal opening to inline drawable rendering when HTML-in-canvas is supported, forwards ray hits via `hitScreen(ray)` -> `screen.pointerAt(u, v, type)`, preserves normal `ring-atlas` `Alt+Shift+Z` dialog opening when unsupported, and returns keyboard focus cleanly to the game canvas on lowering.
- `apps/web/src/world-screens/boot.ts`: lazily binds live `ring-atlas` DOM, rAF pose transition while raised (`0` idle cost lowered, `setScreens([])` = `0` draws), pointer forwarding on the game canvas, `onRingChange`, inline style refcounting, and clean DOM restoration on `stop()`.
- `apps/web/src/world-screens/atlas/atlas.test.ts` & `atlas.browser.test.ts`: TDD tests verifying flag registration, pose math across seam wraps, `hitScreen` intersection & `0`-screen culling, unsupported `Alt+Shift+Z` native fallback + focus return to canvas on lower, and supported reuse/ray-click/`stop()` DOM restoration.

## Checks & measurements

- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (`0` errors)
- `pnpm exec biome check apps/web/src/world-screens apps/web/src/flags/web-world-screen-atlas.ts`: PASS (`7` files)
- Targeted Node Vitest (`atlas.test.ts`, `wire.test.ts`, `flags-doc.test.ts`, `bundle-diet.test.ts`, `bare-launchers.test.ts`): `5/5` files (`35/35` tests) PASS.
- `pnpm check --browser=none`: verified in this session before Draft PR.

## Pending before Ready / Merge

1. Merge `#4898` (`PR #5177`) into `main`, replace `pass-mirror.ts` with `@arcward/render` `WorldScreensPass` / Render Worker port bridge (`WorldScreenTransferFrame` -> `uploadWorldScreenFrame` -> `GPUTexture`).
2. Run real Chromium `atlas.browser.test.ts` + full `pnpm check`, and capture before/after & fallback screenshots (tablet in world with Chrome feature active + plain fallback panel) on `[chromium-slot]` / `[gpu-lock]`.
