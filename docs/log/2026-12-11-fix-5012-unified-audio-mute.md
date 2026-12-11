# Session log: 2026-12-11-fix-5012-unified-audio-mute

- **Tool / Model:** Antigravity (Gemini)
- **Issue:** #5012 (`audio: turning audio off does not silence all audio runtimes (disconnected mute channels)`)
- **Branch:** `antigravity/fix-5012-unified-audio-mute`

## Root Causes Found

1. **Disconnected mute channels:** Clicking the HUD `Sound: On / Muted` toggle (`packages/ui/src/panels/audio-captions/panel.ts`) wrote `arcward.audio.muted.v1` and dispatched `arcward:audio-mute-change`, which only reached `audio-soundscape`, `ambient-mixer`, and `outpost-radio`. Default-on `audio-director` (20+ procedural engines + music), `audio-ambience`, `audio-stings`, `craft/audio`, plus optional runtimes (`fauna`, `echo-stones`, `audio-compass`, `survival`, `transit`, `weather`, `building`, `system-space`, `artifacts`) ignored the event completely.
2. **Sound Mixer unmute clobber:** Default-on `apps/web/src/sound-mixer/boot.ts` listened to `AUDIO_DIRECTOR_STATUS_EVENT` and unconditionally called `applyToDirector(true)`, immediately overwriting `AudioDirector.setMuted(true)` back to `false` whenever mute was toggled from Options or the `AudioDirector` hotkey.
3. **One-way Options / Director mute:** Toggling Mute in Options (`packages/ui/src/panels/options/`) or via `AudioDirector.setMuted()` did not persist `arcward.audio.muted.v1` or dispatch `arcward:audio-mute-change`, leaving `audio-soundscape`, `audio-ambience`, `audio-stings`, and the HUD toggle out of sync.

## Changes Made

- Added `publishAudioMutePreference` in `apps/web/src/audio/a11y-bridge.ts` to persist `arcward.audio.muted.v1` and broadcast `arcward:audio-mute-change`.
- Wired `apps/web/src/audio-director/boot.ts` to hydrate initial mute from `arcward.audio.muted.v1`, subscribe to `arcward:audio-mute-change`, re-sync all active engines + music on mute, and broadcast mute changes via `publishAudioMutePreference`.
- Fixed `apps/web/src/sound-mixer/boot.ts` so `onDirectorStatus` adopts `detail.muted` instead of clobbering `bridge.setMuted(false)`, subscribes to `AUDIO_MUTE_CHANGE_EVENT`, and broadcasts mute toggles.
- Wired `subscribeAudioMutePreference` into every remaining web audio runtime: `audio/ambience-boot.ts`, `audio/stings-boot.ts`, `craft/audio.ts`, `fauna/boot.ts`, `echo-stones/boot.ts`, `audio-compass/boot.ts`, `survival/audio.ts`, `transit/audio.ts`, `weather/boot.ts`, `building/audio.ts`, `system-space/audio.ts`, and `artifacts/boot.ts`.
- Wired `packages/ui/src/panels/options/types.ts` and `panel.ts` to persist `arcward.audio.muted.v1`, dispatch `arcward:audio-mute-change`, hydrate initial mute from the canonical key, and listen to external mute changes.
- Added unit regression tests in `a11y-bridge.test.ts`, `sound-mixer.test.ts`, `audio-director.test.ts`, and `options/panel.test.ts`.
