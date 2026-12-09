# @arcward/perfkit

Wall-clock budget checks for tests that survive a busy CI runner. Node and browser.

- **Layer:** 0. May depend only on packages of a lower layer.
- **Why it exists:** issue #1035. One timed run compared with a fixed limit fails at random
  on shared CI runners. It is its own package, not part of `@arcward/testkit`, because
  testkit's entry point imports Node modules and browser tests cannot load it.

## Contract

The public API is whatever `src/index.ts` exports.

## Using it

```ts
import { measureBudget } from '@arcward/perfkit';

const m = await measureBudget(() => buildThing());
expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10); // AGENTS.md rule 9
```

Each round times the work and then a fixed reference loop straight after it. The round's
time is divided by how slow the reference loop was (from 1 to 6 times), and the best round
is the result. A real regression is slow in every round and on an idle machine, so it still
fails. Never compare a single timed run with a fixed limit.

## Test in under 30 seconds

```
pnpm test perfkit
```

## Do not touch

Files outside this folder.
