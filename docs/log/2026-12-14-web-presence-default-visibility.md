# Shared world presence default (#5908)

Fleet GPT-6.3 Astra. Following Paul's accepted shared-world-visible-by-default decision:
start shared players visible, remember explicit pill choices separately from sky-arch
beacons, and keep solo play silent.

- Reproduced the old stealth handshake with a failing test first. The shared client now
  resolves the same default in the worker and in-process paths. Boot reads the registered
  `arcward.live-visibility.v1` setting before connection. Invalid or unreadable values
  stay hidden; a failed write does not prevent a current-session toggle.
- Updated the flag and generated README row. All 51 live-presence and save-registry
  Node tests passed, including repeated visits and `/r/` after a saved public choice.
- On [the preview](https://7b12157d-arcward.kinlan-test.workers.dev/w/delvor-furraszen/ba-bil/-2.5,1)
  two fresh Chromium contexts joined shard 254/0 without input. At the first 3.5 s
  sample both showed `Public · 1H 0AI` and `Hide me`; Playwright counted 6 and 5
  incoming 44-byte frames respectively, matching decoded human actor updates.
- Review follow-up: reproduced both missing storage and successful reads with a failed
  hide write. Only a successful empty read counts as first visit. A failed hide write
  now leaves the player hidden with an aria-live “Hidden until reload” warning: the
  prior public setting can still apply on reload. Both new regressions failed before
  the fix and all 53 focused tests passed afterwards.
