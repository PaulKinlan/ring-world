# 2026-12-13: M3 exit gate, two open choices for Paul (#4853)

Claude Code (Opus 5.5), thread "Turn the living ring on by default".

## State found (origin/main cf1cd71)
- Season look on the land: #5204-#5212 all closed.
- Hardware matrix #5581 and the four misses it filed (#5714-#5717) closed; post-fix Metal 3 run in
  draft PR 5839 (storm 1440p now 10.859 ms gpuSum p50, fauna 0.29 ms, hero landmarks 0.064 ms).
- Options switches #5582 merged in PR 5844.
- Still open: #5837 (`gpu.sky-flocks` 1.8-2.0 ms p50 on default High starts, fleet agent, draft PR 5840).
- Cave lighting pass after PR 5721: 0.3825 / 0.6089 ms p50 against 0.35 ms.

## What this change does
- `docs/decisions/2026-12-13-m3-living-ring-graduation.md` back to `proposed`: PR 5827 wrote
  "Decided by Paul", but neither project memory nor the project chat records him choosing it.
  The three options went to him as a card; the question file is open again.
- New question `docs/questions/2026-12-13-m3-cave-lighting-budget.md`, also sent as a card.

No code or default changes. Repo checks (`tools/check`) passed.
- 22:26 UTC: Paul chose (card) to raise the cave lighting budget to 0.65 ms: decision `2026-12-13-m3-cave-lighting-budget`; plan and exit gate updated.
- 22:26 UTC: Paul chose (card) Option A, current High mix: graduation decision back to accepted with his card as the record; exit gate updated. Remaining before closing #4853: #5837.
- 2026-12-14 00:50 UTC: main had closed #5837 (PR 5840) and #4853 with a post-fix Metal 3 run (PR 5839). Merged main, kept the cave budget and card citations in the exit gate, set README and plan to M3 done / M4 next.
