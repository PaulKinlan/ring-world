# M4 “Shared Worlds” — exit gate

**Open · 16 December 2026 · [#5910](https://github.com/PaulKinlan/ring-world/issues/5910).**
The production presence check now passes. The [building and digging controls](../log/2026-12-14-fix-6195-shared-edits-player-tools.md)
now send and apply shared edits on `/w/`. **Paul’s two-device trial is pending:** check that each
player actually sees the other move, build and dig. [Dig delivery](https://github.com/PaulKinlan/ring-world/issues/6197)
met the one-second delivery target in all 15 preview samples after [#6217](https://github.com/PaulKinlan/ring-world/pull/6217).
That measurement stops before drawing the cut on screen.
Shared Water House repairs on `/w/` landed on 16 December ([#6766](https://github.com/PaulKinlan/ring-world/issues/6766),
[#6767](https://github.com/PaulKinlan/ring-world/issues/6767), [#6768](https://github.com/PaulKinlan/ring-world/issues/6768);
`main` at `c8b5c312b`). Repair writes need an operator-provisioned grant, so everyone else is a spectator.
See the [gap audit](2026-12-13-m4-shared-worlds-gap-audit.md) and [plan §4](../plan/2026-12-09-future-milestones.md).

## Paul’s two-device trial

Use two WebGPU devices with separate browser profiles and keyboards. Record the build, devices,
browsers and quality settings. The links open the live game; use the same paths on an isolated
preview for test edits and moderation. Check **what the other screen shows**, not just the HUD.

1. **Meet.** On A open the [solo hillside](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1).
   On B open [the shared hillside](https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1).
   On A choose **Explore with others** → **Enter shared world**. The view should stay put.
   Fresh profiles start public. Walk apart, turn and check that each sees the other move.
   On B choose **Hide me**, reload and check A still cannot see B. Choose **Go Public** to rejoin.
2. **Build together.** Open [the build site](https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1)
   on both. Find level ground outside the 35 m spawn and landmark protection zones. On A press
   **Shift+B**, select a supported part and press **B** to place. B should see it without refreshing
   and be able to add a neighbouring part. Reload A: both parts should remain.
3. **Dig together.** Open [the same site with the digging tool](https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1?flags=digging)
   on both. Shared sync alone does not enable this tool. On B use **Shift+Q** to check the carve
   mode, aim at nearby ground and press **Q**. A should see the cut within a second. Extend it
   from A, then reload B and check both cuts. Record a missing change as a failure, even if the
   local tool worked. Choose **Back to solo**: the peer and shared changes should be absent.
4. **Travel.** In [Amber Hollow](https://arcward.app/r/amber-hollow?class=great&t=0.5) press **Z**,
   select an unlocked destination, repair any broken segment and board. Check the ride, arrival and return of walking control.
5. **Read the ring.** In [Velvet Ridge](https://arcward.app/r/velvet-ridge?class=great) press
   **Shift+L**. Compare the ring history on both devices, then study a site inscription and check
   the decoder’s progress. A panel opening alone does not prove the ride or the survey works.
6. **Repair together (preview only).** This needs an isolated preview whose Worker secret
   `RING_REPAIR_GRANTS` grants A `collaborator` on Sill Weir and leaves B out
   ([how grants work](../log/2026-12-16-gh-6767.md)). Never provision test grants on production.
   On both open `/w/sill-weir/fon-bol/21.855,-29.768?flags=hero-landmarks,ring-repairs` on that preview
   and walk to the Water House doorway. On A perform a repair step: B should see the step count
   rise without refreshing. On B try a step: it should say **Read-only shared visit** and change
   nothing. Finish the four steps on A; both should see the segment light and the shutter open.
   Reload both: the repair should stay complete and play no second completion cue.

### Two-minute version

For a quick pass, do steps 1–3 only:
A `/r/…` → **Explore with others** → **Enter shared world**; B opens the same `/w/…` link. Walk
apart and back (both move?). B **Hide me**, reload (A cannot see B?), **Go Public**. Outside spawn,
A **Shift+B**, **B** to place; B adds a neighbour. With `?flags=digging`, B **Q** at the ground; A
sees the cut? Reload both: parts and cut still there? Note the time to each visible change.

## Evidence and budgets

| Check | Result and limits |
| --- | --- |
| [Isolated local recheck, 16 Dec 20:05 UTC](../log/2026-12-16-gh-6902-m4-exit-refresh.md) on `3943f3dca` | **Failed** (exit 1) in **8,145 ms**, headless Chromium 159.0.8154.6, local `pnpm dev` with Miniflare D1. Both started public, shared shard 254/0 and counted two humans. Poses sent/received: A **5/3**, B **5/3**. One ring key, no `explorer-local`. A’s cairn reached B and was removed. The tool’s own dig request was refused `400 ring_spec_required` because it omits the ring-spec header the game sends ([#7092](https://github.com/PaulKinlan/ring-world/issues/7092)). No production traffic. |
| [Shared repairs, 16 Dec](../log/2026-12-16-gh-6902-m4-exit-refresh.md) on `c8b5c312b` | Automated only. Collector in local workerd + D1 + Durable Object: **11/11** tests, including two live clients notified, multi-player work totalled once, one completion across two simultaneous finishes, and visitor, spectator and wrong-ring denials. Web bridge: **13** files / **95** tests (`ring-repairs/`, `shared-world/`); [#6780](https://github.com/PaulKinlan/ring-world/pull/6780) browser check passed in headless Chromium. Not a preview or two-device run. |
| [Entry](../log/2026-12-14-m4-5909-web-shared-world-entry.md) and [visibility](../log/2026-12-14-web-presence-default-visibility.md) | Solo remains the default. Two fresh preview clients joined shard 254/0 and received **6 and 5** pose frames by 3.5 s without pressing Go Public. Not an avatar rendering check. |
| [Production recheck, 14 Dec 19:21 UTC](../log/2026-12-14-review-m4-exit-gate-refresh.md) | **Passed** in **7,174 ms** after the [visibility fix](../log/2026-12-14-fix-6198-two-player-smoke-visibility.md). Both stayed public without a click and counted two humans on shard 254/0. Poses sent/received: A **8/9**, B **9/6**. Read-only; no edit or rendering check. |
| [Before the fix, 14 Dec](../log/2026-12-14-review-m4-exit-gate.md) | **Failed** (exit 1). Both saw two humans on shard 254/0, each sent and received five valid poses, and neither wrote content. The tool could not read visibility and clicked both toggles. `poseFramesBothWays` requires confirmed public state: [#6198](https://github.com/PaulKinlan/ring-world/issues/6198). |
| [Earlier smoke, 13 Dec](../log/2026-12-13-feat-5904-tools-two-player-smoke.md) | Production read-only passed then; local write mode **passed** (7,647 ms). B read A’s cairn and dig over HTTP; the cairn was removed. These runs used Go Public and bypassed the build and dig controls. |
| [Dig delivery after #6217](../log/2026-12-14-gh-6197.md) | On the same preview collector, **13/15 → 15/15** cross-border digs reached the other client within one second. Median **828 → 576 ms**, maximum **1,096 → 769 ms**. Measured from POST start to the remote delta in Node clients. Visible latency and persistence still need the two-device trial. |
| [Earlier live refresh](../log/2026-12-14-web-shared-world-live-refresh.md) · target ≤1 s from POST start | Preview marking applied in **605 ms**. Cross-border digs reached the remote client in **1,160 / 1,007 / 981 / 984 ms**, before rendering. Two misses: [#6197](https://github.com/PaulKinlan/ring-world/issues/6197). |
| [Shared bundle](../log/2026-12-14-m4-5907-web-shared-worlds-bundle.md) | Initial HTML and preloads **109,203 / 115,000 B** gzip (+921 B). |
| [Travel, building and lore defaults](../log/2026-12-13-feat-5905-across-the-ring-defaults.md) · [CPU](../design/08-performance-and-observability.md) and [GPU](../design/34-rendering-pipeline.md) | Apple Metal 3, High, solo Amber Hollow, two runs: simulation p50 **0.169 / 0.176 ms** (2 ms), UI **0.104 / 0.098 ms** (1 ms). GPU frame p50 **8.580 / 7.209 ms**, summed passes **12.467 / 8.094 ms**. One sum exceeds the 12 ms hero reference. Not a shared scene or a laptop (8 ms) result. |

The [16 December morning recheck](../log/2026-12-16-m4-evidence.md) could not connect to production.
The 14 December run remains the latest production result; the isolated run above is the latest
presence result on the current build.

Repeat the [smoke check](../ops/two-player-smoke.md) on the trial build. Keep production read-only:

```sh
pnpm --filter @arcward/tool-bench two-player 'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1' --read-only
```

Run edits only against an isolated stack. Local `pnpm dev` uses its own Miniflare D1 and turns
on the write phase automatically:

```sh
pnpm dev
pnpm --filter @arcward/tool-bench two-player 'http://localhost:5173/w/delvor-furraszen/ba-bil/-2.5,1'
```

The isolated recheck on 16 December (top row) confirmed presence, poses and the cairn round
trip, but the dig write cannot pass until the tool sends the ring-spec header ([#7092](https://github.com/PaulKinlan/ring-world/issues/7092)).
The tool also does not yet check reload, reconnect, spectator denial or shared repairs
([#7085](https://github.com/PaulKinlan/ring-world/issues/7085)), so those stay with the two-device trial.

### Required for M4, and what can wait

Required: steps 1–3 seen on two devices, the moderation pass below, and no production test
writes. Shared repairs (step 6) are new: record them, but a failure there should become a
follow-up rather than reopen meeting, building and digging. Travel and lore (steps 4–5) are M3
features rechecked here. Avatar rendering quality, laptop GPU budgets and public repair
membership belong to later work.

## Trial record

Record the preview build, device pair, browsers, quality settings and time alongside these results.
Use separate disposable identities and record both directions where applicable.

| Trial | Evidence to record | Result |
| --- | --- | --- |
| Meet and reconnect | Both see motion, hiding survives reload, rejoining restores visibility | Pending |
| Build and dig | Time to visible change, both contributions after reload, solo isolation | Pending |
| Travel and lore | Ride and dismount, matching history and inscription | Pending |
| Moderation | Report, rollback scope and independent work on a fresh client | Pending |
| Repair together | Live step count on B, read-only refusal on B, both lit after completion and reload | Pending |

## Moderation and sign-off

On an isolated preview, have B use **Report** on A’s test build, choose a reason and submit.
Check it disappears for B. In the Access-protected **Player reports** queue, verify the target
and author before choosing **Roll back this author**. Unlike **Remove this**, this affects that
author across worlds. Check a fresh client no longer sees A’s work and still sees B’s independent
work. Use disposable authors only. See the [moderation runbook](../ops/moderation.md).

Do not count [**Hide History**](../log/2026-12-14-fix-6205-shared-edits-drawer-undo.md) as rollback:
it only hides rows on that device. **Cancel Pending** only cancels edits still queued for sync.

**Before closing #5910:** record Paul’s actual observations for each step, including visible lag,
visual defects and the moderation result. If the trial passes, link Paul’s accepted decision in
[`docs/decisions/`](../decisions/). Otherwise link a reproducible follow-up for each failure and
keep M4 open for a retest. Publishing this checklist is not acceptance.
