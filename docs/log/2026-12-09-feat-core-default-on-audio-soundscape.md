# 2026-12-09 — Graduate Procedural Audio Soundscape into Core Default-On (`#10443`)

- **Tool/model:** Antigravity (`render-trees` swarm agent)
- **Branch:** `antigravity/feat-core-default-on-audio-soundscape`
- **Issue:** `Refs #10443`

## What changed

1. **Core default-on graduation & opt-out (`apps/web/src/skeleton/flags.ts`, `apps/web/src/flags/audio-soundscape.ts`):**
   - Added optional `defaultEnabled?: boolean` to `FeatureFlag` and updated `flagsOn()` so default-enabled flags activate automatically unless opted out with `no-<name>` or `-<name>`.
   - Marked `audio-soundscape` as `defaultEnabled: true`, keeping audio unlock gated strictly on the first user gesture (`pointerdown` / `keydown`) so cold boot triggers zero Web Audio autoplay errors.
   - Added `?flags=no-audio-soundscape` to `PLUMBING` in `apps/web/src/skeleton/skeleton.browser.test.ts` so bare-skeleton plumbing flag equality tests keep their exact flag list, and updated `boost-overdrive-and-starship-docks.test.ts` / `sky-riders-and-sonic-cone.test.ts` opt-in assertions to exclude `defaultEnabled` flags cleanly.
   - Zero overlap with open PRs `#3692`, `#3702` (`skeleton/wire.ts`), `#2119`, or parallel Wave 1/2 workers.

2. **HUD mute & captions toggle + persistence (`packages/ui/src/panels/audio-captions/*`, `apps/web/src/audio/*`):**
   - Exported `AUDIO_MUTE_STORAGE_KEY` (`arcward.audio.muted.v1`), `AUDIO_MUTE_CHANGE_EVENT`, `AUDIO_SOUNDSCAPE_STATE_EVENT`, `AUDIO_SOUNDSCAPE_ACTIVE_ATTR`, `readStoredAudioMuted`, and `writeStoredAudioMuted` from `packages/ui/src/panels/audio-captions/captions.ts` + `public.ts`, with exact constant parity in `apps/web/src/audio/a11y-bridge.ts`.
   - Updated `apps/web/src/flags/audio-soundscape.ts` to publish `data-arcward-audio-soundscape="on"` and `arcward:audio-soundscape-state` on `apply()` (and clean teardown on `dispose()`) so the HUD toggle bar mounts on bare `/` regardless of boot order while staying dormant (`childElementCount === 0`) when inactive.
   - Updated `packages/ui/src/panels/audio-captions/panel.ts` with a compact `.aw-cap-controls` bar containing both `Sound: On / Sound: Muted` (`.aw-cap-mute`) and `Captions: On / Captions: Off` (`.aw-cap-toggle`), persisting both states in `localStorage` and preserving WCAG 2.2 AA contrast (`>= 4.5:1`), `>= 24x24` targets, `:focus-visible`, `prefers-reduced-motion: reduce`, and `forced-colors: active`.
   - Wired `subscribeAudioMutePreference()` in `apps/web/src/audio/soundscape-boot.ts` so mute zeroes both ambient soundscape and footstep gains (both on initial gesture unlock and live HUD toggles) while directional captions keep rendering while muted.

## Checks & measurements

- `biome check --vcs-enabled=false`: `0` issues across all changed files.
- `tsc --noEmit`: passed for `@arcward/ui` and `@arcward/web`.
- Node Vitest:
  - `@arcward/ui` full suite (`54/54` files, `234/234` tests PASS) + `--repeats 25` on `audio-captions/captions.test.ts` (`5/5` tests PASS).
  - `@arcward/web` full suite (`210/210` files, `1142/1142` tests PASS) + `--repeats 25` on `skeleton/flags.test.ts`, `audio/a11y-bridge.test.ts`, `flags/audio-soundscape.test.ts`, `flags/boost-overdrive-and-starship-docks.test.ts`, `flags/sky-riders-and-sonic-cone.test.ts` (`5/5` files, `32/32` tests PASS).
- Sequential Chromium WebGPU (`CI=1 --project chromium-isolated --no-file-parallelism`):
  - `@arcward/ui`: `audio-captions/captions.browser.test.ts` (`5/5`, `[audio-captions bench] DOM cue update: raw=0.0035 ms, norm=0.0035 ms, budget < 0.20 ms`) + `layout-overlap.browser.test.ts` (`6/6`) = `2/2` files, `11/11` tests PASS.
  - `@arcward/web`: `flags/audio-soundscape.browser.test.ts` (`3/3`) + `skeleton/skeleton.browser.test.ts` (`13/13`, Apple Metal 3) = `2/2` files, `16/16` tests PASS.
- `node --experimental-strip-types tools/check/src/cli.ts`, `pnpm --filter @arcward/tool-check test`, and `pnpm --filter @arcward/web run build`: verified post-log.

3. **Phone thumb-zone constraint (`#3807` follow-up, `packages/ui/src/panels/audio-captions/panel.ts`, `captions.browser.test.ts`):**
   - Added `.aw-ui.aw-phone` rules constraining `.aw-panel.aw-p-audio-captions` (`width: fit-content`, `max-width: calc(100dvw / 3 - 16px)`, wrapping pills/controls with `overflow-wrap: anywhere` inside the middle third) so default-on `audio-soundscape` HUD controls and live captions remain clear of both phone thumb zones across landscape (`844x390`, `740x360`) and portrait (`390x844`) layouts.
   - Added emulated landscape & portrait phone regression test in `packages/ui/src/panels/audio-captions/captions.browser.test.ts`; verified sequential `chromium-isolated --no-file-parallelism` suites (`@arcward/ui` `3/3` files `32/32` tests incl. `captions`, `layout-overlap`, `mobile-layout` + `@arcward/web` `2/2` files `5/5` tests incl. `mobile/integration.browser.test.ts` & `audio-soundscape.browser.test.ts`).
