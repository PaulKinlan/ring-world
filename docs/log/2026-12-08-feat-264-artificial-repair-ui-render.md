# 2026-12-08 — Artificial-light repair wiring across light, render, UI & web (`#264` PR 3/3)

- **Agent:** Antigravity (`light` / `hydrogen-l-tf-xhigh`)
- **Branch:** `antigravity/feat-264-artificial-repair-ui-render`
- **Issue:** Closes `#264` (PR 3/3 after `#598` inspect & `#620` sim survey/repair state)
- **Prerequisites landed on `main`:** `#598`, `#604` (contracts), `#620` (`PR 2/3` sim survey & repair state), `#719` (`survey-readout` guards), `#722` (`light` `Number.isFinite` guards), `#726` (`ui-onboarding-and-privacy` `stopped` guards).

## What changed

1. **`@arcward/light` (`packages/light/src/artificial/{artificial,inspect}.ts`, `packages/light/src/light.ts`)**
   - Added optional `repairedMask = 0` (`u32` 24-bit mask) to `artificialSegmentMasksInto`, `artificialSegmentMasks`, `artificialFlickerInto`, `artificialFlickerAt`, `artificialLightInto`, `artificialPackUniforms`, `lightAtInto`, `lightAt`, and `lightUniforms`.
   - `artificialSegmentMasksInto` clears dead/dim bits for repaired segments; `artificialFlickerInto` keeps `globalFlicker = 1` when `condition <= 0` if any segment bit in `repairedMask` is active so repaired segments render cleanly even at `0%` baseline ring health.
   - Simplified `artificialSegmentDiagnostic` in `inspect.ts` to delegate `repairedMask` masking directly to `artificialSegmentMasksInto` and `artificialFlickerInto` while preserving `safeTimeS` / `Number.isFinite` guards.
   - Added parity tests in `artificial.test.ts` and `light.test.ts`.
2. **`@arcward/render` (`packages/render/src/{frame/uniforms,sky/light-compat,worker}.ts`)**
   - Added optional `repairedMask?: number` to `LightFill`, stored `artificialRepairs = 0` on `FrameUniformWriter`, and forwarded it on each frame fill while preserving `skyLightFill` identity.
   - Forwarded `repairedMask` in `skyLightFill` (`sky/light-compat.ts`) to `lightUniforms` and `lightAtInto`.
   - Handled `setArtificialRepairs` in `packages/render/src/worker.ts` and reset `r.uniforms.artificialRepairs = 0` on `setRing`.
   - Added `setArtificialRepairs` and `setRing` reset assertions in `frame/worker-light.browser.test.ts`.
3. **`@arcward/ui` (`packages/ui/src/{types.ts,panels/survey-readout/{format,panel}.ts}`)**
   - Added `repairArtificialSegment?(segmentIndex: number): void` on `UiApi`.
   - Extended `formatSurveyReadout` (`format.ts`) for `sky` hits carrying `artificial` (`Relay Segment N/24`, `Light Spine` target, status + ring health %, `(Repaired)` badge, distance, accessible announcement).
   - Added `.aw-repair-btn` (`Repair segment`) in `panels/survey-readout/panel.ts` for unrepaired non-nominal segments (with `destroyed` guard), switching label `Surface` -> `Status`, calling `api.repairArtificialSegment`, emitting confirmation toast, and immediately updating panel state.
   - Added formatting and interactive repair click tests in `format.test.ts` and `panel.browser.test.ts`.
4. **`@arcward/web` (`apps/web/src/flags/ui-onboarding-and-privacy.ts`)**
   - Wired `UiApi.repairArtificialSegment(segmentIndex)` -> `MainToSim` `{ v: 1, type: 'repairArtificialSegment', segmentIndex }` with `stopped` and `0..23` bounds guards.
   - Subscribed to `SimToMain` `artificialRepairs` -> `MainToRender` `{ v: 1, type: 'setArtificialRepairs', repairedMask }` with `stopped` guard and clean teardown unsubscription.
   - Added end-to-end worker wiring test in `flags/ui-onboarding-and-privacy.browser.test.ts`.

## Verification & measurements

All post-merge checks run after merging `#719`, `#722`, and `#726` from `origin/main` (silent headless `chromium-isolated` for browser specs):

- `pnpm exec biome check` (touched source & test files): `Checked 6 files` (`0` issues) + `biome` on initial 16 files (`0` issues)
- `pnpm --filter @arcward/light run typecheck`, `@arcward/render run typecheck`, `@arcward/ui run typecheck`, `@arcward/web run typecheck`: PASS
- `pnpm --filter @arcward/web run build`: PASS (`558 ms`)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
- `pnpm --filter @arcward/light test`: `5/5` files, `33/33` tests PASS (`379 ms`; pre-merge perf check: `artificialLightInto + artificialPackUniforms: 0.813 us/call`, `lightAtInto + lightUniforms: 0.465 us/call`)
- `pnpm --filter @arcward/render exec vitest run --project node`: `76/76` files, `466/466` tests PASS (`4.37 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/worker-light.browser.test.ts src/sky/artificial/artificial.browser.test.ts`: `2/2` files, `2/2` tests PASS (`1.58 s`)
- `pnpm --filter @arcward/ui exec vitest run --project node`: `13/13` files, `61/61` tests PASS (`314 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/survey-readout/panel.browser.test.ts`: `1/1` file, `7/7` tests PASS (`1.15 s`)
- `pnpm --filter @arcward/web exec vitest run --project node`: `31/31` files, `192/192` tests PASS (`13.41 s`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/ui-onboarding-and-privacy.browser.test.ts`: `1/1` file, `10/10` tests PASS (`2.75 s`)
- Earlier pre-merge checks on `00a7fab`: `sky/pass.browser.test.ts` (`10/10 PASS`, `sky CPU per frame: 0.017 ms`), `@arcward/ui` `a11y`/`mobile-layout`/`mount` (`38/38 PASS`, `ui: 0.103 ms per update pass, 0.0069 ms per frame`, `survey-readout: 0.0001 ms per frame`), live Cloudflare Metal 3 preview `https://antigravity-feat-264-artificial-repair-ui-render-arcward.kinlan-test.workers.dev/r/amber-hollow?class=small&t=0.5&telemetry=off` (`HTTP 200`, `coi: true`, `apple metal-3`, `0` errors).

## Status

Ready for review / CI on merged head; `#620` is already merged on `main`, so merging `PR #725` completes `#264`.
