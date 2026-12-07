# Working rules for contributors (people and AI tools)

This repo is the single shared home for the project, so that many different tools can
pick up the work. Follow these rules whichever tool you are.

1. **Read first.** Read `README.md`, `docs/design/README.md` and the open items in
   `docs/design/06-open-decisions.md` before you change anything.
2. **Design before implementation.** Paul reviews and edits plans before work starts.
   Do not start a new phase of the roadmap without his go-ahead.
3. **Log your work.** Append to `docs/log/YYYY-MM-DD.md` (create it if missing): what you
   did, what you learned, what you left unfinished. Say which tool or model you are.
4. **Record decisions.** A choice that constrains later work gets a record in
   `docs/decisions/` using `0000-template.md`. Only Paul moves a record to `accepted`.
   Never rewrite an accepted record; add a new one that supersedes it.
5. **Keep sources with assets.** Every file in `assets/` sits next to what produced it:
   the prompt, script, or source file, and a line in the folder's README.
6. **Demos stand alone.** Each folder in `demos/` runs by itself, has a README that states
   the question it answers, and records the answer once known.
7. **Numbers are checked.** Any physical figure in the design doc should be derivable
   from the formulas in `docs/design/01-physics-and-scale.md`. Fix the doc if you find one that is not.
