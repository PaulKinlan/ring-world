# 2026-12-08 bench-phone: Start looked like it did nothing (#380 follow-up)

Tool: Claude Code, Opus 5.5.

Paul opened https://arcward.app/bench/phone/ on his phone: the first Start tap seemed to
do nothing; after swiping back it ran (116.5 fps, run dfa5tm).

Cause, reproduced with Playwright Pixel 7 emulation on production: the mobile shell
(#378, a default flag since it merged) installs on coarse-pointer devices and puts its own
dimmed "Tap to start" overlay on the page. It sat under the phone check's Start card, then
stayed over the screen for the whole run once the card gave way to the small "Measuring"
pill, so the run looked like it had not started. The page's full-screen and lock requests
were also awaited before any feedback, with no time limit.

Fix: the phone page turns `no-mobile-shell` on (it asks for full screen and the locks on
its own tap), shows "Starting…" the moment Start is tapped, gives each full-screen, wake
lock and orientation request 1.5 s before treating it as denied, and the running pill says
how long is left and not to touch the screen. New test: a never-settling lock request.
