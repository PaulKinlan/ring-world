# 2026-12-09 — Photo Studio v4 (`?flags=photo-studio`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `testkit-fix`)
- **Branch:** `antigravity/feat-photo-studio-v4`
- **Scope:** Strictly inside `apps/web/src/photo-studio/**` + this log file (zero edits to `apps/web/src/flags/photo-studio.ts`, `packages/core`, `packages/ui`, `expedition-journal/`, or `pnpm-lock.yaml`; zero new HUD pills; cold-boot-diet safe).

## What changed

1. **Future-proof `20+` generator postcard metadata, Option B strip & live compass bearing (`apps/web/src/photo-studio/model.ts`):**
   - Expanded `KNOWN_GENERATOR_LABELS` across all 20 built-in `@arcward/worldgen` generators (including `fist-of-god-v1`, `salt-flats-v1`, `cloud-forest-v1`, `badlands-hoodoos-v1`, and `glacial-lagoons-v1`) and backed `formatGeneratorLabel(raw)` dynamically via `listWorldGenerators()` + title-cased fallback so `22+` future generators resolve cleanly with zero code changes.
   - Added `4:3` Classic framing aspect (`PHOTO_STUDIO_ASPECTS`: `Full | 16:9 | 21:9 Cinema | 4:3 Classic | 1:1 Square`) with exact pillarbox/letterbox crop math.
   - Added `formatBearingLabel(yawRad)` (`000°–359°` + 8-point cardinal), adding `bearingDeg` and `bearingLabel` to `PostcardStampMeta`, `formatShotMetadataCard`, and burned-in Canvas2D postcard stamps alongside O'Neill Option B `Land Strip` / `Window Strip` normalization (even `6` & odd `3` bands).

2. **Live stamp preview, WCAG AAA 1-click Copy Shot Card & 8-state zero HUD overlap (`apps/web/src/photo-studio/boot.ts`):**
   - Exported `#5106`-clean `PHOTO_STUDIO_CSS` (zero `!important`) with equal-specificity `:where(body:has(...))` 8-state bottom-center yield rules (`14 -> 64 -> 68 -> 112 -> 116 -> 152 -> 162 -> 198 px`) including `:not(:empty)` on dormant empty `.aw-p-audio-captions`, plus progressive `.aw-ps-panel` `max-height` clearance beneath `.aw-oneill-pill` and `.aw-first-light`.
   - Upgraded `button[data-action="copy-shot-card"]` (`.aw-ps-secondary`) to `#f8fafc` on `#075985` (`7.24:1` WCAG AAA) with a `stop()`-cleaned reset timer (`clearTimeout`), `aria-live="polite"` status, and `opts.copyText` -> Clipboard -> `execCommand('copy')` fallback (`finally` cleanup).
   - Added live `[data-ps-stamp-preview]` caption preview inside the studio panel and additive controller helpers `getPostcardStamp()` and `getShotCardText()`.

3. **Deterministic Node + real Chromium verification (`photo-studio.test.ts`, `photo-studio.browser.test.ts`):**
   - Added unit coverage for dynamic `20+` generator resolution via `listWorldGenerators()`, compass bearing formatting, `4:3` Classic crop math, live controller helpers, and `#5106`-clean yield CSS guards.
   - Added real Chromium coverage (`await page.viewport(1440, 900)`) for `4:3` PNG export (`480×360`), live stamp preview, WCAG AAA (`>= 7.0:1`) Copy button contrast, dormant empty `.aw-p-audio-captions` (`14px`), all 8 bottom-center yield states, and `0 px` bounding-box non-overlap against `.aw-oneill-pill`, `.aw-first-light`, 2-line `.aw-p-audio-captions`, and `.aw-toast.aw-show`.

## Verification

- Biome format/lint, repo boundary check (`node tools/check/src/cli.ts`), `@arcward/web` TypeScript typecheck, Vitest Node tests (`photo-studio`, `flags`, `bundle-diet`), and `@arcward/web` production build verified locally; real Chromium verification delegated to `@verifier-3`.
