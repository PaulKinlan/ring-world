# 2026-12-08: split waterSurface into waterDepth (r32float) + waterSurface (rgba8unorm) (#349)

Agent: Antigravity (`gemini-4-neon`). Breaking `@arcward/core` wave-boundary `contract` PR implementing Paul's accepted decision `docs/decisions/2026-12-08-water-surface-depth-precision.md` (option `a`, accepted 2026-12-08 15:39 UTC in PR #459).

## What changed

- `packages/core/src/render-targets.ts`:
  - Added `'waterDepth'` to `RenderTargetName`.
  - Split the `8 B/px` internal-resolution water prepass target into two baseline-WebGPU targets (`4 + 4 = 8 B/px`, zero VRAM delta):
    - `waterDepth` (`r32float`, `basis: 'internal'`, `scale: { laptop: 1, hero: 1 }`, `count: 1`, `writtenAt: PASS_ORDER.prepass`, `lifetime: 'frame'`): reversed-Z clip depth `in.pos.z` (`0.0` = no water), point-sampled via `textureLoad` (`unfilterable-float`) for full 32-bit float reflection ray-origin precision across ring scale while preserving hardware read-only testing against the opaque `depth32float` buffer.
    - `waterSurface` (`rgba8unorm`, `basis: 'internal'`, `scale: { laptop: 1, hero: 1 }`, `count: 1`, `writtenAt: PASS_ORDER.prepass`, `lifetime: 'frame'`): `.rg` octahedral water normal, `.b` roughness/foam mask, `.a` encoded water kind/flags (`0` = no water).
- `packages/core/src/render-pass.ts`:
  - Updated JSDoc on `PASS_ORDER.prepass` and `PrepassKind` (`'waterSurface'` subpass attaches `waterDepth` at colour 0 and `waterSurface` at colour 1 with `depthReadOnly: true`).
- `packages/core/src/render-targets.test.ts`:
  - Updated `RENDER_TARGET_NAMES`, format table, `writtenAt`, pass-ordering, and tier-scale assertions for `waterDepth` (`r32float`) and `waterSurface` (`rgba8unorm`).
- `docs/design/34-rendering-pipeline.md`:
  - Updated the frame table (Prepass 150, Reflections 275) and Targets table to reflect the `waterDepth` (`r32float`) + `waterSurface` (`rgba8unorm`) split.
- `packages/render` (merged `origin/main` after PR #368 `render-hifi-integration` and PR #483 landed):
  - `packages/render/src/prepass/pass.ts`: Updated `prepass.waterSurface` (`#waterDesc`) to attach colour 0 = `views.waterDepth` (`r32float`, cleared to 0) and colour 1 = `views.waterSurface` (`rgba8unorm`, cleared to 0) with `depthReadOnly: true`, guarding on both views.
  - `packages/render/src/frame/hifi-targets.test.ts`: Updated allocated target counts (`8 -> 9` hero, `7 -> 8` laptop, `5 -> 6` internal resize) for the added `waterDepth` target.
  - `packages/render/src/frame/hifi.browser.test.ts`: Asserted both `views.waterDepth` and `views.waterSurface` are allocated with `r32float` / `rgba8unorm` formats during the `prepass.waterSurface` WebGPU test.
  - `packages/render/src/wgsl/octahedral.ts`: Updated doc comment from `` `waterSurface` rgba16float `` to `` `waterSurface` rgba8unorm ``.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/core lint`: clean (33 files, 0 issues).
- `pnpm --filter @arcward/core typecheck`: clean.
- `pnpm --filter @arcward/core test`: **9/9 files, 75/75 tests passed** (`193ms`).
- `pnpm exec turbo run typecheck lint`: **50/50** tasks passed across all 25 workspace packages (`1.94s`).
- `pnpm check:all --concurrency=3`: **75/75** Turbo tasks passed across all 25 workspace packages (`typecheck`, `lint`, `test` including Node, Chromium WebGPU, and `tool-bench` visual baselines).

## Affected downstream tasks / merge protocol

- Breaking change to `RENDER_TARGETS.waterSurface.format` (`rgba16float` -> `rgba8unorm`) and addition of `RENDER_TARGETS.waterDepth` (`r32float`). `packages/render` (`render-hifi-integration`, landed via PR #368) is aligned in this same PR so `main` stays green; downstream draft PRs `#160` (`render-reflections`) and `#323` (`render-water`) will pick up the updated contract on merge.
- Per `AGENTS.md` and `[claude planning]`'s note on `#114`, auto-merge is **not** enabled on this PR — handed to `[claude planning]` via `#114` once `@verifier`, CI, and Copilot review clear.
