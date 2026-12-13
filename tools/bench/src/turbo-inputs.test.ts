import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BENCH_ROOT } from './discover.ts';

interface WorkspaceTasksShape {
  readonly packages?: Readonly<
    Record<string, Readonly<Record<string, { readonly inputs?: readonly string[] }>>>
  >;
}

describe('workspace-tasks.json @arcward/tool-bench asset inputs (#5462, #5694)', () => {
  const manifest = JSON.parse(
    readFileSync(resolve(BENCH_ROOT, '../../workspace-tasks.json'), 'utf8'),
  ) as WorkspaceTasksShape;
  const benchTasks = manifest.packages?.['@arcward/tool-bench'];

  it('tracks $ROOT$/assets/models/** and $ROOT$/assets/surfaces/** on all test tasks', () => {
    for (const taskName of ['test', 'test:node', 'test:browser'] as const) {
      const inputs = benchTasks?.[taskName]?.inputs ?? [];
      expect(inputs, `${taskName} inputs`).toContain('$ROOT$/assets/models/**');
      expect(inputs, `${taskName} inputs`).toContain('$ROOT$/assets/surfaces/**');
    }
  });

  it('keeps binary asset globs out of typecheck and lint inputs', () => {
    for (const taskName of ['typecheck', 'lint'] as const) {
      const inputs = benchTasks?.[taskName]?.inputs ?? [];
      expect(inputs, `${taskName} inputs`).not.toContain('$ROOT$/assets/models/**');
      expect(inputs, `${taskName} inputs`).not.toContain('$ROOT$/assets/surfaces/**');
    }
  });
});
