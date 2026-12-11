# 2026-12-11 — Worker `/day/<date>` and `/day/today` Open Graph Metadata, Caching, & Flag-Free Routing (`Closes #4979`)

- **Tool / Model:** Antigravity (`gemini-pro`)
- **Branch / Issue:** `antigravity/fix-4979-day-og-route` (`Closes #4979`)
- **Base commit:** `7d5d5f064` (`origin/main`, post-`#4970`)

## Summary of Changes

- `apps/collector/src/og/moderate.ts`:
  - Imported `dayNumber`, `dayOf`, and `ringOfTheDay` from `@arcward/address`.
  - Exported `isDayPath(pathname)` and `buildDayOgMeta(url, nowMs?)` resolving `/day/<yyyy-mm-dd>`, `/day/today`, and `/day` deterministically in UTC:
    - Fixed valid past/current dates (`date <= today`) compute `ringOfTheDay(date)` with `dependsOnToday: false` and `canonicalUrl: https://<origin>/day/<date>`.
    - `/day/today`, `/day`, `/day/`, invalid calendar dates, and future dates clamp strictly to UTC `today` (`dependsOnToday: true`), never leaking tomorrow's ring name.
    - Delegates visual card resolution (`world-{small,tuned,bishop,orbital,great,island-three,dusk}.jpg` + `/_/og/card.png` fallback + `isVerifiedPreviewRingName` moderation) cleanly to `buildOgMeta`.
- `apps/collector/src/og/html.ts`:
  - Added optional `DayPrebootRewrite` (`{ targetPathAndSearch, date }`) to `injectOgMeta(response, meta, dayPreboot?)` emitting a synchronous inline script before `<script type="module" src="/src/main.ts">` (strictly validated against allowlist regexes and JSON-serialized with `<` escaped).
  - Without `?flags=ring-of-the-day` (including `?flags=no-ring-of-the-day`), rewrites `history.replaceState` to `/r/<ring>?class=...#day=<date>` while merging extra query params and hash state so `/day/*` links boot directly without failing `readAddress`.
  - Yields cleanly when `ring-of-the-day` is in `flags` so `apps/web/src/flags/web-ring-of-the-day.ts` preserves client arrival/refusal banners.
- `apps/collector/src/router.ts`:
  - Consolidated `/`, `/r/*`, `/w/*`, and `isDayPath(pathname)` onto `serveHtmlWithOgMeta(..., { cacheControl, dayPreboot })` with `405` on non-`GET`/`HEAD`, empty-body `HEAD`, `Cache-Control: no-store` whenever `dependsOnToday` is true (never caching `/day/today` or clamped future dates past 00:00 UTC), and `Cache-Control: no-cache` on fixed dates.
- Tests (`apps/collector/src/og/moderate.test.ts`, `apps/collector/src/worker.test.ts`):
  - Added unit + `node:vm` preboot execution tests (fixed date, UTC 23:59:59 -> 00:00:00 flip, future/XSS clamping, cylinder deck variant, `ring-of-the-day` flag yield vs flag-free rewrite) and live `workerd` E2E HTTP tests (`GET`/`HEAD`/`POST` `/day/2026-12-11`, `/day/today`, `/day`, `/day/2099-12-31`, `/day/not-a-date`).
