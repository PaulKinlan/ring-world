# Readiness review: can many agents build this quickly and independently?

- Written 2026-12-08 by Claude (Fable 5.2), as an independent second opinion asked for by Paul.
- Scope: `AGENTS.md`, `docs/plan/`, `docs/tasks/`, `docs/design/09`, the CI workflows, the
  repo checks in `tools/check`, GitHub issues #10 to #61, pull requests #1 to #61, their
  CI runs and review comments, as they stood at about 01:45 UTC on 2026-12-08 (`main` at
  `590c3d8`).
- This report changes nothing but docs. The planning thread acts on Paul's choices.
- Six findings need a choice from Paul. They are marked **RR1 to RR6**, each has a file in
  `docs/questions/`, and each was put to him as a multiple-choice card. Everything else
  has a default that applies unless he says otherwise.

> **Correction, 2026-12-08.** Paul ruled out Cloudflare API tokens and repository secrets:
> deploys use Workers Builds (Cloudflare builds and deploys from a push to GitHub), set up
> through the Cloudflare connector. Where findings 3, 5 and 13 below speak of repository
> secrets or a Cloudflare token, read it that way. The point in finding 13 about
> `pull_request_target` then has no token to leak. Check instead whether Workers Builds
> makes previews for the branches outside tools push.

## Verdict

The structure is good and already working: wave 0 and most of wave 1 merged in under an
hour, pull request checks take 25 to 60 seconds, and the task files are clear enough that
eight agents built eight packages without touching each other's files.

The weak points are not in the task specs. They are in what happens **around** a task:
how work is merged, how it is reviewed, how it is checked on a real graphics card, and
when the parts first meet each other. Speed is currently being bought by skipping those
steps, and the cost is already visible in the repo:

1. `main` is failing its own checks and nobody has been told (finding 1).
2. 23 review comments on 5 merged pull requests arrived after the merge and were never
   answered. Several describe real defects, including two in the shared contracts
   (finding 2).
3. No agent can see what the game looks like or how fast it runs on a real GPU, and the
   quality bar has just been raised to "stunning" (finding 4).
4. Every part is built against a stand-in, and the real parts first meet in one
   medium-sized task at the very end (finding 5).

None of these is hard to fix now. All of them get more expensive with every wave.

## What is working (keep it)

- **Task files.** Front matter with `owns`, `depends_on`, `wave` and `size`; body with
  Consumes, Produces, Steps, Definition of done, Out of scope. A fresh agent can start
  from one file. No `status` field, so no conflicts.
- **Discovery instead of registries.** Passes, workbenches and job handlers are found by
  folder scan. Logs, decisions and questions are one dated file each.
- **Layers and import boundaries are checked by a tool**, not by convention.
- **Fast checks.** Affected-only Turborepo runs; 25 to 60 s per pull request against a
  2 minute target.
- **Stand-ins and workbenches** let wave 2 to 4 tasks start without waiting for each other.
- **Everything is logged in the repo**, so a tool with no access to the conversations
  can still find the reasons.

## Findings that need a choice from Paul

### 1. `main` is red, unprotected, and merges do not wait for anything (RR1)

Evidence:

- 4 of the last 5 runs of the `Main` workflow failed (`2074691`, `ac1ed1f`, `9efab8a`,
  `590c3d8`). The cause is `packages/address/src/address.test.ts`, "parse(format(a)) == a
  over 20k random addresses", which times out at 5 s when every package's tests run at
  once on the runner. It passes on pull requests, because those run only the affected
  packages. It is a timing-dependent test, so it will come and go.
- The plan says failures on `main` open an issue. Nothing does that yet, so the failure
  is silent.
- `main` has no branch protection and no rulesets. The "required" check is required only
  by convention. Auto-merge is off. Merges are a mix of merge commits and squashes, and
  26 branches are left behind because branches are not deleted on merge.
