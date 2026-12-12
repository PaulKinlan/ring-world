# 2026-12-11 · render-world-screens (#4898)

Tool: Antigravity (opus-5.5-high), swarm worker `render-post`.

Task: `docs/tasks/render-world-screens.md`, design `docs/design/44-screens-in-the-world.md`.
Flag: `?flags=world-screens`. PR #5177.

## What I built

All under `packages/render/src/world-screens/`, plus the workbench page
`packages/render/workbench/world-screens.html` (workbench discovery only finds pages in that
folder), an additive export block at the end of `packages/render/src/index.ts`, and a short
"as built" section in design 44. Every new pass needs the same registry entries, so I added
them:

- `'world-screens'` in `frame/passes-lazy.ts` `PASS_METADATA`;
- a card in `workbench/index.html`, with the 38 → 39 count in `workbench-index.test.ts`;
- the row in apps/web `flag-hub/render-pass-flags.ts`;
- the README flags table (`flags:doc`, 271 → 272).

- `screens.ts` (pure):
  - types `WorldScreenInput`, `WorldScreenPose`, `WorldScreenRay`, `WorldScreenHit`;
  - `worldScreenBasis` (the picture faces `yawRad`; right = `n × up`, so it reads unmirrored
    under the left-handed view convention);
  - the distance fade and cull: 200× / 400× of the larger side, capped at 4 km;
  - `packWorldScreensInto`: keeps the nearest 8, nearest first, through `deltaPosS` and
    `cylinderCamRelPos`/`cylinderRotateNormal`, so it is wrap-safe; allocates nothing;
  - `hitWorldScreen` and `worldScreenRayFromView`.
- `world-screens.wgsl`: one 4-vertex strip per screen (`firstInstance` picks the slot).
  - The bezel grows the quad, so uv stays [0, 1] on the picture.
  - `fsPrepass` writes the octahedral normal (glass roughness 0.06, casing 0.55) and motion,
    using the same convention as horizon-skirt.
  - `fs`:
    - samples once, in uniform control flow, with trilinear + 8× aniso;
    - emissive is `tex * 0.9 * fade / exposure`;
    - glass is Schlick F0 0.04 over a sky tint, plus a sun glint;
    - the back side is a dark casing.
  - There are no `override`s (`#5074`).
- `mips.wgsl`: level 0 is a texel copy (decoding sRGB when the source is plain unorm). Each
  further level is a 2×2 box (one bilinear tap at the shared corner), into an
  `rgba8unorm-srgb` chain.
- `pass.ts`: `WorldScreensPass`.
  - Order `PASS_ORDER.groundcover + 14` (254), `prepassKind: 'opaque'`.
  - `hasPrepassWork` is false with no screens.
  - The prepass draws into the shared opaque pass. `encode` uses read-only depth
    (`greater-equal`) when the prepass drew, and otherwise writes depth itself (`greater`).
  - The mip chain is rebuilt once per frame at most, only when the texture, its size or
    `version` changes, on its own encoder submitted ahead of the frame.
  - Per-screen bind groups are cached by id. Screens dropped from `setScreens` free their
    chain.
  - A texture without `TEXTURE_BINDING` is skipped and counted in `stats.unusable`.
  - `hitScreen(ray)` is available on the pass.
- `workbench.ts` + `workbench/world-screens.html`.
  - Three screens: a 48×36 cm atlas at arm's length (tilted), a 3 m board at 15 m and an 8 m
    sign at 80 m. `?screens=4` adds a 900 m screen past its cull distance.
  - Each shows a canvas page with 28/22/18/15/13/11 px text and a once-a-second clock
    (a versioned update).
  - The camera sways slowly (`?move=0` stops it; `setCameraOffset` allows controlled
    steps). `?clock=0` freezes the pictures.
  - A crosshair runs the hit test.

Choices (reversible, in the code and design 44):

- The pass takes a plain `GPUTexture`, so render has no `@arcward/ui` dependency.
- It keeps its own sRGB mip chain instead of sampling the source directly.
- Screen brightness is fixed on screen (exposure divided out).

## Tests (written first, then the pass)

- `screens.test.ts` (node, 18 tests):
  - basis: orthonormal, with +u on the right when the picture faces −s;
  - fade and cull;
  - mip levels and the direct-sampling rule;
  - `hitScreen`: centre `u, v = 0.5`; right/up map to `u = 0.75, v = 0.25`; corner; misses
    outside, from behind and past `maxDistanceM`; nearest wins; wraps across `s = 0`;
    a tilted screen;
  - packing: nothing for no screens or past cull; nearest 8 sorted; broken poses skipped;
  - the pass on a fake device:
    - **zero screens: zero GPU calls**; all culled: zero draws;
    - one draw per screen; mip rebuild only on a version change (2 → 0 → 1);
    - unusable texture skipped;
    - prepass draws then read-only lit draw, with the chain built once;
    - flag/order discovery;
    - no `override` in either module.
