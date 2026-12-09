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
    const finish = () => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
      if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      resolve();
    };
    if (typeof requestAnimationFrame === 'function') {
      fallbackTimer = setTimeout(finish, 32);
      rafId = requestAnimationFrame(() => {
        setTimeout(finish, 0);
      });
    } else {
      fallbackTimer = setTimeout(finish, 0);
    }
  });
}
