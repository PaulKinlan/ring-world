# 2026-12-14 · fix(web,ui): audio subtlety & first-load HUD restraint (#6305)

- **Issue:** [#6305](https://github.com/PaulKinlan/ring-world/issues/6305)
- **Parent sweep:** [#5374](https://github.com/PaulKinlan/ring-world/issues/5374) (item #1: subtlety & restraint)

## Scope
- `apps/web/src/audio/ambience-boot.ts`, `apps/web/src/audio/soundscape-boot.ts`, `apps/web/src/audio-director/boot.ts`, `apps/web/src/flags/audio-*.ts`
- `packages/ui/src/panels/controls-hint/**`, `packages/ui/src/mount.ts`
- Related unit tests and this session log (`docs/log/2026-12-14-fix-6305-audio-subtlety-hud-restraint.md`)

## Investigation & Plan
- Coordinate parallel default-on audio layers (`audio-ambience`, `audio-soundscape`, `audio-director`) so redundant `audio-ambience` stays quiet when both `audio-soundscape` and `audio-director` are active, and `audio-soundscape` <-> `audio-director` beds cross-duck (~40% lower combined ambient floor).
- Suppress `controls-hint` duplicate `look-up` card when `first-light` is active, and shorten `LOCK_HINT_FIRST_MS` (`8000 -> 3500 ms`).
