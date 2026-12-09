# 2026-12-09 — Interactive Live Soundscape & Acoustic Mixer (`?flags=sound-mixer`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-web-sound-mixer`
- **Scope:** Strictly 6 new files inside `apps/web/src/sound-mixer/**`, `apps/web/src/flags/sound-mixer.ts`, and this log (zero edits to `packages/audio/`, `audio-director/`, `audio-compass/`, `flag-hub/`, `soaring-hud/`, `webmcp/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What changed

1. **Cold-Boot-Diet-Safe Lazy Flag (`apps/web/src/flags/sound-mixer.ts`):**
   - Registers `?flags=sound-mixer` with zero eager heavy-package value imports (`bundle-diet.test.ts` verified).
2. **Pure Mixer State, Persistence & Acoustic Environment Model (`apps/web/src/sound-mixer/model.ts`):**
   - Persists 5 per-bus gain channels (*Master*, *Ambient Music*, *Habitat & Birds*, *Footsteps & Craft*, *Storms & Wind*), **Mono Fold-Down**, and **Mute All** in `localStorage` under `arcward.soundmixer.v1`.
   - Classifies the live world's acoustic environment (*Open Ringworld* vs *O'Neill Enclosed FDN Hall* vs *Vacuum Silence*).
   - Structurally bridges to `window.__arcwardAudioDirector` (zero eager `@arcward/audio` import) and syncs mono state cleanly with `a11y-settings`.
   - Collision-free **`Alt+Shift+4`** (`Digit4`) hotkey guard rejecting bare `Digit4` class switch & `Shift+4`.
3. **Accessible Zero-Overlap Mixer Dock (`apps/web/src/sound-mixer/boot.ts`):**
   - WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-clean CSS positioned at `top: 60px; left: 50%; transform: translateX(-50%)`, capture-phase `Escape` respecting `!hasOpenModalDialog`, Clean View `.aw-clean` auto-hide, ref-counted `<style>`, and idempotent `stop()`.
4. **Tests (`sound-mixer.test.ts` & `sound-mixer.browser.test.ts`):**
   - Pinned persistence, 5-channel + mono + mute AudioDirector sync, Open/O'Neill/Vacuum environment badges, `Alt+Shift+4` guard matrix, and real Chromium WCAG AA contrast + capture-phase `Escape` + `.aw-clean` + `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`)
- `pnpm exec biome check apps/web/src/sound-mixer/ apps/web/src/flags/sound-mixer.ts`: PASS (5 files, 0 issues)
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` & `tsconfig.node.json`: PASS (0 errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/sound-mixer/sound-mixer.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: PASS (4/4 files, 15/15 tests, 885 ms)
- `pnpm --filter @arcward/web exec vite build`: PASS

