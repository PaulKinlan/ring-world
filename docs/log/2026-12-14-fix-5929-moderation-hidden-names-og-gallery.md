# 2026-12-14 — Honour `moderation_hidden_names` in OG previews & Ring of the Day gallery (`#5929`)

- **Issue:** `#5929` (`size-S`, `found`)
- **Branch:** `antigravity/fix-5929-moderation-hidden-names-og-gallery` (from `origin/main` `20bf1ad27`, merged latest `origin/main`)
- **Design:** `docs/design/22-multiplayer.md`, `docs/ops/moderation.md`

## What changed

1. **Shared moderation hidden-name helper (`apps/collector/src/lib/hidden-names.ts`):**
   - Added zero-dependency `moderationDb`, `isHiddenRingName`, `loadHiddenRingKeys`, `maskHiddenOgMeta`, and `maskHiddenDayAtlas` (with missing-table fallback when migrations haven't run yet).
   - Updated `withoutHiddenNames` in `apps/collector/src/routes/admin-reports.ts` to delegate to `loadHiddenRingKeys`.
2. **Open Graph & Twitter link previews (`apps/collector/src/router.ts`, `og/route.ts`):**
   - Updated `resolveLiveOgMeta` / `serveHtmlWithOgMeta` in `apps/collector/src/router.ts` to mask `moderation_hidden_names` via `maskHiddenOgMeta` across `/r/*`, `/w/*`, and `/day/*` and serve `Cache-Control: no-store` when masked.
   - Updated `handleOgCard(request, env)` in `apps/collector/src/og/route.ts` to mask hidden `?v=` titles before edge cache lookup/put and render without the title banner (`Cache-Control: no-store`).
3. **Ring of the Day gallery (`apps/collector/src/day-atlas/route.ts`):**
   - Updated `handleAtlasGet` to apply `maskHiddenDayAtlas` (masking `ring.name` -> `Ring of <date>` and `ring.address` -> `/day/<date>`) on both live and frozen Ring of the Day gallery responses with `Cache-Control: no-store` (no immutable ETag) when masked.
4. **Docs & Tests:**
   - Updated "Known gaps" in `docs/ops/moderation.md`.
   - Added `apps/collector/src/og/hidden-names.test.ts` covering `maskHiddenOgMeta`, `/r/`, `/w/`, `/day/`, `/_/og/card.png`, live + frozen `/day/:date/atlas`, and missing-table resilience against real in-memory SQLite D1 migrations.
