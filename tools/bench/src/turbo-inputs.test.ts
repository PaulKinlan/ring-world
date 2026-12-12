import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BENCH_ROOT } from './discover.ts';

interface TurboConfigShape {
  readonly tasks?: Readonly<Record<string, { readonly inputs?: readonly string[] }>>;
}

describe('tools/bench/turbo.json asset inputs (#5462)', () => {
  const turbo = JSON.parse(
    readFileSync(join(BENCH_ROOT, 'turbo.json'), 'utf8'),
  ) as TurboConfigShape;

  it('tracks $TURBO_ROOT$/assets/models/** and $TURBO_ROOT$/assets/surfaces/** on all test tasks', () => {
    for (const taskName of ['test', 'test:node', 'test:browser'] as const) {
      const inputs = turbo.tasks?.[taskName]?.inputs ?? [];
      expect(inputs, `${taskName} inputs`).toContain('$TURBO_ROOT$/assets/models/**');
      expect(inputs, `${taskName} inputs`).toContain('$TURBO_ROOT$/assets/surfaces/**');
    }
  });

  it('keeps binary asset globs out of typecheck and lint inputs', () => {
    for (const taskName of ['typecheck', 'lint'] as const) {
      const inputs = turbo.tasks?.[taskName]?.inputs ?? [];
      expect(inputs, `${taskName} inputs`).not.toContain('$TURBO_ROOT$/assets/models/**');
      expect(inputs, `${taskName} inputs`).not.toContain('$TURBO_ROOT$/assets/surfaces/**');
    }
  });
});
