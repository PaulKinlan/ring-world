import { afterEach, describe, expect, it, vi } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import flag, { SYSTEM_SPACE_FLAG } from './system-space.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('system-space feature flag entry', () => {
  it('registers uniquely in allFlags and stays strictly dormant unless requested', () => {
    const flags = allFlags();
    const matches = flags.filter((f) => f.name === SYSTEM_SPACE_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe(flag);
    expect(flagsOn([], flags).some((f) => f.name === SYSTEM_SPACE_FLAG)).toBe(false);
    expect(flagsOn([SYSTEM_SPACE_FLAG], flags).some((f) => f.name === SYSTEM_SPACE_FLAG)).toBe(
      true,
    );
  });

  it('safely tears down before dynamic import resolves', () => {
    const cleanup = flag.apply?.({
      spec: undefined,
    } as unknown as Parameters<NonNullable<typeof flag.apply>>[0]);
    expect(cleanup).toBeUndefined();
  });

  it('transfers a dedicated MessagePort to the first render worker in configure(boot)', () => {
    const posted: Array<{ msg: unknown; transfer: unknown[] }> = [];
    const fakeRenderWorker = {
      postMessage(msg: unknown, transfer: unknown[] = []) {
        posted.push({ msg, transfer });
      },
    } as unknown as Worker;
    const fakeSimWorker = {
      postMessage(msg: unknown, transfer: unknown[] = []) {
        posted.push({ msg, transfer });
      },
    } as unknown as Worker;

    const boot = {
      workers: (kind: 'sim' | 'render') => (kind === 'render' ? fakeRenderWorker : fakeSimWorker),
    } as unknown as Parameters<NonNullable<typeof flag.configure>>[0];

    const cleanup = flag.configure?.(boot);
    expect(typeof cleanup).toBe('function');
    expect(boot.workers?.('sim', 0)).toBe(fakeSimWorker);
    expect(posted).toHaveLength(0);

    expect(boot.workers?.('render', 0)).toBe(fakeRenderWorker);
    expect(boot.workers?.('render', 1)).toBe(fakeRenderWorker);
    expect(posted).toHaveLength(1);
    expect(
      (posted[0]?.msg as { __arcwardSystemSpacePort?: boolean } | undefined)
        ?.__arcwardSystemSpacePort,
    ).toBe(true);
    expect(posted[0]?.transfer).toHaveLength(1);
    cleanup?.();
  });
});
