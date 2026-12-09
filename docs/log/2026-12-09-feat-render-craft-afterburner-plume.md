# 2026-12-09 — Add `CraftAfterburnerPass` (`?flags=craft-afterburner`, order 359)

- **Agent / Model:** Antigravity (`player-controller`, model `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-render-craft-afterburner-plume`
- **Owned files (`7` total):**
  - `packages/render/src/craft-afterburner/mesh.ts`
  - `packages/render/src/craft-afterburner/model.ts`
  - `packages/render/src/craft-afterburner/afterburner.wgsl`
  - `packages/render/src/craft-afterburner/pass.ts`
  - `packages/render/src/craft-afterburner/pass.test.ts`
  - `packages/render/src/craft-afterburner/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-craft-afterburner-plume.md`

## What changed

1. **Nested Volumetric Plasma & Shock-Node Mesh (`mesh.ts`):**
   - Built deterministic indexed 3D geometry (`buildAfterburnerMesh()`) containing outer flared ion plasma sheath (`28x7`), nested incandescent inner core spear (`28x5`), and 3 trailing biconic shock-node rings (`20` radial segments each) with strictly finite 32-byte vertices and 4-byte-aligned `Uint16Array` indices.
2. **Single vs. Twin Nozzle Layout & Smooth Regime Transitions (`model.ts`):**
   - Registered `CRAFT_AFTERBURNER_FLAG = 'craft-afterburner'` at unused `CRAFT_AFTERBURNER_PASS_ORDER = PASS_ORDER.clouds + 49 = 359`.
   - Distinguishes single center ion jet (`flycycle`, `instanceCount = 1`, `wingHalfSpanM = 0`) vs twin wing-mounted drives (`ship`, `instanceCount = 2`, `±wingHalfSpanM * craftScaleM`), smoothly transitioning from calm cobalt cruise (`>= 5 m/s`) -> electric cyan boost -> incandescent white-gold overdrive in atmosphere and vacuum alike.
   - Enforces zero-alloc `packAfterburnerUniformsInto`, wrap-safe `deltaPosS`, exact `reducedMotion` freeze (`animTime = 0, motionScale = 0`), and clean `unmounted` / `ineligible-tier` / `idle` skip reasons.
3. **`shader-f16` Safe WGSL & Render Pass (`afterburner.wgsl`, `pass.ts`):**
   - Conditional `shader-f16` (`abf16`/`abv3`) on bounded HDR color math with pure-`f32` fallback and strict `f32` precision across all phases, trig, and `CYLINDER_MATH_WGSL` transforms (`0` `pow()`, `dpdx`/`dpdy`/`fwidth`, barriers, or `discard`).
   - Reversed-Z `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, additive HDR blending (`one`/`one`), safe depth-attached `sharedColorPass` coalescing + 5-arg `applySharedColorViewport`, `#initToken`/`#destroyed` preemption cleanup, and zero-alloc `encode()`.

## Measurements & Verification

- `pnpm exec biome check packages/render/src/craft-afterburner/` — PASS (5 files)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/craft-afterburner/` — PASS (`5/5`, `[craft-afterburner] packUniforms(64f): norm=0.0838 ms`, `factor=1.00`, real budget `0.15 ms`, 10x CI cap `1.50 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-afterburner/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — PASS (`2/2` files, `3/3` tests in `2.22s`, real Apple Metal 3 `1920x1080`, `f16=true`, `software=false`, `p50=0.2307 ms`, `p95=0.8728 ms`, Rule-9 10x CI cap `1.2 ms`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build` — PASS (`1,623` modules)
