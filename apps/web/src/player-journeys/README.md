# Complete Player Journey Regression Suite (`#5992`)

End-to-end integration matrix protecting player progress across tab boundaries, multi-store world merges, rollback recovery, ring switches, arrival goals, live options, reconnect backoff, and journal quota resilience, verified with independent fresh-reader assertions.

## Commands

- **Single scenario (Node, off-GPU):**
  ```bash
  pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts -t "two-tabs"
  ```
- **Quick smoke subset (reproduced failures `#5976`, `#5974`, `#5975`, plus `#5977` & `#5978`):**
  ```bash
  pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts -t "smoke"
  ```
- **Full 10-row Node matrix (runs forward + reverse repeatability & controlled fault proofs):**
  ```bash
  pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts
  ```
- **Chromium DOM + storage journeys (requires `[chromium-slot]`):** These tests run only in the isolated project because they don't exercise worker transport.
  ```bash
  pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/player-journeys/player-journeys.browser.test.ts
  ```
- **Separate copy-mode check (requires `[chromium-slot]`):** To verify app boot with the non-isolated worker fallback, run the app tests, not the journeys.
  ```bash
  pnpm --filter @arcward/web exec vitest run --config vitest.copy.config.ts src/app.browser.test.ts
  ```

## Flags, Fixtures & Collector Dependency

- **Required runtime flags covered:** `?flags=first-lap,expedition-journal,lore-decoder,first-light,vista-hunts,options-drawer,live-presence` (tested cleanly against isolated stores without mutating real player saves).
- **Shared reference fixtures (`#5994`):** `amber-hollow`, `tessaly-dawn`, `cylinder:1:islandThree`.
- **Collector dependency:** `none` — all 10 scenarios run offline against isolated disposable storage (`FakeStorage`, `SaveRegistry`) and deterministic socket mocks (`reconnect` has `optional-local` parity when paired with local collector dev tests).
- **Touch & keyboard paths:** `player-journeys.browser.test.ts` drives `<dialog>` keyboard `Escape`, radio selection, pointer `.click()` on load/proceed/export controls, and `pagehide` / `visibilitychange` lifecycle transitions.