- `docs/design/09` proposes a GitHub merge queue. GitHub offers merge queues only for
  repositories owned by an organisation; this one is owned by a personal account, so it
  is not available here ([GitHub docs](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)).
- One merger (the planning thread) merges by hand. With eight pull requests open at once
  that is the narrowest point in the whole pipeline, and it lives in one conversation.

Prediction: as wave 2 and 3 land, two pull requests that each pass alone will break
`main` together (each was tested against an older `main`). With a red `main`, every agent
that branches from it starts with failing checks and cannot tell its own breakage from
someone else's.

Options:

- **a) Protect `main` and let GitHub do the merging (recommended).** Branch protection
  with the `check` job of the `PR checks` workflow required (the status GitHub reports is
  named `check`); squash only; delete branches on merge; auto-merge on.
  The merger's job becomes "approve by adding a `ready` label", and GitHub merges when
  checks pass. A workflow opens an issue (and adds a `main-red` label) when `Main` fails;
  while that issue is open, only the fix merges. Tests may not depend on wall-clock time.
- b) Keep manual merging, add only the "open an issue when `main` fails" workflow.
- c) Move the repo to a GitHub organisation to get a real merge queue, then do (a).
  Best long term, but changes the repo address and needs Paul to do it.

Why (a): it removes the single hand-operated step without changing where the repo lives,
and takes about an hour to set up. (c) can follow later if merge traffic needs it.

### 2. Review arrives after the merge (RR2)

Evidence: Copilot review runs on every pull request and takes 1 to 10 minutes. Pull
requests were merged 2 to 9 minutes after opening.

| Pull request | Review comments | Answered | Arrived after merge |
| --- | --- | --- | --- |
| 41 repo-scaffold | 7 | 0 | 7 |
| 42 core-contracts | 3 | 0 | 3 |
| 45 AGENTS.md | 1 | 0 | 1 |
| 49 address | 5 | 0 | 5 |
| 54 obs-client | 7 | 0 | 7 |
| 47, 48, 51, 53, 56 | 20 | 20 | 0 |

The 23 unanswered comments are not noise. I read them; the ones I judge real:

- **obs (privacy):** `?telemetry=on` in a link overrides Global Privacy Control, against
  the accepted decision `2026-12-08-telemetry-on-by-default`; the stack scrubber can leak
  part of a URL query value; one unserialisable record (a `bigint` seed, for example)
  throws away a whole pending flush including unrelated errors.
- **core (contracts):** converting a `RingPos` back to absolute `s` loses precision on a
  great ring and can pick the neighbouring tile; the no-shared-memory fallback has no
  declared route for input copies from main to sim; the message type guard accepts
  messages with missing fields.
- **checks:** the import-boundary check can be passed by a sibling package whose name
  starts the same way; the determinism lint reads line by line and misses a banned call
  split across lines; a package may export extra sub-paths unnoticed.
- **address:** `/r//name` opens a different ring instead of failing; `t=0.9999` formats
  to a link that changes when reparsed; a 400-digit `day` becomes `Infinity`.
- **tooling:** `@cloudflare/vitest-pool-workers` 0.23 is deprecated (renamed
  `@cloudflare/vitest-plugin`) and its peer range is Vitest 4, while the workspace pins
  Vitest 5. The `collector` task will hit this.

The contract defects matter most: wave 2 builds on them.

Options:

- **a) Merges wait for the review, with a time limit (recommended).** A pull request is
  ready when checks pass **and** the automated review has posted **and** every review
  thread is answered (fixed, or declined with a reason). If the review has not arrived
  15 minutes after the last push, it may merge. Docs-only pull requests are exempt. One
  catch-up task goes through the 23 open comments now, contracts first.
- b) Keep merging at once; a workflow turns any review comment that arrives after merge
  into a follow-up issue assigned to the task's package.
- c) Turn the automated review off, and rely on tests and Paul's milestone reviews.

