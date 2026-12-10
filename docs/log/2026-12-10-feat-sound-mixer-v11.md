# 2026-12-10 — Sound Mixer v11: `salar-saltflats` Telemetry, Overflow-Safe Strip Wrap, Prototype/Storage Hardening & Mobile Clamp

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sound-mixer-v11`
- **Scope (`4` files, `3 M` + `1 A`):**
  - `apps/web/src/sound-mixer/model.ts`
  - `apps/web/src/sound-mixer/boot.ts`
  - `apps/web/src/sound-mixer/sound-mixer.test.ts`
  - `docs/log/2026-12-10-feat-sound-mixer-v11.md`

## What changed

1. **`salar-saltflats` telemetry & generator soundscape parity (`model.ts`, `boot.ts`):**
   - Added `'salar-saltflats'` (`Salar Salt Flats`) telemetry chip supporting all 4 modes (`Mirror Basin`, `Polygon Crust`, `Brine Terrace`, `Halite Spire`) with vacuum / Option B glass-bay Standby honesty, and wired `'salar-saltflats'` into `GENERATOR_SOUNDSCAPE_PROFILES['salt-flats-v1']`.
2. **Real overflow, prototype, storage & composedPath bug fixes (`model.ts`, `boot.ts`):**
   - Exported overflow-safe `wrapSoundMixerAbsS(pos, circumferenceM)` replacing `pos.ts0 * 64 + pos.s` in `classifySoundMixerHabitatStatus` (fixing `"Land Strip NaN/3"` at huge `ts0 = 1e307`).
   - Enforced `Object.hasOwn` across `normalizeSoundMixerState`, `extractDirectorTelemetry`, `attachSoundMixer` `safeOpts` (`0` raw `opts.` leaks), and `onA11ySettings`.
   - Added `MAX_SOUND_MIXER_STORAGE_BYTES = 4_096` + `typeof raw === 'string'` check in `loadSoundMixerState`.
   - Walked the full `ev.composedPath()` in `isEventFromEditableTarget` (catching nested/shadow-DOM editable ancestors) and added DOM-safe `.unref?.()` to `copyResetTimer`.
3. **Mobile viewport clamp & 5-selector Clean View CSS (`boot.ts`):**
   - Added `box-sizing: border-box`, `100dvw`/`100dvh` clamps, 5th Clean View selector (`html:has(.aw-ui.aw-clean) .aw-sm-root`), and `@media (max-width: 720px)` (`right: 12px`, `calc(100dvw - 24px)`, `min-height: 36px` touch targets) before reduced-motion/forced-colors — fixing off-screen pill clipping on 390 px mobile while keeping desktop 1440 px layout unchanged.

## Verification

- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`
- `node tools/check/src/cli.ts`
- `./node_modules/.bin/vitest run --root apps/web --project node src/sound-mixer/sound-mixer.test.ts src/skeleton/bundle-diet.test.ts`
- `./node_modules/.bin/vite build apps/web`
