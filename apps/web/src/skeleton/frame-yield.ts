/**
 * Yields to a fresh macrotask after the current animation frame renders so heavy staggered
 * setup work never stacks onto the same animation frame (`long-animation-frame` >= 50 ms).
 * Falls back cleanly in Node tests or background tabs (`<= 32 ms` cap).
 */
export function yieldAnimationFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let rafId: number | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let postRafTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== undefined) {
        clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }
      if (postRafTimer !== undefined) {
        clearTimeout(postRafTimer);
        postRafTimer = undefined;
      }
      if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
        const id = rafId;
        rafId = undefined;
        try {
          cancelAnimationFrame(id);
        } catch {
          // Ignore host cancelAnimationFrame errors.
        }
      }
      resolve();
    };
    const scheduleTimeout = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = setTimeout(fn, ms);
      (id as { unref?: () => void }).unref?.();
      return id;
    };
    if (typeof requestAnimationFrame === 'function') {
      fallbackTimer = scheduleTimeout(finish, 32);
      try {
        rafId = requestAnimationFrame(() => {
          rafId = undefined;
          if (settled) return;
          postRafTimer = scheduleTimeout(finish, 0);
        });
      } catch {
        rafId = undefined;
        postRafTimer = scheduleTimeout(finish, 0);
      }
    } else {
      fallbackTimer = scheduleTimeout(finish, 0);
    }
  });
}
