# 2026-12-13 launch-player-reports (#5898)

Tool: Claude Code (claude-opus-5-5), Paul's project thread "Let players report bad content".
Pull request #5914.

## What I did

- **Route** `POST /_/report` (`apps/collector/src/routes/player-reports.ts`): reporter from
  `withWorldActor` (signed cookie or agent token), body reporter/author ignored; fixed reasons;
  280-character plain-text note; 404 for missing builds/stones; dedupe per reporter+target
  (duplicate costs no quota); hourly limits 20 human / 5 agent / 60 IP plus the
  `RL_WORLD_WRITE_{ID,IP}` bindings (key prefix `player-report:`).
- **Migration** `2026-12-13-player-reports.sql`: `player_reports`, `moderation_actions`,
  `moderation_hidden_names`. Uses the existing D1 database (`arcward_obs`, previews
  `arcward_obs_preview`); no new Cloudflare resources were needed, so nothing was set up
  through the connector. Workers Builds applies migrations on deploy as before.
- **Admin** (`admin-reports.ts`): `/admin/player-reports` page, `GET /admin/api/player-reports`
  (grouped by thing, live preview), `POST /admin/api/player-reports/action` with dismiss /
  remove / rollback-author, each logged with the Access identity. Wired in `admin.ts`, listed in
  the API index, linked from `/admin`.
- **Directory**: `shared-directory.ts` leaves out names in `moderation_hidden_names`.
- **Web**: `apps/web/src/player-reports/` (model, panel, boot) and `flags/player-reports.ts`
  (mounts only on `/w/`; also mounted by the `shared-edits` flag, so it comes with shared worlds
  without breaking the default-on ceiling of 69). `shared-edits/client.ts` drops a build when a moderator
  `remove` op arrives. No browser storage, so no `SAVE_SPECS` entry.
- **Docs**: `docs/ops/moderation.md`; decision `2026-12-13-player-reports-shape.md` (accepted by Paul 2026-12-13).

## Tests

- `player-reports.test.ts` (11): forged author ignored, forged cookie refused, dedupe without
  quota, per-reporter and per-IP rate limits, 404, validation, cross-site refused.
- `admin-reports.test.ts` (11): grouping/preview, dismiss, remove build leaves the author's other
  builds and other authors' builds, snapshot dropped, delta sync gets the remove op, echo stone
  and name removal, name leaves the directory, rollback-author, Access absent outside dev.
- `rate-limit-coverage.test.ts`: `/_/report` consults both bindings and stores nothing on 429.
- `player-reports.worker.test.ts`: two clients in one world in real workerd + D1; B reports A's
  wall, admin removes it, B (delta) and A no longer see it, A's other wall and B's wall stay, a
  third fresh client never sees it.
- Web: `model.test.ts` (7, incl. the client applying a moderator removal),
  `player-reports.browser.test.ts` (4, keyboard-only report flow in Chromium, 44 px targets,
  keys do not leak to the game, nothing on `/r/`).

## Deviations from the spec (see the proposed decision)

- Admin API is `/admin/api/player-reports`, because `/admin/api/reports` is browser reports.
- "Names" are ring names; player names are generated today.
- Files changed outside the task's `owns`, all small wiring: `router.ts`, `admin.ts`,
  `admin-api.ts`, `admin-page.ts`, `shared-directory.ts`, `rate-limit-coverage.test.ts`,
  `apps/web/src/shared-edits/client.ts` (+ new `moderation.ts`), `apps/web/src/flags/shared-edits.ts`, `apps/web/src/flags/player-reports.ts`, `README.md`
  (generated flags table). Plus `player-reports.test-d1.ts` and `player-reports.worker.test.ts`.

## Left for later

- Hide reported things for the reporter at once (design 22): #5926.
- Echo stone / world op removal reaching delta-synced clients without a reload: #5927.
- Scheduled purge of resolved reports after a year: #5928.
- Hidden names in link previews and the ring-of-the-day gallery: #5929.
