# 77. Sidekick building: wishes, blueprints and layout scripts

Status: **design, accepted in scope by Paul 2026-12-17** (card WC1 "Everything", decision
`2026-12-17-sidekick-building-everything`; WC3 private first, decision
`2026-12-17-blueprints-private-first`). WC2 (which brain builds) is accepted with option (b): decision
`2026-12-17-which-brain-builds` (accepted 2026-12-19). Tasks: waves 57 to 60, issues #7187 to #7205, flag `?flags=sidekick-build`.

Builds on: `39-ai-sidekicks.md` (sidekick, registry, resolver, brains, §9 security),
`40-security-and-agent-threat-model.md`, `10-digging-and-building.md`,
`70-llm-wasm-decision-framework.md`. Research behind it:
`docs/reviews/2026-12-17-wishcraft-prompt-building-comparison.md`.

## What changes for the player

You ask your sidekick for a thing ("a lookout tower on that ridge", "a ring of lamps round
the lake", "make this taller"). A job card appears and the drone flies over and builds it from
real building parts, part by part, while you keep playing. You can ask for more while it works,
stop any job, and say "undo that". What it built can be saved as a blueprint and placed again
for free.

## 1. Jobs (R1)

Every sidekick request becomes a **job** in the sidekick's queue, shown as a card in the
sidekick panel.

- Phases: `waiting`, `thinking`, `building`, `checking`, `done`, `partial`, `failed`,
  `stopped`. At most 6 cards show; done cards fade after a few seconds.
- Each card: the request (your own words, never anyone else's), the phase, parts placed,
  a stop button. Done says "N parts placed. Say 'undo that' to take it down."
- Stop keeps what was placed (undo removes it). Undo works by job id through the building
  log's rollback by author, as terraform does today (`agent:sidekick:<owner>:<job>`).
- Jobs run one at a time per sidekick; planning for the next job may start while the drone
  builds the current one.

## 2. Streamed changes (R2)

Brains return a stream of typed steps (newline-delimited JSON from the hosted brain; the
on-device brain's tool calls are already a list). Each step is validated and applied as it
arrives. A bad step is skipped and counted ("2 steps skipped"), never fatal.
Metrics: `sidekick.job.first_reply_ms`, `sidekick.job.first_change_ms`, `sidekick.job.ms`,
`sidekick.job.steps`, `sidekick.job.skipped`.

## 3. Blueprints (R3)

A **blueprint** is data only:

```ts
interface Blueprint {
  v: 1;
  parts: Array<{ kind: BuildingPartKind; s: number; u: number; h: number; rot: 0 | 1 | 2 | 3; mat?: number }>;
  tags?: string[];            // owner's own words, private, never sent to a brain from another player
  footprintM: [number, number];
}
```

- Positions are grid cells relative to an anchor (2 m grid, `BUILDING_STEP_H_M` steps),
  so one blueprint fits anywhere and snaps across the ring seam.
- Caps: 512 parts per blueprint (the sim's `BUILDING_MAX_PARTS`), footprint at most 64 by 64
  m, height at most 32 m. The validator rejects anything else with a reason.
- Parts come only from the catalogue. It has 20 kinds: the original 5 plus the 15 added by task
  `content-building-parts-expansion` (#7188, landed) — floor, stair, door frame, window
  wall, arch, post, fence, railing, bridge deck, lamp, roof ridge, ramp, column, platform,
  canopy — each with a render model at our visual bar.
- `mat` picks from a short list of material variants per part kind, never free colours.

Placing a blueprint is a **`build(blueprint, at)`** sidekick behaviour in the sim worker: fly
to the site, check the whole footprint first (reach, protected zones, claims, ground slope,
part budget), then place parts bottom up at a steady rate so others see it go up. Every part
is a normal building op. If the site check fails the job fails with the reason before a
single part is placed.

## 4. Capabilities and references (R8)

New registry capabilities (so WebMCP and remote MCP get them too, with the same checks):

| Name | Effect | What it does |
| --- | --- | --- |
| `build.place_blueprint` | world-edit | Validate a blueprint and queue `build` at a bound place |
| `build.describe` | read | Parts and size of the build at `@target` or `@selected` (counts and kinds, no free text) |
| `build.modify` | world-edit | Taller, wider, shorter, rotate, swap material, remove a part group, on `@selected` |
| `build.save` | local | Save the last job's result to your library |
| `build.from_library` | world-edit | Place a saved blueprint by its local id |
| `build.layout_script` | world-edit | Run a layout script (§6) and place its result |

New bound reference **`@selected`**: what you last selected with the select key (or the
build under the reticle when nothing is selected), resolved by the existing resolver into a
build instance id and its bounds.

## 5. Brains

The same `SidekickBrain` interface as 39 §5, with one more output: a build plan (a blueprint,
a modify step, or a layout script). The tools a plan may use are fixed from the owner's own
command before anything else is read (39 §9).

- **On-device** (Prompt API): commands and small builds (up to about 40 parts), placing and
  modifying, library placement.
- **Hosted build brain** (WC2 option (b), accepted 2026-12-19): a `POST /_/sidekick/build` route in the collector
  Worker that streams NDJSON steps. Requests carry only the owner's command, the allow-listed
  context card, and on solo worlds the capture. The route needs server identity (#5568),
  enforces a per-player daily cap in D1 (count and cost), uses prompt caching for the fixed
  system part, and `POST /_/sidekick/build/warm` primes it when the wish box opens. No prompts
  stored beyond standard request logs.
- **Bring your own**: the same capabilities over MCP, same validation.

Cost meter (R7): the panel shows per-job tokens and cost, and today's spend against the cap,
only when a hosted brain ran the job.

## 6. Layout scripts in a sandbox (R4)

For repetitive or large requests the brain can return a short layout function instead of a
long part list. It runs in the player's own browser:

- A dedicated worker, created only when a script arrives and terminated after, loads a
  QuickJS build compiled to WebAssembly (dependency PR first; 24-day age rule). Our CSP allows
  WebAssembly compilation and forbids JS eval, so this is the only way to run model code.
- The script gets a frozen input: the bound site (footprint, ground heights on the 2 m grid,
  water cells), the part catalogue, and the request's numbers. No world beyond the site, no
  network, no timers, no DOM, no other players' data.
- Limits: 24 KB source, 1.5 s wall time, 32 MB memory, 512 parts out. Over any limit the job
  fails with "the layout was too big".
- The only output is a blueprint, which then goes through the same validator as §3.
- Cost check per design 70 before landing: the QuickJS module is fetched lazily, never on the
  default page; record cold start (fetch, compile, instantiate) and per-run time.

## 7. Look and fix (R5)

After a build job on a **solo** world, the render worker captures 2 small views framed on the
new parts (reusing #4871, 256 to 512 px WebP). A multimodal brain may answer with at most 2
refine passes of modify steps. Phase shows `checking`, then "fixed N things". On `/w/` shared
worlds there is no capture and no refine pass (39 §9.1).

## 8. Library (R6, private first)

- Browser storage under the save registry (new key registered), then synced to your account
  (D1 rows for metadata, R2 for blueprint files) when signed in.
- Search by your own tags and by part counts. Placing from the library needs no brain.
- No sharing between players (decision `2026-12-17-blueprints-private-first`); world files
  that contain builds keep working as today.

## 9. Security (39 §9 and 40 apply in full; the stricter wins)

1. A build job must trace back to a task id from the owner's own input in this session.
   On shared worlds, a brain cannot start a build after reading the world.
2. Blueprints carry no free text that reaches a brain except the owner's own tags in the
   owner's own session.
3. Layout scripts: sandbox above; output is validated data; a script is never stored in a
   blueprint and never shared.
4. Shapes as a side channel: builds are visible, so on shared worlds the agent rate limits
   (design 37) cap parts per minute per sidekick.
5. Hosted brain: server identity, per-player cap, tokens bound to one owner and sidekick,
   never another user's context.
6. Red-team suite extends #4883: hostile builds near the site, hostile tags, script escape
   attempts (infinite loops, huge allocations, prototype tricks), modify on someone else's
   build (refused).

## 10. Performance

- Sim: placing at most 8 parts per tick, within the building tick budget; a 512-part
  blueprint validated in under 2 ms.
- Render: parts use the existing building instance buffer; no new pass.
- Main thread: job cards are plain DOM in the existing panel; no work at 60 Hz.
- Measure frame time while a hosted job streams and while the sandbox runs (task
  `perf-sidekick-build`).

## Tasks

| Wave | Task | Issue | Size | Depends on |
| --- | --- | --- | --- | --- |
| 57 | `contract-sidekick-build` | #7187 | S | - |
| 57 | `content-building-parts-expansion` | #7188 | L | - |
| 58 | `sim-blueprint-validate` | #7189 | M | `contract-sidekick-build` |
| 58 | `capabilities-build-tools` | #7190 | S | `contract-sidekick-build` |
| 58 | `sim-ref-selected` | #7191 | S | `contract-sidekick-build` |
| 58 | `web-sidekick-jobs` | #7192 | M | `contract-sidekick-build` |
| 58 | `dependency-quickjs-wasm` | #7193 | S | - |
| 59 | `sim-sidekick-build` | #7194 | M | `sim-blueprint-validate` |
| 59 | `web-sidekick-stream-apply` | #7195 | S | `web-sidekick-jobs` |
| 59 | `web-layout-sandbox` | #7196 | M | `contract-sidekick-build`, `dependency-quickjs-wasm` |
| 59 | `render-build-check-capture` | #7197 | S | `contract-sidekick-build` |
| 59 | `web-blueprint-library` | #7198 | M | `contract-sidekick-build` |
| 59 | `collector-blueprint-library` | #7199 | M | `contract-sidekick-build` |
| 59 | `collector-build-brain` | #7200 | L | `contract-sidekick-build` (and WC2 = b) |
| 60 | `web-sidekick-refine` | #7201 | S | `render-build-check-capture`, `web-sidekick-stream-apply` |
| 60 | `web-sidekick-cost-meter` | #7202 | S | `collector-build-brain`, `web-sidekick-jobs` |
| 60 | `security-sidekick-build-redteam` | #7203 | M | `sim-sidekick-build`, `web-layout-sandbox`, `capabilities-build-tools` |
| 60 | `perf-sidekick-build` | #7204 | S | `sim-sidekick-build`, `web-layout-sandbox` |
| 60 | `web-sidekick-build-integration` | #7205 | M | the sim, capability, content and web tasks above (hosted brain and account sync join when ready) |
