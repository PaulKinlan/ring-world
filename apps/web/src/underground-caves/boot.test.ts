import { expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  adoptSharedAudioGestureContext,
  createAudioGestureUnlock,
} from '../audio/gesture-unlock.ts';
import { attachUndergroundCaves } from './boot.ts';

it('releases only the cave borrow when stopped during audio startup', () => {
  const close = vi.fn(async () => {});
  const ctx = { state: 'running', resume: async () => {}, close } as unknown as AudioContext;
  const caves = createAudioGestureUnlock('flag.underground-caves');
  const take = vi.spyOn(caves, 'takeContext');
  const stop = attachUndergroundCaves({} as App, null, caves);
  // Unlock synchronously, retaining a second borrow while cave modules load.
  const releaseOther = adoptSharedAudioGestureContext(ctx, true);
  try {
    expect(take).toHaveReturnedWith(ctx);
    stop();
    expect(close).not.toHaveBeenCalled();
    releaseOther?.();
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    caves.dispose();
    releaseOther?.();
  }
});
