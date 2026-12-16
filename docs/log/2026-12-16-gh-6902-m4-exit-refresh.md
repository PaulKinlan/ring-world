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

## Not done here (and why)
- **Isolated two-client browser recheck** (`two-player` against local `pnpm dev`): needs Chromium; waiting for the shared `[chromium-slot]`. The command is in the gate.
- **Production read-only recheck:** not attempted; the 16 Dec morning attempt failed at navigation (`docs/log/2026-12-16-m4-evidence.md`).
- **Preview shared-repair trial:** needs an operator to set `RING_REPAIR_GRANTS` on an isolated preview; no agent provisions secrets.
- **Paul's physical two-device trial:** pending by design; publishing the checklist is not acceptance.
