# First lap uses ring time (#5319)

The initial page snapshot has only display time. On real-time rings the lap now waits for the first worker view, which carries ring time. Free rings still use the snapshot and the worker's `timeS`. No shared view contract changed.

The boot test drives a lap at normal speed, at 100× and with a paused preview, plus a free-clock lap. It checks the start and finish times, travel mode and journal timestamp. Before the fix all three real-clock cases started on the preview timestamp; afterwards all 13 first-lap tests passed.
