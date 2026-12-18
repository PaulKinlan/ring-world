# 2026-12-16 — Modularize `apps/web/src/sound-mixer/boot.ts` (`#7124`, `Refs #5374`)

## Summary

Split `apps/web/src/sound-mixer/boot.ts` (`1,328` LOC) into a clean, acyclic barrel + 5 focused submodules (`<= 600` LOC each) while preserving byte-identical `SOUND_MIXER_CSS`, runtime exports, DOM/a11y/shortcut/listener behavior, and zero `!important` rules.

## File Breakdown

| File | LOC | Responsibility |
| --- | --- | --- |
| `apps/web/src/sound-mixer/boot.ts` | 21 | Thin barrel re-exporting `SOUND_MIXER_CSS`, `attachSoundMixer`, `AttachSoundMixerOptions`, `SoundMixerController` |
| `apps/web/src/sound-mixer/boot/types.ts` | 65 | Public controller/option types (`AttachSoundMixerOptions`, `SoundMixerController`) and `SoundMixerDomRefs` |
| `apps/web/src/sound-mixer/boot/styles.ts` | 468 | Byte-identical `SOUND_MIXER_CSS`, shared `<style>` refcounting (`acquireStyle`), `safeCall`, and `dispatchDocEvent` |
| `apps/web/src/sound-mixer/boot/ui.ts` | 474 | DOM creation, clean-view/telemetry/channel/preset rendering, and clipboard export with fallback |
| `apps/web/src/sound-mixer/boot/listeners.ts` | 178 | Document keydown, custom events, AudioDirector / a11y-settings sync, ring/view listeners, and teardown |
| `apps/web/src/sound-mixer/boot/controller.ts` | 414 | Stateful controller orchestration (`createSoundMixerController`), persistence, and idempotent `stop()` |
| `apps/web/src/sound-mixer/boot-barrel.test.ts` | 65 | Export parity, `<= 600` LOC, acyclic DAG, and zero `performance.now()` test |

Removed `"apps/web/src/sound-mixer/boot.ts": 1328` from `tools/check/src/ratchets/god-files-allowlist.json`.

## Verification

- Verified `SOUND_MIXER_CSS` in `apps/web/src/sound-mixer/boot/styles.ts` is byte-identical to `origin/main` `apps/web/src/sound-mixer/boot.ts` lines 54–458 (`diff` empty), zero `!important` occurrences, and `apps/web/src/sound-mixer/model.ts` untouched.
- Exact `pnpm check --strict --browser=none` (and Stage-2 browser check when promoted) results are recorded on the PR.
