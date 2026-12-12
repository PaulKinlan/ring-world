# 2026-12-11 — Wire `HullFrameGate` into `Renderer.frame()` (#5174)

**Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)  
**Issue:** `#5174` (`found`, `size-S`, follow-up to `#4953` `render-hull` / `PR #5154`)  
**Branch:** `antigravity/feat-5174-renderer-hull-frame-gate`

## What changed

- **`packages/render/src/frame/renderer.ts`:**
  - Added a structural `FrameGatePass` / `FramePassGate` check (`isFrameGatePass`) cached in `#frameGatePass` during `#syncSegments()` and cleared in `#teardown()`, keeping `Renderer` decoupled from the lazy `src/hull/pass.ts` chunk (`#4765`).
  - At the start of `Renderer.frame()` (before `prepareFrameUniforms` and before any `< PASS_ORDER.resolve - 40` inside pass runs), `Renderer` syncs `gatePass.gate.setOutside(gatePass.outside, this.#passes)`. On a side transition, it resets `this.uniforms` (`prevViewProj`) and flags `ui.resetHistory = true` while avoiding a second `#notifyResetHistory()` call (each pass's `resetHistory()` runs exactly once per side change).
  - While `activeGate` is outside, `Renderer.frame()` skips every pass with `!activeGate.shouldEncode(p)` across all five per-frame pass loops: `prepareFrameUniforms`, `prepareShadows`, `preparePreComposite`, `preparePrepass`, and `encode`.
  - Filtering by `continue` over `this.#passes` preserves the exact array indices `i` for both `GpuTimer.beginSegment(i)` and `i === this.#postPassIndex`, with zero per-frame allocations.
  - Guarded `setOutside` exceptions via `#dropPass(..., 'frameGate')`, and scheduled `this.resetHistory()` in `#dropPass` if an active outside gate pass faults and is dropped mid-session.
- **`packages/render/src/frame/renderer.test.ts`:**
  - Added an end-to-end integration test with the real `HullPass` + `HullFrameGate` verifying inside → outside → steady outside → back inside transitions across `prepareFrameUniforms`, `prepareShadows`, `preparePrepass`, `preparePreComposite`, and `encode`, single-fire pre-pass `resetHistory()` ordering on both side transitions, `postPassIndex` (`outputView`), and `GpuTimer` segment attribution (`gpu.hull`, `gpu.post`, `gpu.terrain = 0 ms` outside).
  - Added a fault-recovery test covering both an active outside gate pass throwing in `encode` (dropped + history reset before inside passes resume) and a gate pass throwing in `setOutside`.

## Verification

- Targeted Node tests (`src/frame/renderer.test.ts` + `src/hull/hull.test.ts`): `2/2` files, `40/40` tests PASS.
- Off-GPU `pnpm check --strict --browser=none` on `be5c5dd61` (rebased onto `origin/main` `ba819692d`): `pnpm check passed on be5c5dd61 in 40 s` (`19/19` repo checks; `@arcward/render` lint `1,208` files, typecheck, `315/315` files / `2,259/2,259` Node tests; `@arcward/web` lint, typecheck, `347/347` files / `2,075/2,075` Node tests, build PASS).
- Full uncached `TURBO_FORCE=true pnpm check --strict` on `a6f4c33f6` (merged `origin/main` `be99f5897`, `0` cached): `pnpm check passed on a6f4c33f6 in 45 s` (`19/19` repo checks in `2.3 s`; `@arcward/render` lint, typecheck, `317/317` files / `2,291/2,291` Node tests, `190 passed | 1 skipped (191)` files / `562 passed | 1 skipped (563)` `chromium-isolated` Metal 3 WebGPU browser tests in `17.91 s`; `@arcward/web` lint, typecheck, `350/350` files / `2,129/2,129` Node tests, build PASS).
