# Procedural Airborne Boost Rings & Valley Speed-Trial Courses (`?flags=craft-boost-gates`)

**Who:** `[antigravity hydrogen-l-tf-high]`
**Issues:** `Refs #331, #1115`
**Branch:** `antigravity/feat-craft-boost-gates`

## Summary of Changes

1. **WebGPU Boost-Gate Pass (`packages/render/src/craft-boost-gates/`):**
   - `courses.ts`: deterministic valley slalom course generator (`generateValleyBoostCourse`, 8–12 gates, `deltaPosS` seam wrap, rim-safe lateral bounds, terrain altitude clearance) and zero-allocation GPU packing (`packBoostGatesInto`, `MAX_VISIBLE_GATES = 24`, `BOOST_GATES_UNIFORM_BYTES = 832 B`, `BOOST_GATE_MAX_DISTANCE_M = 45_000`, `BOOST_GATE_WCAG_PULSE_HZ = 0.4 Hz`).
   - `gates.wgsl`: composed with `FRAME_UNIFORMS_WGSL`; double-sided flight-tangent oriented glowing chevron rings (`upcoming`, `next`, `cleared`), reversed-Z `depthTex` occlusion, `safeGateNorm3` zero-length guard, `0` `pow()`, and static glow when `reducedMotion > 0.5`.
   - `pass.ts`: auto-discovered `CraftBoostGatesPass` (`flag = 'craft-boost-gates'`, `order = PASS_ORDER.clouds + 22 = 332`) coalescing into `sharedColorPass` or standalone `try/finally` depthless render pass with `#initToken` async fences, `0` GPU buffer writes/draws when empty/dormant, and idempotent `destroy()`.
   - Tests: `courses.test.ts` (`2/2`), `pass.test.ts` (`2/2`), `pass.browser.test.ts` (`1/1` Chromium Metal 3 real-GPU pixel render).

2. **Main-Thread Session, Bridge & Lazy Flag (`apps/web/src/craft-boost-gates/`, `apps/web/src/flags/craft-boost-gates.ts`):**
   - `render-bridge.ts`: auto-discovered `attachCraftBoostGatesRenderBridge` transferring a dedicated `MessageChannel` port without touching `packages/core`, `packages/render/src/index.ts`, or `apps/web/src/workers/render.ts`; sanitizes gate payloads (`CRAFT_BOOST_GATES_MAX_BRIDGE_ITEMS = 32`), replays on `onPasses`, and isolates ring changes.
   - `session.ts`: deterministic 8–12 gate course builder (`buildBoostCourse`), continuous segment-to-gate chord crossing (`segmentPassesThroughGate`), split & best-time tracker (`stepBoostCourse`), and `try/catch`-isolated `localStorage` persistence (`arcward:craft-boost-gates:v1:<ringKey>`).
   - `boot.ts`: lazy-loaded controller connecting `sharedMainRingContext(spec)` elevation heights (`heightAt`), `craft.boost_gate.clear` / `craft.boost_course.complete` telemetry (`obs.event`), `Shift+H` course respawn with `#5106` keyboard guards (`isComposing`, `[aria-modal="true"]:not([hidden])`, `composedPath()[0]`, `host.contains`), and `innerHTML`-free accessible split toast (`aria-live="polite"`, `:focus-visible`, `prefers-reduced-motion`, `forced-colors`, `.aw-clean` hidden).
   - `apps/web/src/flags/craft-boost-gates.ts`: lazy `FeatureFlag` adding `0` bytes / `0` GPU work when absent.
   - Tests: `session.test.ts` (async `MessageChannel` `setReducedMotion` + ring isolation + `clear`), `boot.test.ts` (`#5106` UI/hotkey/Clean-View guards & lazy flag teardown).

## Verification

- `pnpm --filter @arcward/render lint` & `pnpm --filter @arcward/web lint` (`biome check .`): PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS (note: task-file check ran on existing repo task files; `docs/tasks/feat-craft-boost-gates.md` lands cleanly on sibling branch `antigravity/docs-next-wave-capabilities-specs`).
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`152 passed (152)` files, `970 passed (970)` tests, `5.27s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-boost-gates/pass.browser.test.ts`: PASS (`1/1`, `154ms`, real Apple Metal 3).
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`128 passed (128)` files, `628 passed (628)` tests, `6.74s`).
- `pnpm --filter @arcward/web build`: PASS (`727ms`).
- `0` raw `performance.now()` in `*.test.ts`, `0` `innerHTML`, `0` edits to `packages/core`, `packages/render/src/index.ts`, `pnpm-lock.yaml`, or `.github/workflows`.