Why (a): the review costs minutes and is finding real defects in exactly the files
everyone else builds on. (b) keeps the speed but leaves known defects in `main` for a
while, which is the opposite of what a shared contract needs.

### 3. Outside agents have no way in yet (RR3)

Evidence:

- Every claimed issue is assigned to `PaulKinlan`, because every Claude thread acts with
  Paul's account. The claim says "taken" but not by whom, or by which session, so a stale
  claim cannot be told from a live one and "a claim with no comment for a day may be
  taken over" cannot be applied.
- A tool with its own GitHub identity cannot assign itself or add the `contract` and
  `dependencies` labels unless Paul makes it a collaborator. From a fork it gets no
  preview deployment either, because repository secrets are not given to fork pull requests.
- Several task files tell the agent to "ask Paul through the thread" (`deploy-pipeline`,
  `m1-integration`). Only Claude project threads have a thread.
- `pnpm tasks` prints the board but needs `--done id,id` typed by hand; it does not look
  at the issues. A new agent must work out readiness by cross-reading 30 issues.
- There is a `CLAUDE.md` pointer to `AGENTS.md`, but no equivalent for tools that look
  for their own file, no pull request template, and no five-minute quickstart (Node
  22.18 or later, pnpm 10.28, `pnpm exec playwright install chromium` or
  `ARCWARD_CHROMIUM`, how to run one package).
- Rule 1 asks every agent to read the README, the design index, `06-open-decisions.md`
  and all open questions before changing anything. For a size-S task that is more
  reading than work, and tools with small context windows will skip it silently.

Options (how other tools get access):

- **a) They run as Paul, like the Claude threads do (recommended).** Paul starts the
  tool with his own GitHub login. The claim is: assign the issue, **and** comment
  "Claimed by <tool and model>, <time>", **and** open a draft pull request within 30
  minutes. The draft pull request is the real lock: it is visible, timestamped and shows
  activity. No new accounts.
- b) One bot account per tool, added as collaborators with write access. Claims then
  show who holds them, at the cost of accounts and tokens for Paul to manage.
- c) Forks only. Safest for the repo, but no previews, no labels, no self-assignment,
  and the merger has to do those by hand.

Whichever is chosen, the defaults in "Smaller findings" 9 and 10 apply (a ready list
from `pnpm tasks`, a quickstart, pointer files, a pull request template, and questions
for Paul going on the task's issue instead of "the thread").

### 4. Nobody can see the picture or measure real speed (RR4)

Evidence:

- CI and every cloud agent draw with SwiftShader, a software renderer. That checks that
  a frame is produced. It says nothing about frame time on a real GPU, and little about
  precision, banding, shimmer or popping. A full-screen ray-marched sky at 1080p may also
  be too slow there to test at all.
- Definitions of done ask for things a cloud agent cannot observe: "60 fps on a laptop"
  (`render-core`), "terrain GPU under 4 ms at 1080p on an integrated GPU"
  (`render-terrain`), "no cracks or holes (screenshots in the PR)", "no popping a person
  notices". An agent facing these will either stop, or report numbers from software
  rendering as if they meant something.
- The visual bar was raised on 2026-12-08 (No Man's Sky quality, decision records in the
  graphics thread). The gap between what agents can verify and what Paul will judge is
  now the largest risk to the milestone.
- `bench-harness` plans to open an issue on a 10% regression measured on shared CI
  runners. Those vary by more than that from run to run; it will raise false alarms daily.
- GPU runners hosted by GitHub exist, but only for organisations and they are paid
  ([GitHub changelog](https://github.blog/changelog/2024-07-08-github-actions-gpu-hosted-runners-are-now-generally-available)).

Options:

- **a) Paul's machine is the GPU lab, and definitions of done are split (recommended).**
  Each render task's done list is split into "the agent checks" (tests, a low-resolution
  software screenshot compared with a stored one, CPU time) and "needs a real GPU"
  (frame times, full-resolution screenshots, a short capture). The second list is run by
  one command (`pnpm bench --gpu-check <task>`) on Paul's computer, by him or by an agent
  through a linked session, and the results are committed to the pull request. Pull
  requests waiting for it carry a `needs-gpu-check` label and are batched.
- b) A self-hosted GitHub runner on a machine with a GPU, limited to runs on `main` and
  nightly (never pull requests from forks: on a public repo that would let strangers run
  code on the machine). Automatic numbers every merge, but a machine to keep running.
