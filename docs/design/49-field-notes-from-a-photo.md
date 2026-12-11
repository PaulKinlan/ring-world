# 49. Field notes from a photo (idea W9)

Status: **the first half is built behind `?flags=field-notes` (off by default)**: the facts
(`sim-field-note-facts`, #4915, `packages/sim/src/field-notes`) and the template note in photo
mode (`web-field-note-template`, #4916, `apps/web/src/field-notes/template`). The on-device
model (#4917) is not started. Logs: `docs/log/2026-12-11-sim-field-note-facts.md`,
`docs/log/2026-12-11-web-field-note-template.md`. Idea W9 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Take a photo and a few lines appear under it, the kind a travelling naturalist would jot down: what the land is doing, what is growing, what the light and weather are like, what stands out. It is saved with the photo in the journal and on the postcard. It is always true to the world, because it is written from the survey facts.

## How it works

- The facts come first. For the photo's position, direction and time, one function gathers what is in view: the province, the notable features in the frame, the plant and animal lineages nearby, the weather, the season, where the star is, whether an eclipse is under way. As built (`fieldNoteFacts`): every string in the bundle is a fixed word, a word from the content tables, or a name made from a seed carried beside it, and `fieldNoteFactsAreGenerated` checks that again at run time, so no player's text can ride in.
- A note written from those facts by plain templates works on every machine with no AI at all. That is built first and is the fallback. As built: the note sits under photo mode's controls and follows the view; saving a photo saves a record of it (ring, pose and time, never the words) and a photo entry in the journal; the note is written again from the facts whenever it is shown, so stored or imported data cannot carry anyone's text into it. "Save postcard with note" writes it across the top of a postcard.
- Where Chrome's built-in model is available with image input (the Prompt API), the facts and the photo go to it with a tight brief: three sentences, only what the facts support, no invented names. The answer is constrained to a fixed shape. The model adds a turn of phrase, not information.
- The model is used only if it is already on the device, or after the player asks for it and accepts the download. Nothing is sent to a server.
- It shares the on-device session handling with the sidekick work (`web-sidekick-brain`, issue #4877) and follows the same rule about context: only allow-listed, generated facts go in. In a shared world, other players' names, notes and markings are left out of both the facts and, as far as possible, the frame (the sidekick capture task #4871 hides them).

## What it builds on (checked on `main` at `4ae639e`)

- `apps/web/src/photo-mode`, `postcard`, `journal`: where photos are taken and kept.
- `packages/sim/src/survey`, the notable features list, `apps/web/src/field-guide`: the facts.
- `apps/web/src/builtin-ai`: the existing on-device AI code (issue #4801).
- Design 39 (sidekicks) and design 40 (security).

## Limits and risks

- On-device models are large and not on every machine. The template note means nobody is left out.
- A model can still say something false. The brief, the fixed shape and a check that every named thing appears in the facts reduce it; a note that fails the check falls back to the template.
- Running the model can cost frames; issue #4882 measures that for sidekicks and applies here.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| FN1 | Offer the model download from this feature | No. Use it if present; the sidekick setup owns the download |
| FN2 | Voice of the notes | Plain naturalist, no jokes, varying per ring tone later |

## Flag and tasks

Flag: `?flags=field-notes`. 3 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `sim-field-note-facts` | `packages/sim` | S | 1 | What is in view: the facts for a photo |
| `web-field-note-template` | `apps/web` | S | 1 | A field note from templates, no model needed |
| `web-field-notes-model` | `apps/web` | M | 2 | Let the on-device model phrase the note, checked against the facts |

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.
