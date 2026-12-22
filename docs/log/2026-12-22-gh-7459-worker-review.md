# Sim worker build queue review — fleet gh-7459b

Resumed #7460 for #7459. Merged main's job-ID undo callback into the lazy
worker bridge, retaining authenticated build/stop dispatch and recall cleanup.

Confirmed the review finding: the wire guard accepts a positive safe integer
but blueprint validation runs after expansion. The planner now checks the
projected number of parts against `BLUEPRINT_MAX_PARTS` before copying any
layers or edges. A lifted roof repeats the layer below, not the roof itself.
Worker regressions cover both commands with 25-part layers and edges:
20 additional copies exceed 512 parts even within the axis limits proposed
in #7524. Both jobs fail without another edit. All 14 worker tests passed.

34 focused worker and queue tests passed (64 parts at 8/tick: 0.2047 ms raw,
0.1628 ms normalized vs 0.2 ms budget). The first merged check passed sim
Chromium but missed the unrelated default-passes gzip cap by 6 bytes (#7525).
Consolidated layer expansion into one bounded loop and removed temporary
copy arrays in both expansion paths; no render or budget changes.