- c) Move to an organisation and pay for hosted GPU runners. Fully automatic; costs
  money per minute and needs the repo to move.
- d) Accept software screenshots only until M1 review. Cheapest; the first real look
  comes at the end.

Why (a): it works today with what exists, and it makes the limits honest in the task
files. (b) is the natural next step once there is something worth measuring nightly.

### 5. The parts first meet at the end (RR5)

Evidence:

- Waves 2 to 4 are each built against a stand-in: synthetic heights, a fake sim, a stub
  ring spec, a debug pass. The real parts are joined in `m1-integration`, one size-M task
  in wave 5 with twelve dependencies.
- `deploy-pipeline` is wave 3 and depends on `app-shell` and `collector`. Until it lands
  there is no preview deployment, although `09` promises one per pull request and the
  visual tasks need it most. Cross-origin isolation on Cloudflare, the Worker in front of
  static assets, the D1 bindings and the repository secrets are all unproven until then.
- The plan's critical path names `render-terrain` but not `render-sky`. By the sizes in
  the task files the longest chain is `transport → render-core → render-sky →
  render-atmosphere → m1-integration`: `render-sky` is size L, is not marked critical,
  and `render-atmosphere` waits for it. `render-core` is a single funnel in front of
  three of the four largest tasks.

Prediction: integration will be the longest task in M1, not a medium one. The usual
joins fail in the usual places: the sign and frame of the sun direction, the wrap at
`s = 0`, tile border conventions between worldgen and the terrain pass, the floating
origin against interpolated view snapshots, and message shapes that each side
type-checked against its own stand-in.

Options:

- **a) Add a thin end-to-end skeleton in wave 2 and deploy it (recommended).** One new
  small task right after `app-shell`, `render-core` and `sim-core`: the real page, real
  workers, real transport and snapshots, the debug grid moving under real input, deployed
  to a Cloudflare preview. `deploy-pipeline` moves to wave 2 with it. From then on every
  task's done list includes "switched on in the skeleton behind a flag", and
  `m1-integration` shrinks to removing flags. Needs Paul's Cloudflare account step
  (plan section 12) now instead of later. Also mark `render-sky` critical.
- b) Keep the plan, but raise `m1-integration` to size L and split it into three joins
  (ground under the player, sky from the overview, light everywhere).
- c) Keep the plan as it is.

Why (a): it finds the joining problems while they are one flag wide, and it proves the
hosting, headers and secrets in week one instead of at the end.

### 6. M1 keeps growing, and so does the queue at `core` (RR6)

Evidence:

- M1 was defined as "the smallest thing that exercises every seam". Since then it has
  gained artificial light, gamepad input, a trace tool (issue #59, pull request #60),
  and trees in the first prototype (decision L5, pull request #61). Water (section 35),
  the graphics uplift (sections 33 and 34) and open-ended ring classes are being designed
  alongside.
- Each of these wants changes in `@arcward/core`, where the rule is one contract pull
  request at a time. `core-contracts` has the highest fan-out of any task (8 direct
  dependants). `RingClass` is a closed list of five names in `core`; open-ended ring
  classes would touch every consumer.
- `core` as built already differs from the plan's sketches (the plan was patched with a
  paragraph saying so), and it carries the two unfixed defects from finding 2.
- Task files say "change an existing task only before it is claimed", but the design
  under them keeps moving, and some still cite "PR 8" for sections that have merged.

Prediction: by wave 3, contract changes become the queue everyone waits in, and task
specs written on 2026-12-08 describe interfaces that no longer exist.

Options:

- **a) Freeze M1's scope now, and give `core` a steward and change windows
  (recommended).** M1 is what is in `docs/tasks/` today. New systems go to a named next
  milestone ("M1.5: it looks right" for the graphics uplift, trees and water) unless Paul
  swaps something out for them. The planning thread is the steward of `core`: additive
  changes (a new optional field, a new message type) may merge at any time; breaking
  changes are batched into one window at each wave boundary, with the whole workspace
  type-checked. Before a wave opens, the steward checks each of its task files against
  the code that actually merged.
