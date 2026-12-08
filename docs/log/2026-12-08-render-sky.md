# 2026-12-08 — render-sky (`#32`)

**Agent:** Antigravity (Gemini 4 Neon XHigh)  
**Branch:** `antigravity/render-sky-1`  
**Task:** `docs/tasks/render-sky.md` (Closes #32)

## Plan

1. Claim #32, create draft PR, read design docs (`01`, `02`, `04`, `21`), implementation plan, `assets/concepts/sky-from-the-ground/`, merged `render-core` (`packages/render/src/`), and align with `@arcward/light` (`lightUniforms` 16-float block and `lightWgsl`).
2. Implement `packages/render/src/sky/geometry.ts` (float64/TS mirror of relative-angle ray-cylinder intersection per 21 precision rule 5) and write tests first in `packages/render/src/sky/geometry.test.ts`.
3. Implement `packages/render/src/sky/sky.wgsl` and `packages/render/src/sky/pass.ts` (order 100, default-exporting `RenderPassFactory`) with procedural stand-in overview and `OverviewData` texture upload support, analytic arch + limb/haze + water glint + day/night lighting, star disc with limb darkening + eclipse corona, shadow plate ring, analytic rim walls, inertial-frame starfield, writing no depth.
4. Add browser WebGPU tests (`packages/render/src/sky/pass.browser.test.ts`), interactive workbench (`packages/render/workbench/sky.html`), and real-GPU check definition (`tools/bench/gpu-checks/render-sky.ts`).
5. Run `pnpm test render && pnpm check`, record measurements and verification notes, resolve all review threads.

## Progress

- Claimed GitHub issue #32 and branched `antigravity/render-sky-1` from `origin/main` (`cef4e3c`).
- Opening draft PR to lock the task.
