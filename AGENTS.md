# Working rules for contributors (people and AI tools)

This repo is the single shared home for the project, so that many different tools can
pick up the work. Follow these rules whichever tool you are.

1. **Read first.** Read `README.md`, `docs/design/README.md` and the open items in
   `docs/design/06-open-decisions.md` before you change anything.
2. **Design before implementation.** Paul reviews and edits plans before work starts.
   Do not start a new phase of the roadmap without his go-ahead.
3. **Log your work.** Add a new file `docs/log/YYYY-MM-DD-topic.md`: what you did, what
   you learned, what you left unfinished. Say which tool or model you are. Do not edit
   another session's log file.
4. **Record decisions.** A choice that constrains later work gets a new record in
   `docs/decisions/`, named `YYYY-MM-DD-topic.md`, using `0000-template.md`. Only Paul
   moves a record to `accepted`. Do not change the decision in an accepted record; add
   a new one that supersedes it.
5. **Keep sources with assets.** Every file in `assets/` sits next to what produced it:
   the prompt, script, or source file, and a line in the folder's README.
6. **Demos stand alone.** Each folder in `demos/` runs by itself, has a README that states
   the question it answers, and records the answer once known.
7. **Numbers are checked.** Any physical figure in the design doc should be derivable
   from the formulas in `docs/design/01-physics-and-scale.md`. Fix the doc if you find one that is not.
8. **Work in parallel safely.** Many agents work here at once. Follow
   `docs/design/09-parallel-development.md`: one thing per file, no hand-edited
   registries or index tables, stay inside the package or folder your task names,
   change shared contracts and dependencies only in their own small pull request.
9. **Performance is a requirement.** Follow `docs/design/08-performance-and-observability.md`:
   respect the frame budgets, and send all telemetry through `obs`.
