// Inspect the original (possibly shadow-DOM) target before capturing game input.
export function eventTarget(e: Event): EventTarget | null {
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0) return path[0] ?? e.target ?? null;
    } catch {
      // Fall through to e.target when composedPath throws on restricted/synthetic events.
    }
  }
  return e.target ?? null;
}
