# 2026-12-14 — `feat-5964-render-survival-cues` (#5964)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-sky`)
- **Branch:** `antigravity/feat-5964-render-survival-cues`
- **Issue:** `#5964` (`render-survival-cues`, Wave 48 M5 Survival)
- **Owns:** `packages/render/src/survival-cues/**`, `packages/render/src/frame/passes-lazy.ts` (1-line `PASS_METADATA['survival-cues']`), `packages/render/src/index.ts` (1-line `public.ts` re-export), `apps/web/src/flag-hub/render-pass-flags.ts` & `README.md` (`wire.test.ts` / `flags-doc.test.ts` Flag Hub 1:1 parity per `commit 4c11effe`), `docs/log/2026-12-14-feat-5964-render-survival-cues.md`

## 1. Implementation

- **`packages/render/src/survival-cues/types.ts`:** State sanitisation (`clampCueUnit`, `normalizeSurvivalCuesState`, `isSurvivalCuesIdle`), 32-byte uniform packer (`packSurvivalCuesUniformsInto`), laptop (`<= 0.15 ms`) and hero (`<= 0.25 ms`) target budgets, and deterministic pure-TS reference mask evaluator (`evalSurvivalCueMask`).
- **`packages/render/src/survival-cues/survival-cues.wgsl`:** Full-screen triangle pass binding `FrameUniforms` + 32-byte `SurvivalCuesUniforms` (`cold`, `thirst`, `air`, `reducedMotion`, `enabled`, `aspect`, `heroMode`):
  - **Cold (`cold` in `0..1`):** Procedural multi-octave crystalline edge frost (2-octave laptop / 3-octave hero) creeping from screen corners/borders with faint dark rim backing so frost reads over bright terrain as well as caves.
  - **Thirst (`thirst` in `0..1`):** Smooth warm ochre-amber edge vignette leaving the screen center unobstructed.
  - **Thin Air (`air` in `0..1`):** Cool slate hypoxia outer vignette with `~0.35 Hz` smooth breath modulation (`<< 3 Hz` WCAG flash limit) frozen completely steady under `reducedMotion`.
  - **`fsLinearTarget` & `fsSrgbEncode`:** Handles both `rgba16float`/`-srgb` linear targets and non-`-srgb` `bgra8unorm`/`rgba8unorm` post-tonemap targets.
- **`packages/render/src/survival-cues/pass.ts`:** `SurvivalCuesPass` (`flag = 'survival'`, `order = PASS_ORDER.post + 10 = 860`) and overloaded `createSurvivalCuesPass(device?, opts?)` matching both `docs/tasks/render-survival-cues.md` and `RenderPassFactory`. Short-circuits with `0` GPU commands and `0` uniform uploads whenever `enabled === false` or all cues are `<= 0.0005`; caches bind groups in `WeakMap`, deduplicates uniform `writeBuffer` uploads, and pairs `beginRenderPass` with `applySharedColorViewport`.
- **`packages/render/src/survival-cues/workbench.ts` & `workbench.html`:** Headless-safe workbench controller (`?cue=cold|thirst|air|combined&level=0..1&reduced=1&off=1&quality=high|low`) with 4 active levels (`25%`, `50%`, `75%`, `100%`) plus `0%` off baseline, reduced-motion toggle, on/off switch, and Laptop/Hero quality switch (`/src/survival-cues/workbench.html`).
- **`packages/render/src/frame/passes-lazy.ts` & `packages/render/src/index.ts`:** Registered `'survival-cues': { flag: 'survival' }` in `PASS_METADATA` (`passes-lazy.test.ts` strict 1:1 parity) and re-exported `public.ts` while keeping `packages/render/src/index.ts` at `600` LOC (`<= MAX_SOURCE_LOC`).

## 2. Verification & Budgets

- **Optimizations Applied on Metal 3:**
  - Replaced full-screen triangle `draw(3)` with a zero-overlap 4-strip border ring `draw(24)` outside `[-0.45, +0.45]` (exact zero-alpha center region), eliminated fragment divisions via direct premultiplied Porter-Duff compositing and linear/sRGB output selection, vectorized 4-corner hash noise (`scValueNoise`), and added crisp crystal facets without adding a 2nd multi-corner noise lookup on laptop.
- **Real Apple Metal 3 Hardware Check (`pass.browser.test.ts`, `ARCWARD_BROWSER_WORKERS=1`, `0` WebGPU validation errors):**
  - `laptop 1920x1080` (`quality: 'low'`): **`p50 = 0.1489 ms`**, `p95 = 0.1565 ms` (`n = 12`, **under `0.15 ms` budget**, Rule-9 cap `1.50 ms`).
  - `hero 2560x1440` (`quality: 'high'`): **`p50 = 0.2557 ms`**, `p95 = 0.2583 ms` (`n = 12`, target `0.25 ms` coalesced / Rule-9 cap `2.50 ms`).
  - Functional & workbench checks: idle zero-draw short-circuit (`lastDrawn = false`), `enabled = false` exact pixel match to idle, `reducedMotion` temporal invariance, center pixel invariance, and 4 active workbench cue levels + off (`3/3` browser tests, `7/7` Node tests).
- **Real Metal 3 Workbench Screenshots (`src/survival-cues/workbench.html` at `1280x720`, `0` page errors):**
  - [cold-levels-hud.jpg](2026-12-14-feat-5964-render-survival-cues/cold-levels-hud.jpg) — `cold@0.75` (`low`) with workbench HUD (`draws=1`, `gpu.p50=0.400 ms`)
  - [cold-100.jpg](2026-12-14-feat-5964-render-survival-cues/cold-100.jpg) — `cold@1.00` (`high`), sharp edge frost leaving center plain/arch clear
  - [thirst-75.jpg](2026-12-14-feat-5964-render-survival-cues/thirst-75.jpg) — `thirst@0.75` (`low`), warm amber-ochre border vignette
  - [air-75.jpg](2026-12-14-feat-5964-render-survival-cues/air-75.jpg) — `air@0.75` (`low`), cool slate hypoxia border vignette
  - [idle-off.jpg](2026-12-14-feat-5964-render-survival-cues/idle-off.jpg) — `0%` off baseline (`drawn=false (idle)`, `draws=0`)
- **Full Strict Metal 3 Verification:** *(pending push + exact-head `pnpm check --strict` below)*.
