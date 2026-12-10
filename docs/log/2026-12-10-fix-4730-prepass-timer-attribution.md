# 2026-12-10 — Attribute `preparePrepass` compute to its owning pass's GPU timer segment (`Closes #4730`)

- **Tool / Model:** Antigravity (`opus-5.5-high`), worker `render-trees`
- **Branch:** `antigravity/fix-4730-prepass-timer-attribution` (from `origin/main` `c6667ebad`)
- **Files (6):**
  - `packages/render/src/frame/renderer.ts`
  - `packages/render/src/frame/hifi-hooks.ts`
  - `packages/render/src/prepass/pass.ts`
  - `packages/render/src/frame/renderer.test.ts`
  - `packages/render/src/prepass/pass.test.ts`
  - `docs/log/2026-12-10-fix-4730-prepass-timer-attribution.md`
  - `hifi-hooks.ts` is one file beyond the scope listed in `#11686`. It is where `HifiFrameContext` and `FrameHookPass` live, and it is already imported by both `renderer.ts` and `prepass/pass.ts`. The change there is additive: one optional context field, one shared predicate, and a doc comment.
  - `0` edits to `groundcover/`, `trees/`, `terrain/`, `packages/core`, `apps/web`, `README.md` or `pnpm-lock.yaml`.

## Why

`GpuTimer` charges every `beginComputePass`/`beginRenderPass` issued while a segment is active to that segment (`device/gpu-timer.ts:76-116`). Before this change, `PrepassPass.encode()` called every pass's `preparePrepass()` inside its own segment. So `gpu.prepass` was also timing:
- groundcover scatter compute, every frame (`groundcover/pass.ts`, `#dispatchScatter`);
- the tree cull, 4 dispatches every frame, plus tree mesh uploads and up to 8 impostor atlas views baked per frame while bakes are pending (`trees/pass.ts`, `#prepareCull`).

Meanwhile `gpu.trees` and `gpu.groundcover` read `0.000`, because their colour draws are coalesced into `gpu.terrain`. The Scoreboard v5 `gpu.prepass` figures (`1.218–2.087 ms` against a `0.4 ms` raster budget) therefore mixed compute and raster, and nobody could tell how much of it was the prepass itself. The design budgets that compute separately ("prepare: scatter and culling", `packages/core/src/budgets.ts`).

## What changed

- **`frame/renderer.ts`:** just before the prepass pass encodes (after the coalescer flush, so no shared colour pass is open), and only when `prepassCanEncode(ctx)` holds, the renderer calls every other pass's `preparePrepass()` under `timer.beginSegment(j)` for that pass. This mirrors the existing `prepareShadows` and `preparePreComposite` hooks. It then stamps `ctx.prepassPreparedSeq = ctx.frameSeq`. If a hook throws, the renderer abandons the frame and drops the pass that threw (phase `preparePrepass`); previously the error surfaced from inside `PrepassPass` and the prepass itself was dropped.
- **`prepass/pass.ts`:** `PrepassPass.encode()` skips its own `preparePrepass` loop when `prepassPreparedSeq === frameSeq`. Standalone callers (workbenches, unit tests, or any caller without a matching stamp) still get the old behaviour. The early-out preconditions now go through the shared `prepassCanEncode()`.
- **`frame/hifi-hooks.ts`:**
  - adds the optional `HifiFrameContext.prepassPreparedSeq`;
  - adds `prepassCanEncode(ctx)`, the same preconditions `PrepassPass` already had;
  - updates the `preparePrepass` doc comment.
- **Unchanged:** GPU work and its order within the command buffer. Each hook still runs once per frame, immediately before the prepass render pass. Only the timer segment it is charged to changes.

## Tests

- `frame/renderer.test.ts`, new test "charges preparePrepass compute to the owning pass segment, not gpu.prepass (#4730)":
  - Mounts the real `PrepassPass` plus a fake owner pass whose `preparePrepass` issues one compute pass.
  - The fake GPU's timestamp readback reports `5 ms` for the owner compute and `1 ms` for `prepass.opaque`. The test asserts `gpu.attr-owner` max ≈ `5 ms`, `gpu.prepass` max ≈ `1 ms` (not `6 ms`), and that the hook ran exactly once per frame across 8 frames.
  - **Negative control:** with the renderer hoist disabled, the same test fails (`expected 0 to be greater than 4.5`). So it really does detect the old attribution.
- `prepass/pass.test.ts`, 2 new tests:
  - `PrepassPass` skips hooks when stamped for the current frame, re-runs them on a stale stamp, and runs them standalone when there is no `frameSeq`;
  - `prepassCanEncode` matches the `encode()` preconditions.
- The existing scheduling tests are unchanged and still pass.

## Verification

### Off-GPU
- `biome check` on the 5 changed source/test files: clean.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `vitest run --project node src/frame/renderer.test.ts src/prepass/pass.test.ts`: `2/2` files, `24/24` tests.
- `pnpm check --browser=none --no-shared-browser`: PASS in `23 s`: `17/17` repo checks (`4.0 s`); affected Node/lint/typecheck/build in `18.3 s`, including `@arcward/render:test:node` `294/294` files / `2,083/2,083` tests and `@arcward/web:test:node` `268/268` / `1,527/1,527`.

### Pending `[gpu-lock]`
- One `great-noon-walk` / `macbook-coastal-high` bench to record the real split: `gpu.prepass` (raster) vs `gpu.groundcover` / `gpu.trees` (scatter, cull and bakes).
- Full `pnpm check` (including `@arcward/render:test:browser`).
