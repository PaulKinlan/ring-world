import { describe, expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import { mountLazyFlag } from '../../skeleton/frame-yield.ts';
import { apply, preloadOnboardingUi } from './mount.ts';

// mountLazyFlag invokes its loader synchronously, before scheduling any DOM work.
vi.mock('../../skeleton/frame-yield.ts', () => ({ mountLazyFlag: vi.fn() }));

describe('onboarding lazy imports (#6716)', () => {
  it.each([false, true])(
    'keeps world controls behind first paint (stopped: %s)',
    async (stopped) => {
      vi.mocked(mountLazyFlag).mockClear();
      let paint!: (ms: number) => void;
      const firstFrame = new Promise<number>((resolve) => {
        paint = resolve;
      });
      const stop = apply({ spec: {}, firstFrame } as App);
      await Promise.resolve();
      expect(mountLazyFlag).toHaveBeenCalledExactlyOnceWith(
        preloadOnboardingUi,
        expect.any(Function),
        expect.objectContaining({ priority: 'high' }),
      );
      if (stopped) stop?.();
      paint(1);
      await firstFrame;
      expect(mountLazyFlag).toHaveBeenCalledTimes(stopped ? 1 : 3);
      if (!stopped) stop?.();
    },
  );
});
