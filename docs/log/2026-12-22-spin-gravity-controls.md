# 2026-12-22: spin and gravity controls in the ring picker

Tool: Claude, working with Joseph Mearman.

The last part of task `spin-gravity`. The sim has had a live spin and the `setSpin` message since #4567 and the exact rotating frame since #6016, but nothing sent the message. `?flags=spin-gravity` now adds controls to the Ring panel.

- A slider from 0 to 4 g, four one-press gravities and Reset, with floor speed, spin rate, time for one turn and the gravity where the player is.
- `apps/web/src/flags/spin-gravity.ts` passes the spin on the sim's `view` message to the picker as `arcward:spin-state`, and the choice back as `setSpin`. Nothing is sent until the player chooses, so the flag alone changes no world. Switching it off restores the world's own spin.
- The picker loads the controls (`spin-ui.ts`) on the first report, so a page without the flag gets only the empty box.
- `releaseControlsForOverlay` moved out of `panel.ts` unchanged, to stay within that file's line cap.

Left out, as the task says: the sky and atmosphere do not follow a changed spin. On a ring lit by the orbital scheme, where one turn is one day, the drawn day keeps its own length. The spin is not in the link either, so a shared address opens at the world's own spin.
