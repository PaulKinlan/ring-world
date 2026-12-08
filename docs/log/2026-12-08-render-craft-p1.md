# 2026-12-08 · feat(render/craft): first-person craft framing, boost plumes, Mach shimmer, and skim trails (PR 1/2, `Refs #331`)

- **Tool / model:** Antigravity (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-331-render-craft-p1`
- **Issue:** `Refs #331` (PR 1/2 strictly isolated to `packages/render/src/craft/**` + `tools/bench/gpu-checks/render-craft.ts` + `docs/log/**`; PR 2/2 will wire `Renderer.setCraftState`, `worker.ts`, and `apps/web/src/craft/bridge.ts` once `contract-render-craft` `#830`, `#816`, and `#823` land).

## What was built

- `packages/render/src/craft/particles.ts`:
  - `CRAFT_PASS_ORDER = PASS_ORDER.clouds + 20` (`330`), `CRAFT_UNIFORM_BYTES = 128`, `MAX_TRAIL_INSTANCES = 64` (laptop capped at `32`).
  - Zero-allocation `computeCraftVisualUniformsInto(...)`: `Number.isFinite`-guarded, `Math.hypot`-free EMA smoothing of `10 Hz` `CraftTelemetry`; exact `0` Mach glow in vacuum (`airDensity === 0`); `overWater` cyan-white spray vs terrain dusty-ochre skim tint (`altAglM <= 6 m`); `reducedMotion` roll ceiling (`<= 0.035 rad`) and dash-streak suppression; monotonic `>= 250 ms` boost ramp (`BOOST_RAMP_TAU_S = 0.28 s`, `<= 3 Hz` flash compliance); zero-draw early-out when walking (`tier === 'none'`) or unboosted in `'suit'`.
- `packages/render/src/craft/craft.wgsl`:
  - Perimeter-strip vertex geometry (`6` verts bottom `14%` band for `suit`/`flycycle`, `24` verts perimeter strips for `ship`) sharing live `FrameUniforms` sun lighting (`frame.sunDir`/`frame.sunColor`), keeping central sightlines completely unrasterized and lower-rim occlusion strictly `<= 14%`.
  - Instanced soft-Gaussian HDR ribbon/streak shader (`vsTrail`/`fsTrail`) for flycycle skim wake, ship pulse exhaust streaks, and suit boost edge warmth.
- `packages/render/src/craft/pass.ts`:
  - Auto-discovered `CraftPass` (`export const flag = CRAFT_FLAG`, `order = 330`).
  - Coalesces directly into depthless `(ctx as HifiFrameContext).sharedColorPass.encoder` (`!shared.hasDepth`) with viewport/scissor reset, falling back cleanly to a single `loadOp: 'load'` `rgba16float` pass otherwise.
  - Lifecycle-hardened (`#initGen` mid-init `destroy()` fence, partial OOM buffer cleanup, zero per-frame allocations in `encode()`, `setRing` state reset).
- `packages/render/src/craft/{craft.test.ts,pass.browser.test.ts,workbench.ts,workbench.html}` & `tools/bench/gpu-checks/render-craft.ts`:
  - Pure-Node unit tests (written first), Chromium WebGPU integration tests, standalone workbench, and real Apple Metal 3 GPU check + `--flash-check` harness (results logged in `docs/log/gpu/2026-12-08-render-craft.md`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck && pnpm --filter @arcward/render run lint`: PASS
- `pnpm --filter @arcward/tool-bench run typecheck && pnpm --filter @arcward/tool-bench run lint`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/craft/craft.test.ts`: PASS (`7/7`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts`: PASS (`1/1`, `244 ms`, `0` validation errors)
- `node tools/bench/gpu-checks/render-craft.ts --flash-check` (`apple · metal-3`, `0` errors):
  - Coalesced `gpu.craft`: `0.000 / 0.000 ms` (laptop `1920x1080` & hero `2560x1440`, vs `<= 0.15 / <= 0.20 ms` budgets).
  - `--flash-check`: `0.25 Hz` (`<= 3.0 Hz` PASS).
  - Visual captures verified at `2560x1440` (`docs/log/gpu/2026-12-08-render-craft/`).
