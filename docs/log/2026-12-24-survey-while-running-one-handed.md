# 2026-12-24: surveying while running in the one-handed layouts

Issue #7565. Signed `[claude]`.

- The issue said that Shift+O sends the ring of light in the right-hand layout. It does not: the
  input code claims the layout's letters before any shortcut sees them. Pressing each of the nine
  letters with the right Shift held showed one that got through, P, which opened photo mode instead
  of surveying.
- Two causes. Survey ignores any press with Shift, so that Shift+E and the like stay shortcuts. And
  photo mode's small listener ran in the capture phase, ahead of the input code.
- Now a letter that a one-handed layout has claimed still surveys while that layout's run key is
  held, in both layouts. A Shift that is not the run key (left Shift in the right-hand layout) still
  makes the P shortcut. Nothing changes in the standard layout.
- Found on the way, not fixed here: the accessibility settings are left out on a low-quality start,
  so a saved one-handed layout is not applied there.
