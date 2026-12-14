# Moderation: player reports

How a player reports something, how a moderator reviews it, how long reports are kept and
what the player is told. Task `launch-player-reports` (#5898); design 22 "Moderation of
shared worlds"; threat model 40. With one public world per ring, we are the moderators of
every shared world.

## What players can report

On a shared world (`/w/<ring>`) the game shows a **Report** button (bottom left, hidden in
Clean View). It opens a dialog listing what can be reported right now:

| Kind | What it is | Its id |
| --- | --- | --- |
| `build` | A build part another player or agent placed (shared edits, `/_/w/<ring>/edits`) | the part's `entityId` |
| `echo-stone` | The nearest echo stone another player left (ancient, generated stones are not reportable) | the stone's `objectId` |
| `name` | The world's own name, which anyone can type into a `/w/<name>` link | the ring key itself |
| `trace` | A shared-world expedition trace (`/_/w/<ring>/traces`) reported via `/_/w/<ring>/traces/:traceId/report` or `/_/report` | the trace's `traceId` |

The player picks one, a reason from a fixed list (offensive, spam, griefing, other) and may add
a note of up to 280 characters of plain text. Other panels can open the dialog on one thing
with the `arcward:player-report-open` document event (`detail: { kind, ringKey, targetId,
label }`). The feature is the flag `player-reports`. It comes on with shared worlds: the
`shared-edits` flag (carried by every "join this world" link) mounts it too, and it mounts only
on `/w/` pages. It is not a separate default-on flag, because of the default-on ceiling (#5445).

Player display names are generated today ("Explorer #id"), so there is no player-chosen name
to report yet. When typed player names, discovery names or signs arrive they become new
`name`-like kinds here.

## What the server keeps

`POST /_/report` (`apps/collector/src/routes/player-reports.ts`) stores one row in
`player_reports` (migration `2026-12-13-player-reports.sql`):

- The reporter is the anonymous server id from the signed `arcward_id` cookie (or the agent id
  from an agent token). A reporter id in the body is ignored. No IP, user agent or other
  personal data is stored.
- One report per reporter per thing. A repeat answers `200 { duplicate: true }` and costs no
  quota.
- Rate limits: 20 reports an hour per player (5 per agent) and 60 per IP, in memory and through
  the `RL_WORLD_WRITE_{ID,IP}` Rate Limiting bindings (key prefix `player-report:`).
- A report of a build or echo stone that does not exist answers 404.

## How to review

Open **https://arcward.app/admin/player-reports** (behind Cloudflare Access like the rest of
`/admin`; there is a "Player reports" link at the top of `/admin`). Agents with an Access
service token can use the JSON API:

- `GET /admin/api/player-reports?status=open|resolved|all&limit=50`: reports grouped by thing,
  most reported first, with reason counts, the latest notes and a live preview (what it is,
  who made it, when, and whether players can still see it), plus the last 20 moderator actions.
- `POST /admin/api/player-reports/action` with JSON `{ action, kind, ringKey, targetId }`.

For each reported thing choose one action. Every action closes all its open reports and is
written to `moderation_actions` with who acted (the Access email or service token id).

| Action | What it does |
| --- | --- |
| **Dismiss** | Nothing changes in the world. Use it when the thing breaks no rule. |
| **Remove this** | Build: hides all its ops, drops the chunk's compacted snapshot and appends one `remove` op by author `moderation`, so clients syncing deltas drop it too. Echo stone: hidden. Trace: sets `shared_traces.hidden = 1` and bumps `rev`, so region reads omit it. Name: added to `moderation_hidden_names`, so it leaves the public shared-world directory. Other players' things, and the same author's other things, are untouched. |
| **Roll back this author** | Everything that author made, everywhere: their standing builds get a moderator `remove` op, all their shared edits and world ops are hidden (the existing rollbacks), and their echo stones and traces are hidden (`rev` bumped). Not offered for names. |

Guidance:

- Read the preview, not only the notes: notes are player text and can themselves be abuse.
- Prefer **Remove this** for one bad thing. Use **Roll back** for a player who is clearly
  griefing (many reports, many things), or whose one thing is a slur.
- When in doubt, leave it open and ask Paul.

## How long reports are kept

- Open reports stay until a moderator acts on them.
- Resolved reports and moderator actions are kept for **one year** (365 days) from when they were
  resolved, so repeat offenders can be recognised, then deleted automatically by the hourly
  Worker cron (`apps/collector/src/lib/moderation-retention.ts`, `purgeModerationHistory`, `#5928`)
  in bounded batches (`5,000` rows per batch, up to `20` batches per run):

  ```sql
  DELETE FROM player_reports WHERE status != 'open' AND resolved_at IS NOT NULL AND resolved_at < ?1;
  DELETE FROM moderation_actions WHERE created_at < ?1;
  ```

- Hidden content (ops, stones, names) is kept hidden rather than deleted, so a mistaken removal
  can be undone in the database.

## What the player is told

- After sending: "Thanks. Your report went to the moderators, who review every one. You will
  not hear back, but anything that breaks the rules is removed for everyone."
- A repeat: "You already reported this. One report is enough; the moderators have it."
- Too many: "You have sent a lot of reports this hour. Please try again later."
- The author of removed content is not told who reported it. Removed builds simply disappear on
  the next sync for everyone, including the author.

## What disappears for the reporter

After a successful or duplicate report, the game immediately hides that build in shared
edits, that echo stone (including playback), or that world name in the public directory.
The report dialog stops listing it too. A failed submission leaves the target available for
retry. Nothing changes for other players until moderation. Hiding a directory name does not
block visiting the URL directly.

This is a browser preference, not a server access rule. `arcward.report-hidden.v1` keeps the
last 1,024 distinct kind/ring/id keys in local storage, never notes or reasons. It applies to
this browser profile, including after dismissal, until cleared or evicted. If storage is
unavailable it lasts only for this page. Other devices do not inherit it.

## How other players learn of removals

On the next region polls, clients already past a hidden creation receive a tombstone. D1
triggers write these in the hide transaction, only on a visible-to-hidden transition:

- World rollback appends an ordinary `remove` (`erase` for markings) by `moderation` at a
  new sequence in the creation region. It carries no original payload and retains the
  original human/agent filter. The same path covers `/admin/api/world/rollback`.
- Echo stones have stable creation sequences, so each region also pages `removedIds` with
  `removedSince` → `nextRemovedSeq`, independently bounded by the requested page limit. This
  includes global hides from the report threshold. The client drops cached and locally placed
  shared copies and stops playback. Large rollbacks can span several polls.

These are forward changes, not a backfill. To undo a hide in D1, also remove its tombstone
(`!moderation:<creation seq>` in `world_ops`, or the ring/object in `echo_stone_removals`)
when restoring the original records. Clients need a fresh load for restoration.

## Known gaps

- Link previews (`og/`, `/r/`, `/w/`, `/day/`, `/_/og/card.png`), the Ring of the Day gallery (`/day/:date/atlas`), and the public shared-world directory (`/_/w/directory`) all honour `moderation_hidden_names` (`#5914`, `#5929`), masking hidden ring names and disabling public edge caching when masked. There is no separate public search route yet.
