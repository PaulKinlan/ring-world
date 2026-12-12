import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import vitestConfig from './vitest.config.ts';

const WEB_ROOT = import.meta.dirname;

describe('apps/web root config test discovery (#5482)', () => {
  it('includes *.config.test.ts in vitest node project, tsconfig.node.json, and turbo.json inputs', () => {
    const projects = vitestConfig.test?.projects ?? [];
    const nodeProject = projects.find(
      (p) =>
        p &&
        typeof p === 'object' &&
        'test' in p &&
        (p as { test?: { name?: string } }).test?.name === 'node',
    ) as { test?: { include?: string[] } } | undefined;

    expect(nodeProject?.test?.include).toContain('*.config.test.ts');

    const tsconfigNode = JSON.parse(
      readFileSync(resolve(WEB_ROOT, 'tsconfig.node.json'), 'utf8'),
    ) as { include?: string[] };
    expect(tsconfigNode.include).toContain('*.config.ts');
    expect(tsconfigNode.include).toContain('*.config.test.ts');

    const turboJson = JSON.parse(readFileSync(resolve(WEB_ROOT, 'turbo.json'), 'utf8')) as {
      tasks?: Record<string, { inputs?: string[] }>;
    };
    expect(turboJson.tasks?.typecheck?.inputs).toContain('*.config.test.ts');
    expect(turboJson.tasks?.test?.inputs).toContain('*.config.test.ts');
    expect(turboJson.tasks?.['test:node']?.inputs).toContain('*.config.test.ts');
  });
});
