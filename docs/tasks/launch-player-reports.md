---
id: launch-player-reports
title: "Players can report a name, build or message; moderators review and remove it"
milestone: launch
wave: 31
package: apps/collector
owns:
  - apps/collector/src/routes/player-reports.ts
  - apps/collector/src/routes/player-reports.test.ts
  - apps/collector/src/routes/admin-reports.ts
  - apps/collector/src/routes/admin-reports.test.ts
  - apps/collector/migrations/*-player-reports.sql
  - apps/web/src/player-reports/**
  - docs/ops/moderation.md
depends_on: []
critical_path: false
size: L
design: [22-multiplayer.md, 40-security-and-agent-threat-model.md, 32-telemetry-privacy.md]
---

## Goal

One public world per ring means the project moderates everything players make
(design 22). Rate limits, server-issued identity (#4859, PR 5568) and admin rollback
by author exist, but a player has no way to report abuse. Build the loop end to end:
report in the game, review in `/admin`, remove, and see it gone in another client.

## Reportable things

Shared-edit builds (`/_/w/...` ops), echo stone messages (`routes/echo-stones.ts`),
and player-chosen names wherever they are shown to others. Each report names the
thing by its existing id, the ring, the reason (a fixed list: offensive, spam,
griefing, other) and an optional short note (plain text, length-capped).

## Steps

1. **Route** `POST /_/report`: verified author from the signed session (never the body),
   per-author rate limit, dedupe the same reporter and target, store in D1 (a new
   migration; the reporter id is the anonymous server id, no other personal data).
2. **Admin**: a Reports view in `/admin` and `/admin/api/reports` (behind Cloudflare
   Access like the rest of `/admin`): open reports grouped by target, a preview of the
   reported thing, actions "dismiss", "remove this", "roll back this author" (reuse the
   existing rollback), each logged with who acted.
3. **Web**: a "Report" action on builds, echo stones and names (aim at it, or from the
   panel that shows it), keyboard and touch reachable, with a short confirmation.
   Behind `?flags=player-reports`, on by default wherever shared worlds are on.
4. **End-to-end test**: two clients in one world; client B reports A's build; the
   admin API removes it; client B no longer sees it after sync; A's other edits and
   B's edits stay.
5. **Write** `docs/ops/moderation.md`: how to review, how long reports are kept, and
   what the player is told.

## Definition of done

- Route and admin tests, including: forged author ignored, rate limit, dedupe, removal
  of one author's item leaves another author's untouched.
- The end-to-end test above passes.
- `pnpm check` passes; any new storage is in `SAVE_SPECS` (client) and the log.

## Out of scope

- Automatic content filtering of free text (separate decision).
- Accounts (design 22).
