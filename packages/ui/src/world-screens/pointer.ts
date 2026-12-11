// Normalized quad (u, v) -> DOM hit-testing and synthetic pointer/focus forwarding (#4897).
// Maps 0..1 quad UVs cleanly onto `element`'s local box in both live canvas subtrees and plain
// panel fallbacks, resolving the deepest interactive child even when browser hit-testing is
// decoupled (mock Node DOM, offscreen layout, or worker-rendered canvases).
import type { WorldScreenPointerEventType, WorldScreenPointerOptions } from './types.ts';

const FOCUSABLE_SELECTOR =
  'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]';

interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function getBox(el: HTMLElement): RectBox | null {
  try {
    if (typeof el.getBoundingClientRect !== 'function') return null;
    const r = el.getBoundingClientRect();
    return {
      left: Number.isFinite(r.left) ? r.left : 0,
      top: Number.isFinite(r.top) ? r.top : 0,
      width: Number.isFinite(r.width) ? r.width : 0,
      height: Number.isFinite(r.height) ? r.height : 0,
    };
  } catch {
    return null;
  }
}

function isHiddenOrInert(el: HTMLElement): boolean {
  if (el.hidden) return true;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('inert')) return true;
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
  if (el.style?.pointerEvents === 'none') return true;
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const cs = view.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
        return true;
      }
    } catch {
      // Ignore foreign/detached nodes.
    }
  }
  return false;
}

function pointInBox(box: RectBox, x: number, y: number): boolean {
  return (
    box.width > 0 &&
    box.height > 0 &&
    x >= box.left &&
    x <= box.left + box.width &&
    y >= box.top &&
    y <= box.top + box.height
  );
}

/**
 * Walks `root`'s descendants in tree order to find the deepest visible child covering `(x, y)`.
 * Returns `root` when no child bounds match `(x, y)`.
 */
function findDeepestHitByBounds(root: HTMLElement, clientX: number, clientY: number): HTMLElement {
  let match: HTMLElement = root;
  const walk = (parent: HTMLElement): void => {
    const children = parent.children as unknown as Iterable<HTMLElement>;
    if (!children) return;
    for (const child of children) {
      if (!child || typeof child !== 'object' || isHiddenOrInert(child)) continue;
      const box = getBox(child);
      if (box && pointInBox(box, clientX, clientY)) {
        match = child;
        walk(child);
      } else if (!box || (box.width === 0 && box.height === 0)) {
        // Container with `display: contents` or un-sized wrapper can still enclose positioned kids.
        walk(child);
      }
    }
  };
  walk(root);
  return match;
}

export function isFocusableElement(el: HTMLElement): boolean {
  if (isHiddenOrInert(el)) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  const tag = el.tagName?.toUpperCase() ?? '';
  if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
  if (tag === 'A' && typeof el.hasAttribute === 'function' && el.hasAttribute('href')) return true;
  if (typeof el.tabIndex === 'number' && el.tabIndex >= 0) return true;
  return false;
}

export function findFirstFocusable(root: HTMLElement): HTMLElement {
  if (typeof root.querySelectorAll === 'function') {
    const candidates = root.querySelectorAll(FOCUSABLE_SELECTOR);
    for (let i = 0; i < candidates.length; i++) {
      const node = candidates[i] as HTMLElement | undefined;
      if (node && isFocusableElement(node)) return node;
    }
  }
  return root;
}

