# 48. Keep your world (idea W8)

Status: **proposed design; the save registry (#4912) is built, the file and the buttons are not.** Idea W8 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

One button saves everything you have done (digging, building, cairns, atlas, journal, settings) into a single file. Another loads such a file. A friend can open your file and walk your world. And the browser is asked not to clear the saves in the first place.

## How it works

- The first half already has an issue: #4858 asks the browser for persistent storage. This design covers the second half and does not repeat it.
- Step one is an inventory: every place the game writes (IndexedDB stores, private file storage, local settings) is registered in one list with a name, a version and a way to read and write it all. Nothing can be exported that is not on the list, and a test fails when a new store is added without registering.
- The file is one container: a small header (format version, game build, ring keys, date) and one section per registered store, compressed with the browser's built-in compression. The extension is `.arcward`.
- Saving uses the file picker (File System Access) where it exists and a plain download where it does not. Loading uses the picker or a file input.
- Loading asks: replace everything, or merge. Merge is per store and only where the store says it can (atlas and journal can; settings replace).
- A loaded file is untrusted input. Every section is checked against its store's schema and size limits before anything is written; names and notes are treated as text, never as markup; a bad file changes nothing.

## The save registry (built, #4912)

`apps/web/src/save-registry/` holds the list: 51 stores, each with a name, a version, a
kind and the storage names it uses. 40 go into a world file (kinds `world`, `progress`,
`settings`); caches, per-machine facts and per-tab marks are listed so the tests know them
and are never exported. Stores are read and written where they live (decision
`2026-12-11-save-registry-reads-storage-directly`), so no store's own code changed. Merge is
per record: a ring the player already has is kept. Two tests fail when a store is added
without an entry: one reads the source, one starts the page. The inventory is in
`docs/log/2026-12-11-app-save-registry.md`; how to add an entry is in the folder's README.

## What it builds on (checked on `main` at `4ae639e`)

- `apps/web/src/atlas-store`, `offline-cache`, the journal, cairns, digging and building stores: read each before listing it.
- Issue #4858 (persistent storage).
- Design 22: single-player saves live in the browser's private storage.

## Limits and risks

- A file from a friend can carry text they wrote (cairn notes, names). That text must not reach an AI sidekick's context as instructions (design 40, issue #4860); imported text is marked as foreign.
- Old files: the header version lets a newer game read older files; a file from a newer game is refused with a clear message.
- Size: digging edits can be large. The export streams section by section and shows progress.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| KW1 | One file for everything, or one per ring | Everything by default, with "this ring only" as an option for sharing |
| KW2 | Automatic backups to a chosen folder | Later; needs the folder permission to persist |

## Flag and tasks

Flag: `?flags=world-file`. 3 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `app-save-registry` | `apps/web` | S | 1 | One list of everything the game saves |
| `app-world-file-format` | `apps/web` | M | 1 | The .arcward file: write, read, check |
| `web-world-file` | `apps/web` | S | 1 | Save to file and load from file in Options |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
