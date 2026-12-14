# World file recovery (#5975)

Codex GPT-6. A persistent storage error can break both the initial import and
restoration of previous records. Verify the result and let the player retry
recovery while the page is open.

The new format cases reproduced false success for thrown and silently ignored writes.
Rollback now compares records by ID and encoded content and retains unverified sections
in memory. Retry remains available from Options after dismissing the warning. Closing
or reloading the page loses that in-memory copy. A browser test caught an old close
event clearing a newly reopened dialog. Guarding that event fixed the race.

24 format tests and 12 isolated Chromium panel tests passed in focused runs.
