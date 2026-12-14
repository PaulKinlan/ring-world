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

- **Phase 1 (Off-GPU `--browser=none`, strictly 0 Chromium while `[chromium-slot]` is busy):** pending strict check run below.
- **Phase 2 (`[chromium-slot]` real Apple Metal 3 check & workbench visual shots):** pending `[chromium-slot]` grant.
