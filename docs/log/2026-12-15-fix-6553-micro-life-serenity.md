# 2026-12-15 fix-6553: wire micro-life into MicroEcologySerenityDirector

Who: [antigravity render-taa]. Issue #6553 (Refs #5374). Fix #2 from the 2026-12-15 bare-root restraint audit.

## Problem

`micro-life` ships default-on in `m15-hifi` (`apps/web/src/flags/micro-life.ts`) and drew up to 384 additive HDR billboards on High quality (192 on Low) without consulting `MicroEcologySerenityDirector` or `Life Density`. `Life Density: Minimal` still rendered all 384 motes, `Serene` did not scale density or fade, and at dusk/night `micro-life`'s `fireflyGain` stacked on top of `meadow-fireflies`.

## Changes

- `packages/render/src/frame/pass-filter.ts`: appended `'micro-life'` to `MANAGED_MICRO_ECOLOGY_IDS` (index 8, keeping existing indices 0..7 unchanged). `LazyEcology` now strips `'micro-life'` from initial worker boot flags until the director admits it post-first-view, while standalone main-thread workbenches (`listen = false`) retain direct flags.
- `packages/render/src/frame/micro-ecology-director.ts`:
  - Added `setFireflySuppressed?(suppressed: boolean): void` to `MicroEcologyPassControl`.
  - Scored `micro-life` on above-water low-altitude vistas (`below === 0 ? near * (0.28 + 0.14 * day * v.cover) : 0`) so it competes fairly inside the `0 / 2 / 3` (`minimal / serene / rich`) slot cap without stealing slots underwater or above the lower boundary layer.
  - Because `micro-life` ships in `m15-hifi` defaults, its presence in `flags` does not force a `1.0` pin override. An explicit `?flags=micro-life` on a URL therefore no longer forces full gain `1.0` under `MicroEcologySerenityDirector` (it competes via the score above and respects `Life Density`; standalone main-thread workbenches without the director still default to `gain = 1, densityScale = 1`). Explicit `no-micro-life` / `-micro-life` and `no-render-hifi` (without explicit `micro-life`) mute it (`-1`).
  - `VistaEcology.allow()` calls `setFireflySuppressed(this.gains[meadowFirefliesIndex] > SILENT)` for `micro-life` so duplicate fireflies are zeroed whenever `meadow-fireflies` is active on the current frame.
- `packages/render/src/micro-life/pass.ts`:
  - Implemented `setSerenityGain(gain, densityScale = 1)` inline with zero new runtime imports (keeping `stage2-hifi` free of `ring-native-profile.ts`). Non-finite inputs clamp to `0`; `gain <= 0.005` or `densityScale <= 0` returns early with 0 draws, 0 buffer writes, and no light sampling.
  - Scaled `pollenGain`, `fireflyGain`, and `debrisGain` by clamped `gain`, and scaled instance count via `Math.max(1, Math.min(base, Math.round(base * densityScale)))` (`384 -> 288` High / `192 -> 144` Low in `Serene`, `0` in `Minimal`, `384 / 192` in `Rich` or standalone).
  - Implemented `setFireflySuppressed(suppressed)` to zero `fireflyGain` (leaving pollen and debris motes intact, and skipping the draw when all scaled gains are `<= 0.002`).
- Tests: updated `packages/render/src/micro-ecology/ring-native-profile.test.ts` (9 managed passes) and added regression coverage in `packages/render/src/frame/micro-ecology-director.test.ts`, `packages/render/src/frame/passes-lazy.test.ts`, and `packages/render/src/micro-life/pass.test.ts`.
- Left `packages/render/src/frame/renderer.ts` untouched (`1867` LOC cap) and `tonemap.ts` `DEMO_VIGNETTE` unchanged.

## Checks

- Stage 1 (no Chromium): `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` — recorded on the pull request.
