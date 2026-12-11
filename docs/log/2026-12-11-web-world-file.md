# 2026-12-11: web-world-file (#4914, idea W8 "Keep your world")

Claude Code (Fable 5.2), thread "Build the save registry". Task file
`docs/tasks/web-world-file.md`, design `docs/design/48-keep-your-world.md`. PR 4983.

## What was built

With `?flags=world-file` (off by default), Options has a "Your world" section:

- "Save my world to a file": the save picker, or a download where there is none.
- "Load a world file": the open picker, or a file input. The file is checked, then a
  question shows what it holds and asks "Add it to my world" (default) or "Replace my
  world with it"; replace asks again. A report follows, then the page reloads.
- `apps/web/src/world-file/ui/`: `panel.ts` (the section, question and report), `files.ts`
  (pickers and fallbacks), `foreign.ts` (the list of records from someone else's file),
  `freeze.ts` (holds storage writes until the reload), `boot.ts` (mounts into the Options
  dialog when it exists). Flag file `apps/web/src/flags/web-world-file.ts`.
- One line outside the folder: the new list is registered in
  `apps/web/src/save-registry/stores.ts` as `foreign-text` (kind `device`), as the
  registry's own tests require. `README.md` flag table regenerated (`pnpm flags:doc`).

## Checks

Chromium, `panel.browser.test.ts`, 11 tests, with fake stores so the game's real saves are
never touched:

- Cancel changes nothing: cancelling either picker, Cancel at the question, Escape at the
  question, and a file that is not a world file.
- Replace asks for confirmation: nothing is written until "Yes, replace my world"; "Go
  back" returns to the question.
- The fallbacks work with the pickers removed: save by download (the downloaded blob reads
  back as a valid world file), load through a file input, cancel on the input.
- Adding a friend's file keeps mine, adds theirs, leaves settings alone and marks their
  text; "This is my own file" marks nothing. A note containing markup is not rendered.
- After a load, writes are held and every way out of the report reloads once.
- `freezeStorageWrites` turns away localStorage, sessionStorage, IndexedDB and private
  file writes, lets reads through, and can be undone.
- The section appears when the Options dialog does and leaves cleanly.

Node, `foreign.test.ts`, 4 tests.

## Walk-through: save, clear, load

Run against the real page from this branch (`pnpm dev`, headless Chromium, software GPU,
`/r/amber-hollow?flags=world-file&q=low`), pickers removed so the fallbacks were used:

1. Opened the page, let it run 12 s, and added a build save and a saved-vistas entry by
   hand (nobody can dig or build in a headless browser).
2. Options, "Save my world to a file": a 913 byte `arcward-world-2026-12-11.arcward`
   downloaded. Status line: "Saved to arcward-world-2026-12-11.arcward (913 bytes)."
3. A new, empty browser profile (the same as clearing site data). No build save there.
4. Options, "Load a world file", chose the file. The question listed "Structures built,
   per ring (1)", "Distance walked and journey milestones", "Saved vistas".
5. Chose replace, confirmed. Report: "3 saved items loaded."
6. Every exported key equalled the original right after the load and still did 1.5 s
   later (before the freeze existed, the journal had already been written back by then).
7. "Reload now". After the reload the build save and the vistas were there, unchanged.

Screenshots of steps 2, 4, 5: project files `world-file/` (options-your-world.png,
load-question.png, confirm-replace.png, loaded-report.png).

On the preview link: see the pull request comment.

## Decisions made here (in design 48, "The buttons")

- "Add it to my world" leaves settings alone (design 48 said settings replace).
- Imported text is marked through a side list, not inside each store's records, so no
  store's shape changes. The player says whether the file is their own; the default is
  that it is not.
- After a load, writes are held and the reload is not optional. Found during the
  walk-through: the running game wrote its old journal back over the loaded one.

## Left unfinished

- Nothing reads the foreign-text list yet (issue #4860 is the first reader).
- "This ring only" (choice KW1) is supported by the format (`rings`) and has no button.
- The flag is off by default; turning it on is a separate pull request after Paul has
  tried it.
- In the headless walk-through the report was sometimes closed by something else on the
  page within a few seconds, which reloads at once. Harmless (the load is complete), but
  a player may not get to read the report. Worth a look when Paul tries it.
