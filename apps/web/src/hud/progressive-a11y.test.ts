import { describe, expect, it } from 'vitest';
import {
  applyFocusgroup,
  applyFocusgroupNone,
  applyInterestFor,
  buildFocusgroupValue,
  createProgressiveA11yScope,
  supportsFocusgroup,
  supportsInterestFor,
} from './progressive-a11y.ts';

interface MockEl {
  attrs: Map<string, string>;
  listeners: Map<string, Set<EventListener>>;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  hasAttribute: (k: string) => boolean;
  removeAttribute: (k: string) => void;
  addEventListener: (type: string, fn: EventListener) => void;
  removeEventListener: (type: string, fn: EventListener) => void;
  dispatch: (type: string) => void;
}

function makeMockEl(extraProps?: Record<string, unknown>): MockEl {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();
  const el: MockEl = {
    attrs,
    listeners,
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) {
        fn({ type } as unknown as Event);
      }
    },
    ...(extraProps ?? {}),
  };
  return el;
}

describe('hud/progressive-a11y (#4799 Slice 2)', () => {
  it('formats normalized focusgroup attribute tokens and feature-detects safely', () => {
    expect(buildFocusgroupValue({ behavior: 'toolbar' })).toBe('toolbar');
    expect(
      buildFocusgroupValue({
        behavior: 'tablist',
        axis: 'inline',
        wrap: true,
        noMemory: true,
      }),
    ).toBe('tablist inline wrap nomemory');
    expect(
      buildFocusgroupValue({
        behavior: 'grid',
        axis: 'both',
        wrap: false,
      }),
    ).toBe('grid');

    expect(supportsFocusgroup(null, null)).toBe(false);
    expect(supportsFocusgroup(makeMockEl({ focusgroup: '' }) as unknown as Element)).toBe(true);
    expect(supportsInterestFor(null, null)).toBe(false);
    expect(
      supportsInterestFor(makeMockEl({ interestForElement: null }) as unknown as Element),
    ).toBe(true);
  });

  it('keeps DOM completely untouched when unsupported, and restores prior attributes cleanly on cleanup', () => {
    const unsupportedHost = makeMockEl();
    unsupportedHost.setAttribute('focusgroup', 'menu');
    const noopCleanup = applyFocusgroup(unsupportedHost as unknown as Element, {
      behavior: 'toolbar',
      supported: false,
    });
    expect(unsupportedHost.getAttribute('focusgroup')).toBe('menu');
    noopCleanup();
    expect(unsupportedHost.getAttribute('focusgroup')).toBe('menu');

    const supportedHost = makeMockEl({ focusgroup: '' });
    supportedHost.setAttribute('focusgroup', 'menubar');
    const undoGroup = applyFocusgroup(supportedHost as unknown as Element, {
      behavior: 'toolbar',
      axis: 'inline',
      wrap: true,
    });
    expect(supportedHost.getAttribute('focusgroup')).toBe('toolbar inline wrap');
    undoGroup();
    undoGroup(); // idempotent
    expect(supportedHost.getAttribute('focusgroup')).toBe('menubar');

    const sub = makeMockEl();
    const undoNone = applyFocusgroupNone(sub as unknown as Element, { force: true });
    expect(sub.getAttribute('focusgroup')).toBe('none');
    undoNone();
    expect(sub.hasAttribute('focusgroup')).toBe(false);
  });

  it('wires progressive interestfor + popover=hint + listeners cleanly and tears down via scope', () => {
    const scope = createProgressiveA11yScope();
    const btnUnsupported = makeMockEl();
    scope.interestFor(btnUnsupported as unknown as Element, 'tip-1', { supported: false });
    expect(btnUnsupported.hasAttribute('interestfor')).toBe(false);

    const btn = makeMockEl({ interestForElement: null });
    const tooltip = makeMockEl({ popover: null });
    const events: string[] = [];

    scope.interestFor(btn as unknown as Element, tooltip as unknown as Element, {
      popoverHint: true,
      onInterest: () => events.push('interest'),
      onLoseInterest: () => events.push('loseinterest'),
    });

    const assignedId = tooltip.getAttribute('id');
    expect(assignedId).toMatch(/^aw-interest-target-\d+$/);
    expect(btn.getAttribute('interestfor')).toBe(assignedId);
    expect(tooltip.getAttribute('popover')).toBe('hint');

    btn.dispatch('interest');
    btn.dispatch('loseinterest');
    expect(events).toEqual(['interest', 'loseinterest']);

    scope.dispose();
    scope.dispose(); // idempotent
    expect(btn.hasAttribute('interestfor')).toBe(false);
    expect(tooltip.hasAttribute('id')).toBe(false);
    expect(tooltip.hasAttribute('popover')).toBe(false);
    expect(btn.listeners.get('interest')?.size ?? 0).toBe(0);
    expect(btn.listeners.get('loseinterest')?.size ?? 0).toBe(0);

    // Direct applyInterestFor with string id and empty-id guard:
    const emptyGuard = applyInterestFor(btn as unknown as Element, '   ', { force: true });
    expect(btn.hasAttribute('interestfor')).toBe(false);
    emptyGuard();

    const undoDirect = applyInterestFor(btn as unknown as Element, 'hud-tip-2', { force: true });
    expect(btn.getAttribute('interestfor')).toBe('hud-tip-2');
    undoDirect();
    expect(btn.hasAttribute('interestfor')).toBe(false);
  });
});
