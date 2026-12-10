# 2026-12-10 — Flag Graduation Wave 3: Core Exploration, Comfort & Audio Stings Defaults

**Agent / Tool:** Antigravity swarm worker (`render-post`)
**Branch:** `antigravity/feat-core-exploration-graduation-w3`

## Summary

Graduates 5 mature, cold-boot-safe, `apply()`-only exploration, comfort, and audio ambience/sting flags to default-on core via `FeatureFlag.defaultEnabled: true` (per accepted `2026-12-09-graduate-flags-to-core-with-options.md`), while leaving `configure()`-based flags (`signal-cairns`), top/right fixed-strip overlays (`waypoints`, `eclipse-watch`), and `ui-survey-callouts` (whose pill sits inside the left mobile thumb zone on `844x390` phones) separate to preserve zero layout/thumb-zone collisions on bare `/` and zero overlap with Wave 2 (`PR #4637`), `#4604`, `#4603`, or `#2330`:

- `apps/web/src/flags/audio-ambience.ts` (`audio-ambience`, `defaultEnabled: true`, gesture-gated AudioWorklet wind/thin-air/submersion/shoreline water ambience, zero DOM)
- `apps/web/src/flags/audio-stings.ts` (`audio-stings`, `defaultEnabled: true`, gesture-gated `AudioContext`, zero idle CPU, zero DOM overlays)
- `apps/web/src/flags/field-journal.ts` (`field-journal`, `defaultEnabled: true`, `@arcward/ui` toggled `field-journal` panel `KeyJ`, zero fixed overlay)
- `apps/web/src/flags/ring-thermals.ts` (`ring-thermals`, `defaultEnabled: true`, dormant `KeyL` thermal lift-variometer HUD, `{ progressiveInit: true }`, zero fixed overlays)
- `apps/web/src/flags/ui-adaptive-scrim.ts` (`ui-adaptive-scrim`, `defaultEnabled: true`, adaptive `--aw-bg-alpha` luminance contrast, zero DOM elements)
- `apps/web/src/flags/core-graduation-w3.test.ts`: Unit regression tests verifying `defaultEnabled: true`, `configure === undefined`, bare-boot `flagsOn([], allFlags())` activation, and independent `no-<name>` / `-<name>` opt-outs for all 5 Wave 3 flags.
- `README.md`: Regenerated via `pnpm --filter @arcward/web run flags:doc`.

## Off-GPU Verification (`origin/main` `65836512a`)

- `biome check --vcs-enabled=false` on touched `.ts` files, `@arcward/web` `tsc --noEmit` (`tsconfig.json` + `tsconfig.node.json`), `vitest run --project node --repeats 10 src/flags/core-graduation-w3.test.ts`, `vitest run --project node src/skeleton/{bundle-diet,flags-doc}.test.ts src/flags/{audio-stings,field-journal,ring-thermals,ui-survey-callouts}.test.ts`, and `pnpm check --browser=none` (`repo checks` `17/17`, `biome`, `typecheck`, `@arcward/web:test:node`, `vite build`).
- Browser suite + full `pnpm check`: pending `[gpu-lock]` slot.
