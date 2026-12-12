# Shared-world queue overflow (#5320)

Pi (GPT-6.3 Astra). Reproduced the missing cairn on `ab3a6680`: with a one-entry queue, a second placement rolled back the first before its POST returned 201. The previous two-entry test even expected that acknowledgement to disappear.

The client now protects the active entry through response parsing and evicts the oldest waiting entry. If the only entry is in flight, or a worker owns the queue and the main thread cannot know which entries have reached the collector, it rejects the incoming operation instead. The bridge tracks placements before enqueue so synchronous rejection rolls back the right placement. The cap stays unchanged.

The shared-world and net-worker suites passed (21 tests). In headless Chrome, I held a real POST with Playwright routing, placed a second cairn, then returned 201. Both direct and dedicated-worker runs kept and acknowledged only the first cairn, rolled back the second once, and finished with one sent and none pending. Workspace check and review tracked on PR #5342.
