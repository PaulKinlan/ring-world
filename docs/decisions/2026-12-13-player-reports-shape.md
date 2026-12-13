# Player reports: what counts as a name, how removal reaches clients, and where the API lives

- Status: accepted
- Date: 2026-12-13
- Decided by: proposed by Claude Code (claude-opus-5-5) building `launch-player-reports` (#5898); accepted by Paul as built (decision card, 2026-12-13 23:36 UTC)

## Context

The task spec asks for reports of builds, echo stones and "player-chosen names wherever they are
shown to others", review at `/admin/api/reports`, and removal that a second client sees after
sync. Three things in the code did not fit the spec as written:

1. Player display names are generated ("Explorer #id"). The only typed names shown to other
   people are ring names (any text is a ring, design 07), listed in the public shared-world
   directory.
2. `/admin/api/reports` already serves browser reports (crash, deprecation, ...).
3. Clients sync shared edits by delta (`since=<seq>`). Hiding an op server-side (the existing
   rollback) never reaches a client that already has it.

## Decision

1. A `name` report names a ring name (`targetId` = the ring key). Removing it adds it to
   `moderation_hidden_names`, which the public directory leaves out. New player-written names
   become new report kinds when they exist.
2. The player-reports admin API is `/admin/api/player-reports` (and `.../action`), with the page
   at `/admin/player-reports`.
3. Removing a build hides its ops, drops the chunk snapshot and appends one `build/remove` op
   with author `moderation`. The web shared-edits client drops every entry for that part when it
   receives a moderator remove. Rollback by author does the same for each standing build.
4. The in-game entry point is one Report button and dialog on `/w/` pages, fed by the events
   the shared-edits and echo-stones features already send, rather than a button inside each
   feature's own panel. Other panels can open it on one thing with `arcward:player-report-open`.
5. "On by default wherever shared worlds are on" is met by the `shared-edits` flag (on in every
   join link) also mounting the report panel on `/w/` pages, rather than a new default-on flag:
   the default-on ceiling (`MAX_DEFAULT_ON_FLAGS = 69`, #5445) is full.

## Consequences

- Moderator remove ops appear in the op log; `rollbackSharedEditsByAuthor('moderation')` would
  undo removals, which is acceptable as an undo path.
- Echo stones and world ops still disappear only on a full reload for delta-synced clients
  (follow-up issue). Hide-for-reporter-at-once (design 22) is a follow-up.
