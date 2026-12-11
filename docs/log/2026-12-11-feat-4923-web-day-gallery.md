# 2026-12-11 — `web-day-gallery` (`#4923`): Shared atlas view, arch layer, postcard offering, and past-day gallery

- **Agent / Model:** `[antigravity auto]` (`light`)
- **Task:** `docs/tasks/web-day-gallery.md` (`Closes #4923`)
- **Design:** `docs/design/51-ring-of-the-day.md` (idea G1, Ring of the day)
- **Branch:** `antigravity/feat-4923-web-day-gallery`

## What was built

1. **Privacy-safe shared atlas client (`apps/web/src/day-gallery/client.ts`):**
   - Runtime-validates `GET /day/:date/atlas` via `parseDayAtlasDocument`, strictly allowlisting counts, sector/feature IDs, and same-origin same-day `/day/:date/postcard/<64-hex>` image URLs while stripping any extra properties (no player names, author IDs, or votes ever survive parsing).
   - Swallows transport/server errors cleanly (`{ ok: false, unreachable: true }`) so offline/unreachable states never leak errors or broken banners.
   - Submits strictly closed `{ sectorId, featureId? }` surveys via `POST /day/:date/survey` and offers captured postcards via `POST /day/:date/postcard` (auto-downscaling via Canvas 2D to `<= 256 KiB` when needed).
2. **"Found so far" layer on the atlas and on the arch (`apps/web/src/day-gallery/found-layer.ts`):**
   - `computeFoundSectors` maps surveyed sectors onto ring coordinates via `sectorSizeM(spec)` with log-scaled surveyor heat intensity.
   - `mountFoundArchLayer` projects surveyed sectors onto the overhead ring arch on a pointer-transparent Canvas 2D overlay (`z-index: 6`) using `archLocalVector` + `projectDirection`.
   - `createFoundAtlasStrip` mounts a horizontal ring-circumference band + top sector count chips inside `.aw-p-atlas` (and inside the Gallery modal).
   - Both layers stay strictly `hidden` whenever the server is unreachable or zero sectors have been surveyed, and hide automatically under Clean View (`.aw-clean`).
3. **Gallery modal for live and frozen days (`apps/web/src/day-gallery/gallery.ts`):**
   - Native `<dialog>` built with pure DOM calls (zero `innerHTML`, zero voting/ranking controls, zero player names).
   - Renders `Live today` vs `Frozen archive` state badge, generator-shift notice on frozen days, explorer/sector/find/postcard counters, the "found so far" ring band, chronologically ordered postcard grid with click-to-inspect lightbox, and the `"Walk this ring"` link.
4. **"Offer this postcard to today's gallery" flow (`apps/web/src/day-gallery/offer.ts`):**
   - Appears when `arcward:postcard` fires on today's live unfrozen ring, offering one-click anonymous submission with live status feedback and immediate gallery refresh.
5. **Flag-only lazy wiring (`apps/web/src/flags/web-ring-of-the-day.ts`, `apps/web/src/day-gallery/boot.ts`, `style.ts`):**
   - Loaded lazily inside `?flags=ring-of-the-day` (`0 B` cold-boot impact when flag is off).
   - Ref-counted stylesheet (`aw-dg-style`) with zero `!important`, zero `.aw-ui[hidden]`, canonical `hud-z-ladder` rungs, `prefers-reduced-motion: reduce`, and `@media (forced-colors: active)`.

## Verification

- Tests written first:
  - `apps/web/src/day-gallery/day-gallery.test.ts` (Node unit tests: unreachable hiding, adversarial player-name/author/vote stripping, off-origin/XSS URL rejection, sector heat & arch projection, closed survey JSON & postcard offering).
  - `apps/web/src/day-gallery/day-gallery.browser.test.ts` (Real Chromium tests: unreachable hiding, live day layer + postcard offering + zero player names + Clean View, frozen past day gallery + walk link + teardown).
- Real page in headless Chromium (`pnpm dev`: Vite + the real collector Worker with local D1, `?flags=ring-of-the-day&q=low`, 1280×1240):
  - **Live day** (`2026-12-11`, Lokon Fintis, orbital): seeded through the real collector HTTP API: 8 server-issued identities, 60 accepted sector/feature surveys (the server's own `sectorFeatures` check refused the rest), 3 offered postcards (real in-game renders from earlier logs, PNG, `201`). `GET /day/2026-12-11/atlas` then returned `8 explorers · 5 sectors · 10 finds · 3 postcards`. Opened from the Today's ring card's **Gallery** button:
    [live-day-gallery.png](2026-12-11-feat-4923-web-day-gallery/live-day-gallery.png)
  - **Frozen day** (`2026-12-09`, Gele Busul, small ring): past days refuse writes, so this day's `/atlas` JSON and postcard images were route-mocked in Playwright with the collector's exact document shape; everything else (route, card, gallery) is the real page. Opened via `/day/2026-12-09` then **Gallery**:
    [frozen-day-gallery.png](2026-12-11-feat-4923-web-day-gallery/frozen-day-gallery.png)
  - Element-only captures of the dialog: headless Chromium crashes when the 3D canvas itself is captured (same note as `docs/log/2026-12-11-web-seed-carrying.md`).
- The first real-page capture found two bugs the unit and browser tests could not see, both fixed in this PR:
  1. Postcard `<img>` elements carried `width`/`height` attributes (1920×1080), and without `height: auto` the attribute height won over `aspect-ratio: 16 / 9`, so each card was ~1080 px tall. `.aw-dg-card-img` now sets `height: auto`.
  2. The found-so-far band drew each sector starting at its midpoint, so a sector covering half a small cylinder showed as the right half of the band. Marks now start at the sector's own start (`sNorm - sSpan / 2`).
- `pnpm check` (full, with Chromium) result is recorded on the pull request.