function makePointerOrMouseEvent(
  doc: Document,
  eventName: string,
  clientX: number,
  clientY: number,
  opts: WorldScreenPointerOptions | undefined,
): Event {
  const init: PointerEventInit = {
    bubbles: eventName !== 'pointerenter' && eventName !== 'pointerleave',
    cancelable: true,
    clientX,
    clientY,
    button: opts?.button ?? 0,
    buttons: opts?.buttons ?? (eventName === 'pointerdown' || eventName === 'mousedown' ? 1 : 0),
    pointerId: opts?.pointerId ?? 1,
    pointerType: opts?.pointerType ?? 'mouse',
    shiftKey: Boolean(opts?.shiftKey),
    ctrlKey: Boolean(opts?.ctrlKey),
    altKey: Boolean(opts?.altKey),
    metaKey: Boolean(opts?.metaKey),
  };
  const win = doc.defaultView;
  if (eventName.startsWith('pointer') && win && typeof win.PointerEvent === 'function') {
    return new win.PointerEvent(eventName, init);
  }
  if (win && typeof win.MouseEvent === 'function') {
    return new win.MouseEvent(eventName, init);
  }
  if (typeof Event === 'function') {
    const ev = new Event(eventName, { bubbles: init.bubbles, cancelable: true }) as Event & {
      clientX?: number;
      clientY?: number;
      button?: number;
      pointerId?: number;
      pointerType?: string;
    };
    ev.clientX = clientX;
    ev.clientY = clientY;
    ev.button = init.button;
    ev.pointerId = init.pointerId;
    ev.pointerType = init.pointerType;
    return ev;
  }
  return {
    type: eventName,
    bubbles: Boolean(init.bubbles),
    cancelable: true,
    clientX,
    clientY,
  } as unknown as Event;
}

/**
 * Resolves normalized texture coordinates `(u, v)` (`0..1` top-left origin) to `(clientX, clientY)`
 * and dispatches the appropriate DOM pointer/mouse/click + focus events onto the deepest hit
 * element inside `root`. Returns `null` when `(u, v)` is out of bounds or invalid.
 */
export function dispatchWorldScreenPointer(params: {
  root: HTMLElement;
  u: number;
  v: number;
  widthPx: number;
  heightPx: number;
  type: WorldScreenPointerEventType;
  options?: WorldScreenPointerOptions;
  onFocusActivated?: () => void;
}): HTMLElement | null {
  const { root, u, v, widthPx, heightPx, type, options, onFocusActivated } = params;
  if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u > 1 || v < 0 || v > 1) {
    return null;
  }
  if (isHiddenOrInert(root)) return null;

  const doc = root.ownerDocument;
  const rootBox = getBox(root);
  const w = rootBox && rootBox.width > 0 ? rootBox.width : widthPx;
  const h = rootBox && rootBox.height > 0 ? rootBox.height : heightPx;
  const originX = rootBox?.left ?? 0;
  const originY = rootBox?.top ?? 0;
  const clientX = originX + u * w;
  const clientY = originY + v * h;

  let target: HTMLElement | null = null;
  if (doc && typeof doc.elementFromPoint === 'function') {
    try {
      const probed = doc.elementFromPoint(clientX, clientY) as HTMLElement | null;
      if (probed && (probed === root || root.contains(probed)) && !isHiddenOrInert(probed)) {
        target = probed;
      }
    } catch {
      // Ignore offscreen/unattached document errors.
    }
  }
  if (!target) {
    target = findDeepestHitByBounds(root, clientX, clientY);
  }

  const dispatch = (name: string): void => {
    target?.dispatchEvent(makePointerOrMouseEvent(doc, name, clientX, clientY, options));
  };

  if (type === 'move') {
    dispatch('pointermove');
    dispatch('mousemove');
  } else if (type === 'down') {
    dispatch('pointerdown');
    dispatch('mousedown');
    if (isFocusableElement(target) && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      onFocusActivated?.();
    }
  } else if (type === 'up') {
    dispatch('pointerup');
    dispatch('mouseup');
  } else if (type === 'click') {
    dispatch('pointerdown');
    dispatch('mousedown');
    dispatch('pointerup');
    dispatch('mouseup');
    if (isFocusableElement(target) && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      onFocusActivated?.();
    }
    dispatch('click');
  } else if (type === 'enter') {
    dispatch('pointerenter');
    dispatch('mouseover');
  } else if (type === 'leave') {
    dispatch('pointerleave');
    dispatch('mouseout');
  }

  return target;
}
