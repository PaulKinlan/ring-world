# 2026-12-08 shader-debug (issue #187 PR 3)

Tool: Antigravity, model Gemini 4 Neon XHigh. Branch `antigravity/shader-debug-pass-1`.

## What was done

Implemented Deliverable 3 of `#187` (`?flags=shader-debug` live buffer inspector pass):

- `packages/render/src/shader-debug/shader-debug.wgsl`, `pass.ts`, and thin flag entry points `packages/render/src/shader-debug-{depth,normals,distance}/pass.ts`:
  - Four auto-discovered URL-flag passes (`order = 910..913`): `?flags=shader-debug` (split depth+normals), `?flags=shader-debug-depth`, `?flags=shader-debug-normals`, and `?flags=shader-debug-distance`, running after all M1 geometry passes without attaching `depthStencil` and reading `ctx.depthView` (`texture_depth_2d`) directly into HDR `scene colour` (`rgba16float`, `loadOp: 'load'`).
  - Edge-aware normal reconstruction treats out-of-bounds viewport neighbours as invalid (`0.0`) so borders always use inward samples, and normalizes pixel tangents before taking the cross product so degeneracy checks are purely angular (independent of camera distance and viewport resolution).
  - Four live visualization modes (`ShaderDebugMode`):
    - `'split'` (default): 50/50 split-screen comparing log-scaled reversed-Z linear depth (left) and reconstructed world-space surface normals (right) with a crisp 2 px divider.
    - `'depth'`: perceptually smooth turbo-like log10 depth ramp (`0.1 m` -> `100 km`, sky = deep indigo).
    - `'normals'`: edge-aware world-space geometric normal reconstruction from `depth32float` via `frame.invViewProj` (mapped `0.5 * N + 0.5`).
    - `'distance'`: logarithmic range contour lines (`10 m`, `100 m`, `1 km`, `10 km`, `100 km`) over soft depth tint.
  - Zero per-frame heap allocations in `encode()`, cached bind group invalidated only on uniform buffer or depth view change, and zero edits to `packages/core`, `apps/web`, or any existing pass.
- `packages/render/src/shader-debug/pass.test.ts` & `pass.browser.test.ts`:
  - Pure Node tests verifying mode indices and depth heatmap colour mapping.
  - WebGPU browser tests verifying pass discovery behind `?flags=shader-debug` (never active unflagged), exact flat datum normal `(0, 0, +1)` reconstruction from `DebugGridPass` reversed-Z depth, near-to-far depth heatmap ordering, split-screen divider & halves, and distance contour lines.

## Checks run

- `pnpm --filter @arcward/render exec vitest run src/shader-debug/ src/frame/renderer.browser.test.ts src/frame/passes.test.ts`
- `pnpm --filter @arcward/render run typecheck && pnpm --filter @arcward/render run lint`
- `node tools/check/src/cli.ts`
