# Fix the web browser tests that fail on main after CI moved off GitHub Actions

2026-12-10, planning thread.

After the backlog sweep, `pnpm check` on a fresh `main` failed in Claude cloud
containers (Linux, software WebGPU) on three `apps/web` browser tests.

| Test | Cause | What was done |
| --- | --- | --- |
| `oneill-cylinder/boot.browser.test.ts` forced-colors outline | The test compared the CSSOM text `outline: 2px solid highlight`; this Chromium serialises it as `highlight solid 2px`. Fails every time. | Compare the three parts regardless of order. |
| `skeleton/skeleton.browser.test.ts` "every default feature switched on" | Takes about 20 s alone on a software GPU and hit the 30 s limit when the whole web suite shares the machine. | 90 s limit for this one test. |
| `flags/instant-class-switch.browser.test.ts` live 1 -> 5 -> 3 swaps | Passes alone (10 s). In the full web run the render worker reports `GPU device could not be recreated: no WebGPU adapter`, with 4 tabs and with 1 tab (`CI=true`). Order dependent in the shared browser on a software GPU; known since M1. | Not changed here. Tracked in its own issue. |

Checked with `pnpm check` on the branch: everything passes except the third test.
