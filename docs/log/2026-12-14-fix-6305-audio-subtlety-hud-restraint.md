# 2026-12-14 · fix(web,ui): audio subtlety & first-load HUD restraint (#6305)

- **Issue:** [#6305](https://github.com/PaulKinlan/ring-world/issues/6305)
- **Pull Request:** [#6307](https://github.com/PaulKinlan/ring-world/pull/6307)
- **Parent sweep:** [#5374](https://github.com/PaulKinlan/ring-world/issues/5374) (item #1: subtlety & restraint)

## Root Causes Diagnosed
1. **Un-coordinated parallel ambient audio beds (`defaultEnabled: true`):**
   - `audio-ambience`, `audio-soundscape`, and `audio-director` all armed on first gesture without cross-layer coordination between `audio-soundscape` and `audio-director`: `audio-ambience` ducked from `0.16` to `0.08` for `audio-soundscape`, while `audio-soundscape` (`0.18` bed) and `audio-director` (`0.14` music + `0.16` biome + conditional engines) played simultaneously at `1.0x`.
2. **Competing first-load onboarding overlays:**
   - `controls-hint` (`packages/ui/src/panels/controls-hint/panel.ts`) mounted an eager `Look up — drag or click...` card in `top-left` at the same time `first-light` (`.aw-first-light`) showed its arrival guide pill in `top-center`.
   - `LOCK_HINT_FIRST_MS` (`packages/ui/src/mount.ts`) kept `.aw-lock-hint` up for `8,000 ms` across the first three pointer locks.

## Changes Implemented
- **`apps/web/src/flags/audio-director.ts`:** Publishes/clears `data-arcward-audio-director="on"` (ref-counted across instances) and emits inactive status on early teardown.
- **`apps/web/src/flags/audio-ambience.ts` & `apps/web/src/audio/ambience-boot.ts`:** Suppresses redundant `audio-ambience` worklet startup (`effectiveBaseVolume() === 0`) when both `audio-soundscape` and `audio-director` are active, while keeping standalone (`0.16`) and soundscape-only (`0.08`) behavior and reacting dynamically to `arcward:audio-soundscape-state` / `arcward:audio-director-status` events.
- **`apps/web/src/audio/soundscape-boot.ts`:** Added `SOUNDSCAPE_WITH_DIRECTOR_DUCK = 0.6` (`-40%` on the ambient bed, `0.18 -> 0.108`) whenever `audio-director` is active via flag, DOM attr, global handle, or live status events while preserving clear footsteps (`FOOTSTEP_BASE_VOLUME = 0.3`).
- **`apps/web/src/audio-director/boot.ts`:** Added `AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK = 0.6` (`-40%`) applied once to `music` (`0.14 -> 0.084`) and ambient `engineContext.a11ySub` beds (`biome`, etc.) whenever `audio-soundscape` is active without double-scaling WebAudio bus categories.
- **`packages/ui/src/panels/controls-hint/panel.ts`:** Hides `controls-hint` while `first-light` is active (`.aw-first-light:not([hidden])`, `arcward:first-light` events, or explicit `first-light` flag) and skips the duplicate `look-up` / `touch-look-up` step so `move` resumes cleanly once `first-light` dismisses or completes.
- **`packages/ui/src/mount.ts` & `mount.browser.test.ts`:** Shortened `LOCK_HINT_FIRST_MS` from `8000` to `3500` ms and updated the timer assertion in `mount.browser.test.ts`.
- **Unit & browser tests added:** `apps/web/src/flags/audio-ambience.test.ts`, `apps/web/src/flags/audio-soundscape.test.ts`, `apps/web/src/audio-director/audio-director.test.ts`, `packages/ui/src/panels/controls-hint/panel.test.ts`, and `packages/ui/src/panels/controls-hint/panel.browser.test.ts`.

## Verification
- **Stage 1 (`6759cd01c`, `--browser=none`, `0` Chromium):** Targeted Node tests (`controls-hint/panel.test.ts` `5/5`, audio & onboarding slices `54/54`), `biome`, and `pnpm check --strict --browser=none` passed in `45 s` (`repo checks` `4.3 s`, `@arcward/ui` `73/73` / `368/368`, `@arcward/web` `461/461` / `2750/2750`, `bundle-budget` passed).
- **Stage 2 (exact-head strict check after merging `origin/main@5a2168549`):** Executed `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict` on the final PR head commit; exact SHA and timing receipt recorded in PR `#6307` comments.
