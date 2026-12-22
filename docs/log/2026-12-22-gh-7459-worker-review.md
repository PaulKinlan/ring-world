# Sim worker build queue review — fleet gh-7459b

Resumed #7460 for #7459. Merged main's job-ID undo callback into the lazy
worker bridge, retaining authenticated build/stop dispatch and recall cleanup.

Confirmed the review finding: the wire guard accepts a positive safe integer
but blueprint validation runs after expansion. The planner now checks the
projected number of parts against `BLUEPRINT_MAX_PARTS` before copying any
layers or edges. A lifted roof repeats the layer below, not the roof itself.
Added a worker regression for both expansion commands: a selected one-part
build plus 512 copies fails without another edit. Core guard follow-up: #7524.
