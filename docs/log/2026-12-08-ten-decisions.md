# Ten open decisions answered by Paul

Paul asked for the open proposed decisions as cards, one at a time (03:02 to 03:10 UTC).

| # | Decision | Paul chose | Follow-up |
| --- | --- | --- | --- |
| 1 | Ring class ranges and odds | As proposed | none |
| 2 | Sector-word encoding | Made-up words, re-confirm at release | re-confirm with the rude-word filter before release |
| 3 | Local dev protocol | HTTP only, reports on previews (against the HTTPS proposal) | file renamed `local-dev-over-http`; task `obs-unclean-exit` |
| 4 | Deterministic maths | Compiled to WebAssembly (against keeping the TypeScript port) | decision `detmath-webassembly`; task `detmath-wasm` |
| 5 | Telemetry record semantics | The exact shareable link (against seed and 10 m) | task `obs-exact-address` |
| 6 | Ringspec generation rules | As proposed | marked accepted in PR 93 by its thread |
| 7 | Fly camera controls | As built, fly toggle always on | code change in PR 96 by its thread |
| 8 | UI API and HUD metric names | As proposed, names in the shared contract | contract PR by the planning thread; PR 97 marks accepted |
| 9 | Noise octave contract | Splittable layers, as built | marked accepted in PR 92 by its thread |
| 10 | Sector grid geometry | Across counted from the centre line (against counting from one edge) | PR 94 reworked by its thread; `address` carries signed `j` |

Paul also wrote "Crash reports need to be by normal reporting observer". A whole-tab
crash cannot reach a `ReportingObserver` (the page is gone), so the answer given was:
everything the page can see goes through the observer and local logs on HTTP;
endpoint-delivered crash reports are tested on previews; and `obs-unclean-exit` reports
a crashed session on the next load.

The three new tasks are M1.5: M1 scope stays frozen (RR6) and none of them blocks it.
