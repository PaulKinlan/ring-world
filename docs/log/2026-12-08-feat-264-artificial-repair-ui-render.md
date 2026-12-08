# 2026-12-08 — Artificial-light repair wiring across light, render, UI & web (`#264` PR 3/3)

- **Agent:** Antigravity (`light` / `hydrogen-l-tf-xhigh`)
- **Branch:** `antigravity/feat-264-artificial-repair-ui-render`
- **Issue:** Closes `#264` (PR 3/3 after `#598` inspect & `#620` sim survey/repair state)
- **Contract prerequisite:** `#604` (`repairArtificialSegment`, `artificialRepairs`, `setArtificialRepairs`, `SurveyArtificialSegment`) merged on `main`.

## What changed

1. **`@arcward/light` (`packages/light/src/artificial/{artificial,inspect}.ts`, `packages/light/src/light.ts`)**
   - Added optional `repairedMask = 0` (`u32` 24-bit mask) to `artificialSegmentMasksInto`, `artificialSegmentMasks`, `artificialFlickerInto`, `artificialFlickerAt`, `artificialLightInto`, `artificialPackUniforms`, `lightAtInto`, `lightAt`, and `lightUniforms`.
   - `artificialSegmentMasksInto` clears dead/dim bits for repaired segments (`applyRepairedSegmentsMask`); `artificialFlickerInto` keeps `globalFlicker = 1` when `condition <= 0` if any segment bit in `repairedMask` is active so repaired segments render cleanly even at `0%` baseline ring health.
   - Simplified `artificialSegmentDiagnostic` in `inspect.ts` to delegate `repairedMask` masking directly to `artificialSegmentMasksInto` and `artificialFlickerInto`.
   - Added parity tests in `artificial.test.ts` and `light.test.ts`.
2. **`@arcward/render` (`packages/render/src/{frame/uniforms,sky/light-compat,worker}.ts`)**
   - Added optional `repairedMask?: number` to `LightFill`, stored `artificialRepairs = 0` on `FrameUniformWriter`, and forwarded it on each frame fill while preserving `skyLightFill` identity.
   - Forwarded `repairedMask` in `skyLightFill` (`sky/light-compat.ts`) to `lightUniforms` and `lightAtInto`.
   - Handled `setArtificialRepairs` in `packages/render/src/worker.ts` and reset `r.uniforms.artificialRepairs = 0` on `setRing`.
   - Added `setArtificialRepairs` and `setRing` reset assertions in `frame/worker-light.browser.test.ts`.
3. **`@arcward/ui` (`packages/ui/src/{types.ts,panels/survey-readout/{format,panel}.ts}`)**
   - Added `repairArtificialSegment?(segmentIndex: number): void` on `UiApi`.
   - Extended `formatSurveyReadout` (`format.ts`) for `sky` hits carrying `artificial` (`Relay Segment N/24`, `Light Spine` target, status + ring health %, `(Repaired)` badge, distance, accessible announcement).
   - Added `.aw-repair-btn` (`Repair segment`) in `panels/survey-readout/panel.ts` for unrepaired non-nominal segments, switching label `Surface` -> `Status`, calling `api.repairArtificialSegment`, emitting confirmation toast, and immediately updating panel state.
   - Added formatting and interactive repair click tests in `format.test.ts` and `panel.browser.test.ts`.
4. **`@arcward/web` (`apps/web/src/flags/ui-onboarding-and-privacy.ts`)**
   - Wired `UiApi.repairArtificialSegment(segmentIndex)` -> `MainToSim` `{ v: 1, type: 'repairArtificialSegment', segmentIndex }` with bounds guard `0..23`.
   - Subscribed to `SimToMain` `artificialRepairs` -> `MainToRender` `{ v: 1, type: 'setArtificialRepairs', repairedMask }` with clean teardown unsubscription.
   - Added end-to-end worker wiring test in `flags/ui-onboarding-and-privacy.browser.test.ts`.

## Verification & measurements

All checks run on the final working tree before commit (silent headless `chromium-isolated` for browser specs):

- `pnpm exec biome check` (16 touched files): `Checked 16 files in 14ms. No fixes applied.`
- `pnpm --filter @arcward/light run typecheck`, `@arcward/render run typecheck`, `@arcward/ui run typecheck`, `@arcward/web run typecheck`: PASS
- `pnpm --filter @arcward/web run build`: PASS (`300 ms`)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
- `pnpm --filter @arcward/light test`: `5/5` files, `33/33` tests PASS (`262 ms`; `artificialLightInto + artificialPackUniforms: 0.813 us/call`, `lightAtInto + lightUniforms: 0.465 us/call`)
- `pnpm --filter @arcward/render exec vitest run --project node`: `66/66` files, `418/418` tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/worker-light.browser.test.ts src/sky/pass.browser.test.ts`: `2/2` files, `11/11` tests PASS (`1.68 s`; `sky CPU per frame (software WebGPU, not a performance figure): 0.017 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/artificial/artificial.browser.test.ts`: `1/1` file, `1/1` test PASS (`1.26 s`)
- `pnpm --filter @arcward/ui exec vitest run --project node`: `13/13` files, `56/56` tests PASS (`220 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/survey-readout/panel.browser.test.ts src/a11y.browser.test.ts src/mobile-layout.browser.test.ts src/mount.browser.test.ts`: `4/4` files PASS (`panel` `6/6`, `a11y` `4/4`, `mobile-layout` `18/18`, `mount` `16/16`; `ui: 0.103 ms per update pass, 0.0069 ms per frame`, `survey-readout: 0.0001 ms per frame`)
- `pnpm --filter @arcward/web exec vitest run --project node`: `30/30` files, `183/183` tests PASS (`5.10 s`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/ui-onboarding-and-privacy.browser.test.ts`: `1/1` file, `10/10` tests PASS (`2.18 s`)

## Status

Ready for PR 3/3 (`Closes #264`); waiting for `PR #620` (`Refs #264` PR 2/3) to merge onto `main` before merging PR 3.