- b) Let M1 grow, but each addition must name what it delays, and Paul approves it on a
  card. Contracts as in (a).
- c) Leave both as they are.

Why (a): the fastest route to a stunning ring is a plain ring that stands up end to end
first. The additions are not lost, they are sequenced.

## Smaller findings, with defaults

These go ahead as written unless Paul objects. The planning thread turns them into tasks.

7. **Workspace links should not need a dependency pull request.** Three separate pull
   requests (#46, #52, #58) did nothing but add `@arcward/testkit` to packages, because
   any change to `pnpm-lock.yaml` must be its own pull request. *Default:* the scaffold
   declares every workspace link the layer table allows, and the rule applies only to
   third-party packages.
8. **`owns` is not enforced.** The checker only confirms the field exists. Nine nested
   overlaps exist by design (for example `app-shell` owns `apps/web/**` while
   `bench-harness` and `m1-integration` own folders inside it), and `deploy-pipeline`
   edits `wrangler.jsonc`, which `collector` owns. *Default:* a pull request check maps
   "Closes #N" to the task file and warns (does not fail) about changed files outside
   `owns` plus `docs/log`, `docs/decisions` and `docs/questions`.
9. **Readiness should be one command.** *Default:* `pnpm tasks --ready` reads issue
   state from GitHub (the repo is public, so no token is needed) and prints the tasks
   that can start now, critical path first. Task issues use one title format (#59 does not).
10. **Onboarding for any tool.** *Default:* a "Start here in five minutes" section at the
    top of `AGENTS.md`; one-line pointer files for other tools next to `CLAUDE.md`; a pull
    request template with the checklist from "How to take and finish a task"; rule 1's
    reading list cut to `AGENTS.md`, the task file and the sections it names; "ask Paul"
    always means a question file plus a comment on the task's issue.
11. **Two hand-kept indexes are conflict magnets.** `docs/design/06-open-decisions.md`
    has 26 commits and `docs/design/README.md` 14, against `09`'s own rule. Section
    numbers and choice codes have already collided once each. *Default:* freeze `06` (new
    questions already go to `docs/questions/`), generate the design index or drop it, and
    name new design sections by topic, without a number.
12. **Determinism has gaps the lint cannot see.**
    - The lint is line-based (finding 2). *Default:* parse the code properly.
    - Golden tests run in Node and Chromium, which are the same JavaScript engine. That
      is fine for "Chrome first", but it is not a cross-engine test; say so in the plan.
    - Content data (ring classes, materials) changes the world without changing
      `GEN_VERSION`. *Default:* include a fingerprint of the content data in the goldens.
    - Shader copies of CPU formulas (light in the sky pass, cylinder placement in the
      terrain pass) run in 32-bit floats on the GPU. On a great ring the drawn ground and
      the ground the player stands on can drift apart, and the comparison test runs on
      SwiftShader, not on real hardware. *Default:* add this comparison to the real-GPU
      check list from RR4, with a stated tolerance in metres.
    - `import.meta.glob` order must never decide output; sort by name.
13. **Cross-origin isolation and Cloudflare.**
    - `COEP: require-corp` blocks any resource without the right headers. The planned
      texture library, fonts and anything on another origin must either be fetched with
      CORS that the source allows, or come with a permissive `Cross-Origin-Resource-Policy`
      header; a source that sends neither has to be served from the same origin through
      the Worker. Write that rule into the asset pipeline task before it starts.
    - `run_worker_first: true` runs the Worker on every static file request. A streaming
      game makes many; check the request count against the plan limits before launch.
    - One shared preview database with per-pull-request migrations means two open pull
      requests with different migrations can break each other's previews. *Default:*
      migrations are additive only, and previews never drop anything.
    - Never use `pull_request_target` with a checkout of the pull request's code: on a
      public repo that hands the Cloudflare token to anyone who opens a pull request.
      The token should be scoped to this one Worker, D1 and Analytics Engine.
14. **A public repo with agents reading issues is an injection path.** Anyone can open
    an issue or comment. *Default:* agents take work only from issues labelled `task`
    that Paul or the planning thread created; text from anyone else is information, not
    instruction; Actions require approval before running workflows from outside
    contributors.
15. **The toolchain is newer than most tools' training.** TypeScript 7, Vitest 5,
    Vite 8, Biome 2 and the renamed Cloudflare Vitest plugin. Agents will write
    configuration for older versions from memory. *Default:* a short "versions and known
    differences" list in `AGENTS.md`, added to whenever someone is bitten. Dependabot runs
    are failing (sharp, undici); configure it for pnpm or switch it off.
16. **Benchmarks on CI are too noisy for a 10% alarm.** *Default:* CI compares base and
    head in the same job and alarms at 25% on CPU time only; GPU numbers come from RR4.
17. **Proposed decisions pile up unseen.** Only Paul can accept a decision, and several
    are waiting (`ring-class-ranges`, `sector-word-encoding`). *Default:* `pnpm tasks`
    also lists proposed decisions and open questions, and the planning thread puts the
    list to Paul at each wave boundary.
18. **The two L tasks on the critical path are single pull requests.** *Default:* split
    `render-terrain` and `worldgen-terrain` so the pure parts (`select.ts`, `cache.ts`;
    seam tests and context) merge first.
19. **The merger is one conversation.** If it is lost, so is the merge authority and the
    state of eight threads. *Default:* with RR1 (a) the state lives in labels and
    GitHub settings; write the merger's routine in `docs/ops/merging.md`.

## Predicted trouble, in the order I expect it

| When | What | Covered by |
| --- | --- | --- |
| Now | `main` red from the address test; agents branch from a failing base | RR1 |
| Now | Wave 2 builds on `core` defects found by review but not fixed | RR2 |
| Wave 2 | `collector` blocked by the Vitest 5 and Workers test plugin mismatch | RR2, 15 |
| Wave 2 | Two pull requests pass alone and break `main` together | RR1 |
| Wave 2 | First non-Claude tool cannot tell which tasks are free | RR3, 9 |
| Wave 2 to 3 | Contract pull requests queue; specs cite interfaces that changed | RR6 |
| Wave 3 | Render tasks report done without a real-GPU number, or stall on it | RR4 |
| Wave 3 | First preview deployment: isolation headers, bindings or secrets fail | RR5, 13 |
| Wave 3 to 4 | Golden files conflict as several agents change generation | 12 |
| Wave 4 | Drawn ground and walked ground disagree on a great ring | 12 |
| Wave 5 | Integration takes longer than any single task before it | RR5 |
| After M1 | The look is judged against the new bar for the first time | RR4, RR6 |

## How I checked

- Read the plan, `AGENTS.md`, `09`, seven task files in full and the front matter of all.
- Computed ownership overlaps and the longest dependency chain from the front matter
  (S = 0.5, M = 1.5, L = 3 days).
- Listed all 79 workflow runs with their results and durations; read the failing log.
- Read every review comment on pull requests 41, 42, 49, 53 and 54, and counted answers
  and timing on the rest.
- Checked branch protection, rulesets and merge settings through the GitHub API.
- I could not see the repository's secrets (not readable from here), so whether the
  Cloudflare secrets exist is unknown. I did not run the test suite myself.
