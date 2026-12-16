# M4 exit evidence refresh after shared repairs (#6902)

- **Issue:** `#6902` (`Refs #5910`), `[antigravity worker]`
- **Branch:** `antigravity/m4-exit-evidence-refresh-6902`, from `main` at `c8b5c312b` (shared repairs `#6780` merged)
- **Scope:** `docs/reviews/2026-12-13-m4-shared-worlds-exit-gate.md` only. No code. No production writes. `#5910` stays open.

## What changed in the exit gate
- Intro: shared Water House repairs (`#6766`, `#6767`, `#6768`) are on `main`; repair writes need an operator grant.
- Two-device trial: new step 6, **Repair together**, preview only, with A granted `collaborator` through the Worker secret `RING_REPAIR_GRANTS` and B left as a spectator (see `docs/log/2026-12-16-gh-6767.md` for the grant format). Added a **two-minute version** covering steps 1–3.
- Evidence table: new top row for the automated shared-repairs evidence below, explicitly "not a preview or two-device run".
- Smoke section: added the isolated local `pnpm dev` write-mode command and marked the isolated browser recheck on the current build as **pending**. Recorded that the tool does not cover reload, reconnect, spectator denial or repairs; filed `#7085`.
- New "Required for M4, and what can wait" paragraph separating steps 1–3 and moderation (required) from shared repairs (record; failures become follow-ups), travel and lore (M3 recheck), and rendering quality, laptop budgets and public repair membership (later).
- Trial record: new **Repair together** row, `Pending`.

## Automated evidence (Node only, `0` Chromium, local workerd; 16 Dec, `c8b5c312b`)
| Command | Result |
| --- | --- |
| `pnpm --filter @arcward/collector exec vitest run src/ring-repairs` | `2/2` files, `11/11` tests, `9.23 s`. Includes `ring-repairs.worker.test.ts` in live workerd + D1 + Durable Object ("totals multi-player work once, and notifies two clients", door step order and replay without double charge) and `ring-repairs.test.ts` (one completion and one notice across two simultaneous completions; no lost notice during the SSE handshake; visitor, spectator, wrong-ring and malformed-grant denials before D1; tampered cookie and unconfigured secret; hourly cap under concurrency). |
| `pnpm --filter @arcward/web exec vitest run --project node src/ring-repairs src/shared-world` | `13/13` files, `95/95` tests, `4.63 s` (includes `shared-bridge.test.ts`, `shared-bridge-auth.test.ts`, `shared-proof.test.ts`). |
| `pnpm --filter @arcward/tool-bench exec vitest run src/two-player` | `1/1` file, `7/7` tests, `126 ms`. |
| `#6780` Stage-2 (`543fa1dbd`) | `src/ring-repairs/shared-bridge.browser.test.ts` passed in headless Chromium inside the `@arcward/web` targeted browser run (`7` files / `33` tests). |

## Isolated two-client browser recheck (`[chromium-slot]`, 16 Dec 20:05 UTC)
- Merged `main` at `3943f3dca` into the branch with `git merge`.
- Started `pnpm dev` (local Miniflare D1; migrations through `2026-12-16-trace-report-networks.sql` applied). `GET http://localhost:5173/_/health` returned `env: "dev"`. Note: the dev server answers on `localhost`, not `127.0.0.1`.
- `env -u CI pnpm --filter @arcward/tool-bench two-player 'http://localhost:5173/w/delvor-furraszen/ba-bil/-2.5,1' --out <scratch>/two-player.json` (write mode enabled automatically on a dev host). Headless Chromium `159.0.8154.6`.
- Result: **exit 1**, `elapsedMs: 8145`.
  - `sameShard` pass (`254/0` both, ring key `1-dev:06f9910c7bde3b8a:aeacd557f559f2a0`).
  - `summaryCount2` pass (A `[2,2,2,2]`, B `[1,1,2,2,2]`).
  - `poseFramesBothWays` pass (A sent/received `5/3`, B `5/3`, valid 44-byte frames only). Both started `public`; no Go Public click.
  - `sameRingKey`, `noExplorerLocal`, `readOnlySafety` pass.
  - `writes` failed: cairn placed by A visible on B and cleaned up; the tool's dig `POST /_/w/:ringKey/edits` returned `400 ring_spec_required` because `tools/bench/src/two-player/writes.ts` does not send `x-arcward-ring-spec`. Filed `#7092` (smoke tool bug, not a game regression: the game client sends the header).
- Stopped the dev server; `0` Chromium, Vite or workerd processes left. No production or preview traffic.

## Not done here (and why)
- **Automated dig, reload, reconnect, spectator and repair checks in the browser:** blocked on `#7092` and `#7085`; covered by the two-device script meanwhile.
- **Production read-only recheck:** not attempted; the 16 Dec morning attempt failed at navigation (`docs/log/2026-12-16-m4-evidence.md`).
- **Preview shared-repair trial:** needs an operator to set `RING_REPAIR_GRANTS` on an isolated preview; no agent provisions secrets.
- **Paul's physical two-device trial:** pending by design; publishing the checklist is not acceptance.
