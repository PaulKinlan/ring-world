# 2026-12-12 `web-lore-approach-whispers` — Anchor Builder Inscriptions & Quiet Approach Whispers (`#5375`)

- **Refs:** #5375, #4853
- **Task Spec:** `docs/tasks/web-lore-approach-whispers.md` (Track A Wave 31)
- **Owner:** `render-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Files owned:** `apps/web/src/lore-decoder/**`, `docs/log/2026-12-12-feat-5375-lore-approach-whispers.md`

## Changes

- **`apps/web/src/lore-decoder/types.ts` & `apps/web/src/lore-decoder/boot.ts`:**
  - Added and exported `LORE_WHISPER_EVENT = 'arcward:lore-whisper'`, `LoreWhisperDetail`, `LORE_WHISPER_RANGE_M = 45`, `LORE_WHISPER_COOLDOWN_MS = 8_000`, and `LORE_WHISPER_FADE_MS = 6_000`.
  - Extended `scanSiteInscriptions` to query the adjacent `3×3` `MODEL_SITE_TILE_LEVEL` (`256 m`) cells via `modelSitesFor(ctx, key)` (cached per ring in a bounded 24-entry FIFO tile cache), anchoring deterministic `model:<kind>:<seed>:<absS>` inscriptions directly beside visible `'ruin'` and `'station'` structures (ground-snapped via `heightAt`, Option B skylight bays excluded via `isLorePosInOptionBWindow`, and capped cleanly within `MAX_RENDER_INSCRIPTIONS = 64`), ahead of fallback local anchors.
  - Added `checkProximityWhisper(pos)` in `refreshNow` (skipped on initial ring bootstrap/ring swap so approaching a site triggers discovery cleanly): when the player moves within `45 m` (3D distance) of an unstudied carved inscription, calls `studyInscription(site.siteId)` once, emits `arcward:lore-whisper`, and shows a subtle 1-line translucent `[role="status"]` `aria-live="polite"` whisper pill (`Shift+L` hinted once on first discovery) that auto-fades after `6 s`, enforces `>= 8 s` cooldown between whispers, never opens the `Shift+L` modal dialog, obeys `prefers-reduced-motion`, and suppresses cleanly under `.aw-clean` (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `z-index: var(--aw-z-hud-pill, 15)`).
- **`apps/web/src/lore-decoder/boot.test.ts`:**
  - Added end-to-end test verifying `modelSitesFor` ruin/station anchoring, `arcward:lore-whisper` emission + single `studyInscription` unlock within `45 m`, `[role="status"]` `aria-live="polite"` 6 s auto-fade, `>= 8 s` cooldown dedupe, zero forced modal opening, and `.aw-clean` suppression.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/lore-decoder/boot.test.ts src/lore-decoder/render-bridge.test.ts src/flags/clean-view-coverage.test.ts`: `3/3` files, `15/15` tests passed (`refreshNow: 0.2493 ms/call`, well inside `0.5 ms` CPU budget).
- Off-GPU strict workspace check (`TURBO_FORCE=true pnpm check --strict --browser=none`) verified before Part-1 audit; full browser check pending `[chromium-slot]`.
