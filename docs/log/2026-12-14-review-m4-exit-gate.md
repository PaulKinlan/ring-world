# M4 Shared Worlds exit gate · 2026-12-14

Fleet GPT-6.3 Astra · [#5910](https://github.com/PaulKinlan/ring-world/issues/5910)

Started the evidence review from `0c8646804` while the entry control (#6184) wraps up.
Merged main including #6184 and wrote the [gate](../reviews/2026-12-13-m4-shared-worlds-exit-gate.md).
Verified the five distinct live trial URLs returned HTTP 200 and checked the local links.
Checked shortcuts, visibility and moderation against the web code and runbook. The page cites
existing preview, local write, bundle and Metal measurements; I did not repeat GPU tests.

Ran the page’s production `two-player` command with `--read-only` at `4dc395d2a`.
**Exit 1, 19,696 ms**. One canonical key across 16 samples, shard 254/0, both counts reached 2,
no `explorer-local`, content mutations, page or console errors. Each sent and received five valid
pose frames. Only `poseFramesBothWays` failed: both visibility readings were null before and after
the tool clicked each button. It reads `aria-pressed` but the action now changes text (#6198).

Filed #6195 after tracing the missing tool-to-shared-edits events and #6197 for two over-target
dig samples in the #5906 log. No workarounds. The docs PR leaves #5910 open for Paul's actual
two-device verdict and the follow-up record; no production edits or moderation actions taken.