- `workbench.test.ts` (node, 2 tests): query parsing; three screens in range and the fourth
  past its cull distance.
- `pass.browser.test.ts` (Chromium/WebGPU, 4 tests):
  - for both the depth-write path and the `render-hifi` prepass path: **a screen behind
    nearer geometry is hidden** (the left half behind a 5 m wall shows 0 red pixels, the right
    half > 50), zero screens cost zero draws, and the version-driven rebuild works;
  - both shader modules compile without errors;
  - the 4-screen budget at 1440p, with the Rule 9 cap at 10×.
- `device/pipeline-constants.test.ts` (`#5074`) stays clean.

## Measurements (Metal 3, Apple M-series, under `[gpu-lock]`)

- **Budget** (task: 0.15 ms hero with 4 screens). The harness is a scratch browser test:
  - Renderer at 2560×1440, `render-hifi`, with prepass + a full-screen far occluder (stands in
    for terrain, so the colour pass coalesces as in the game) + `WorldScreensPass`;
  - 4 screens (1.2–6 m wide at 4–25 m) vs none;
  - ABBA × 4 (8 blocks × 160 frames) after a 400-frame warm-up, metric `render.gpu_span` p50;
  - A ≈ 0.2283 ms, B ≈ 0.2462 ms: **+0.018 ms**, B > A in 7/8 pairs (one block hit a clock
    dip).
  - The per-pass `gpu.world-screens` value (0.17 ms) is not the cost: when coalesced, it
    times the whole shared colour pass, which equals `gpu.test-occluder` to the microsecond.
- **In-suite budget test:** standalone at 1440p, `gpu.world-screens` p50 0.19 ms. That
  includes a full render pass load/store (nothing to coalesce with) and is under the 1.5 ms
  Rule 9 cap.
- **Readability at 1440p (real GPU):** at arm's length all text is crisp, down to the 11 px
  fine print. The 15 m board is readable to 13 px; the 80 m sign shows the title. See the
  1:1 crops.
- **Shimmer** (workbench, `?move=0&clock=0`, 24 lateral camera steps of 4 mm: about 0.33 px
  per step at 15 m, 0.06 px at 80 m):
  - box-mean luminance sd **0.07 %** (board) and **0.06 %** (sign);
  - per-step mean |ΔL| is steady (board 2.84, max 2.89; sign 0.49, max 0.51 of 255): no
    popping;
  - consecutive still frames are bit-identical;
  - 0 console errors.

Screenshots in `docs/log/2026-12-11-render-world-screens/` (2560×1440 captures; full frames
downscaled to 1600 wide, crops 1:1):

- `workbench-noon-1440p.png`, `workbench-dusk-4-screens-1440p.png` (the 900 m screen is
  culled: 3 draws);
- `atlas-arm-1440p-1to1.png`, `board-15m-1440p-1to1.png`, `sign-80m-1440p-1to1.png`.

## Checks

- `pnpm check --browser=none passed on 43c542f47 in 19 s`. Two earlier runs caught the four
  registry entries above and the `beginRenderPass`/`applySharedColorViewport` guard. The mip
  blits now set the level's own viewport.
- `pnpm exec vitest run --project chromium-isolated src/world-screens/`: 4/4 on Metal 3 under
  `[gpu-lock]`, before the viewport fix. A full `pnpm check` runs on my `[chromium-slot]` turn.

## Left for later

- Wiring into the game (worker channel, poses, textures) is `web-world-screen-*` (#4899+).
  `PR #5181` mirrors this interface.
- "Snap to a readable size and angle when used" (design 44, limits) belongs to the web
  screens.

## Chromium check (chromium-slot turn)

- Merged `origin/main` (`ba819692d` -> `57b0ac69c`), resynced `workbench/index.html` + `workbench-index.test.ts` (`40` workbenches) and `README.md` `flags:doc` (`274 flags, 134 on by default`).
- Targeted Metal 3 WebGPU (`src/world-screens/pass.browser.test.ts`): `1/1` file, `4/4` tests PASS (`378ms`, `gpu.world-screens 1440p 4 screens: p50=0.1899 ms p95=0.1917 ms`).
- Uncached `TURBO_FORCE=true pnpm check --strict` (`0` cached): `pnpm check passed on c6b2ac587 in 123 s` (`19/19` repo checks; `@arcward/render:test:node` `317/317` / `2,277/2,277`; `@arcward/web:test:node` `347/347` / `2,075/2,075`; `@arcward/render:test:browser` Metal 3 `189 passed | 1 skipped (190)` / `557 passed | 1 skipped (558)`; `@arcward/web:test:browser` `chromium-isolated` `119/119` / `403/403` + `vitest.copy` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`).
