import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const wall = { kind: 'build', ringKey: 'one', targetId: 'wall' } as const;

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('restores accepted targets only in the reporting browser, scoped by kind and ring', async () => {
  let saved: string | null = null;
  vi.stubGlobal('localStorage', {
    getItem: () => saved,
    setItem: (_: string, value: string) => {
      saved = value;
    },
  });
  const { hideReported } = await import('../echo-stones/report-visibility.ts');
  hideReported(wall);
  hideReported(wall);
  expect(JSON.parse(saved ?? '[]')).toEqual(['build/one/wall']);
  vi.resetModules();
  const { isReported } = await import('../echo-stones/report-visibility.ts');
  expect(isReported('build', 'one', 'wall')).toBe(true);
  expect(isReported('build', 'two', 'wall')).toBe(false);
  expect(isReported('echo-stone', 'one', 'wall')).toBe(false);
  saved = null;
  vi.resetModules();
  expect(
    (await import('../echo-stones/report-visibility.ts')).isReported('build', 'one', 'wall'),
  ).toBe(false);
});

it('still hides in memory with damaged or unwritable storage and detaches observers', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => '{',
    setItem: () => {
      throw new Error('full');
    },
  });
  const { hideReported, isReported, onReportsChanged } = await import(
    '../echo-stones/report-visibility.ts'
  );
  const refresh = vi.fn();
  const off = onReportsChanged(refresh);
  hideReported(wall);
  expect(isReported('build', 'one', 'wall')).toBe(true);
  off();
  hideReported(wall);
  expect(refresh).toHaveBeenCalledTimes(1);
});
