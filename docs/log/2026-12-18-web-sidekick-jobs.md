# Sidekick job cards (#7192)

Fleet implementer. Building the owner-local job list for the sidekick dialog (design 77 §1).
The integration task #7205 owns flag registration and production wiring; this task owns
`apps/web/src/sidekick/jobs/` and exercises the panel in Chromium.

`mountSidekickJobs` accepts the dialog, flags, owner and sidekick IDs and Stop/Undo
callbacks. Enqueue from local input only; progress must match the address, job and
session task. Never display worker text. Keep at most six cards, evicting history
first. Done cards fade after six seconds unless hovered or focused. No frame loop.

The browser suite failed before the module existed, then passed all six tests in
95 ms in isolated Chromium on 50564a583. Web TypeScript and scoped Biome passed.
The [preview](https://07d1646b-arcward.kinlan-test.workers.dev/?flags=sidekick)
lost its SwiftShader device before the panel mounted (#7221).

Blocked: #7187 was handed back pending #7208. After #7210 lands, replace the
local mirror with `import type { BuildJob } from '@arcward/core'`, merge main,
and run the frozen install and full check before marking ready.

2026-12-21: #7187 landed in #7347. Replaced the local `BuildJob` mirror with the type from
`@arcward/core`; the exhaustive phase map and the owner, sidekick and task checks in
`jobs.browser.test.ts` are unchanged and pass (6 tests).

2026-12-21, after independent review: when six cards are live, a new request now drops the
oldest finished card, else the oldest waiting one, and never the running job (its Stop and
later Undo live there). New browser test queues seven live jobs.
Re-review follow-up: live cards are never dropped. A request beyond six live cards waits in an
off-list overflow (its latest progress kept) and gets a card as soon as a finished card can
make room or a card fades. Test: seven queued jobs, the seventh appears once job 0 finishes,
and job 1 keeps its Stop.

## 2026-12-21: finished cards stay readable while jobs wait

Independent review found that with jobs waiting off-list, a card could be shown and dropped in the
same pass (a job refused while waiting never appeared), and a job's Done or Partial card vanished
the moment it finished. A finished card now stays at least 6.4 s (the length of the done fade)
before it can make room; a timer per finished card promotes the next waiting job when that time is
up. New test: a job that fails while waiting is shown before it is dropped.

Second review: the hold compared wall-clock time after a monotonic timer, so a slewed clock could
leave a card ineligible with no timer left to retry. The timer now marks the card `seen` itself.
A hovered or focused finished card is also kept (as its fade is paused) and frees its slot on
focusout or pointerleave. Test covers the focused case and that dispose clears every timer.
