# 2026-12-08 — render-hifi-integration (`#152`)

- **Agent:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/render-hifi-integration-152` (branched from `origin/main` `6b6a400`, which includes merged `#151` / PR `#334` `contract-render-hifi`)
- **Spec:** `docs/tasks/render-hifi-integration.md`
- **Status:** In progress — draft PR opened to lock `#152`. Waiting on `#84` (`render-ground-cover`, PR `#310`) and `#85` (`render-trees`, PR `#344`) to land on `main` so `trees/pass.ts` and `groundcover/pass.ts` can also be wired before marking ready.

## Plan

1. Consume `PASS_ORDER`, `RENDER_TARGETS`, `renderTargetExtent`, `FrameTargets`, `PrepassKind`, `QualityLevel`, `QUALITY_LEVEL_OF`, `QUALITY_TIERS`, and the extended 528-byte `FrameUniforms` directly from `@arcward/core` (`6b6a400`).
2. Add `packages/render/src/frame/hifi-targets.ts` allocating every `RENDER_TARGETS` entry once at its declared format (skipping tier scale `0`, double-buffering `history` at output resolution without clearing across internal-resolution changes) with cached views and byte accounting.
3. Update `packages/render/src/frame/{camera,uniforms,renderer,targets}.ts` to:
   - populate the 528-byte `FrameUniforms` block (including unjittered `prevViewProj` with float64 camera move folded in, `jitter`, `internalSize`, `outputSize`, `exposure`, `wind`, `artDials`, `cloudShadow`);
   - accept optional `frameHooks` (agreed with `#157` `resolve/`) for per-frame Halton jitter, dynamic internal resolution scaling, and whole-frame GPU time feedback;
   - keep internal = output, zero jitter, and M1 `ToneMap` fallback when no resolve/post pass is present; hand final output directly to the pass at order `850` (`PASS_ORDER.post`) when present;
   - expose the active pass list reference cleanly with zero per-frame allocations.
4. Add `packages/render/src/prepass/pass.ts` (`order = PASS_ORDER.prepass = 150`, `flag = 'render-hifi'`) driving shared `'opaque'` (`normalRoughness`, `motion` cleared to `(2, 2)`, reversed-Z depth clear `0` write `'greater'`) and optional `'waterSurface'` (`waterSurface`, reversed-Z read-only `'greater'`) sub-passes, marking `prepassRan` on `FrameContext`.
5. Add `packages/render/src/scene-copy/pass.ts` (`order = PASS_ORDER.sceneCopy = 270`, `flag = 'render-hifi'`) copying internal HDR colour (and depth when supported) into `sceneCopy`.
6. Add the five neutral WGSL hook stubs (`ambient/ambient-at.wgsl`, `shadows/shadow-at.wgsl`, `reflections/reflection-at.wgsl`, `vegetation-look/foliage.wgsl`, `vegetation-look/wind.wgsl`) aligned with sibling M1.5 branches.
7. Wire `packages/render/src/terrain/pass.ts` with `prepassKind = 'opaque'`, `prepass(ctx, pass)`, depth-`equal` lit pipeline when `prepassRan` is set, and neutral `ambientAt` + `shadowAt` calls (preserving pixel-identical M1 output).
8. Add unit tests, WebGPU integration test, `packages/render/workbench/hifi.html`, and `tools/bench/gpu-checks/render-hifi-integration.ts`.
9. Once `#84` and `#85` merge into `main`, merge `origin/main` and apply the same `prepass` + neutral hook wiring to `trees/pass.ts` and `groundcover/pass.ts`.
