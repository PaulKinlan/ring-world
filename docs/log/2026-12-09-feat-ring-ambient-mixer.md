# Session Log: Ringworld Soundscape & Ambient Mixer (`?flags=ambient-mixer`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/feat-ring-ambient-mixer` (`Refs #1844`)
- **Date:** 2026-12-09

## Summary

Implemented `?flags=ambient-mixer` strictly inside new `apps/web/src/ambient-mixer/*` and `apps/web/src/flags/ambient-mixer.ts` (zero edits to existing files, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

- `apps/web/src/flags/ambient-mixer.ts`: auto-discovered lazy `FeatureFlag` (`AMBIENT_MIXER_FLAG = 'ambient-mixer'`, OFF on bare `/`, zero pre-boot `configure()`, dynamic `import('../ambient-mixer/boot.ts')`).
- `apps/web/src/ambient-mixer/state.ts`: 7-channel acoustic balance (`master`, `wind`, `weather`, `fauna`, `craft`, `echoStones`, `chimes`), Mute & Solo routing, 4 curated presets (*Ringworld Natural*, *Quiet Glider*, *Storm Immersion*, *Night Chorus*), deterministic `@arcward/detmath` dB <-> linear gain math (`dexp`/`dlog`/`clamp`, `0` banned `Math.*`/`Date`/`**`, `NaN`/`±Inf` guards), and `try/catch` private `localStorage` persistence (`arcward.ambient-mixer.v1`).
- `apps/web/src/ambient-mixer/ui.ts`: accessible `#5106`-compliant mixer drawer (`role="region"`, native `<input type="range" min="-48" max="6">`, Mute/Solo/Preset/Reset buttons, `aria-live="polite"`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, `body:has(.aw-ui.aw-clean)` clean-view hiding, and ref-counted `<style id="aw-ambient-mixer-css">`).
- `apps/web/src/ambient-mixer/boot.ts`: `attachAmbientMixer` wiring persisted state, `arcward:ambient-mixer` event broadcasts, `Shift+A` hotkey with `#5106` guards (`isComposing`, `composedPath()[0]`, editable targets, `<dialog open>`, `[aria-modal="true"]:not([hidden])`, `.aw-ui.aw-clean` / `.aw-clean`), `?benchShot=1` skip, `obs.event`, and idempotent `stop()`.
- `apps/web/src/ambient-mixer/ambient-mixer.test.ts`: deterministic gain math, solo/mute routing, storage resilience, bare-`/` isolation, and `#5106` DOM/hotkey guard tests (`0` raw `performance.now()`).

## Verification

- `npx biome check apps/web/src/ambient-mixer apps/web/src/flags/ambient-mixer.ts docs/log/2026-12-09-feat-ring-ambient-mixer.md`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
