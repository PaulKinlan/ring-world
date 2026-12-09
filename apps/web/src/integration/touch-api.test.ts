import type { InputHandle } from '@arcward/input';
import { describe, expect, it } from 'vitest';
import { TOUCH_FLAG, touchUiApi } from './touch-api.ts';

function fakeInput(): InputHandle & { sent: unknown[]; looking: boolean; fire(): void } {
  let listener: ((v: boolean) => void) | undefined;
  const h = {
    sent: [] as unknown[],
    looking: false,
    fire() {
      listener?.(h.looking);
    },
    setVirtualAction(a: string, d: boolean) {
      h.sent.push([a, d]);
    },
    isLooking: () => h.looking,
    onLookingChange(fn: (v: boolean) => void) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
    onTouchStick: () => () => {},
  };
  return h as unknown as InputHandle & { sent: unknown[]; looking: boolean; fire(): void };
}

const doc = { pointerLockElement: null } as unknown as Document;

describe('touchUiApi', () => {
  it('gives nothing without the flag, so the touch panel stays hidden', () => {
    expect(touchUiApi({ flags: [], input: fakeInput() }, doc)).toEqual({});
  });

  it('wires buttons and aiming to the input when the flag is on', () => {
    const input = fakeInput();
    const api = touchUiApi({ flags: [TOUCH_FLAG], input }, doc);
    api.setVirtualAction?.('survey', true);
    expect(input.sent).toEqual([['survey', true]]);
    expect(api.isAiming?.()).toBe(false);
    const seen: boolean[] = [];
    const off = api.subscribeAiming?.((v) => seen.push(v));
    input.looking = true;
    input.fire();
    expect(seen).toEqual([true]);
    expect(api.isAiming?.()).toBe(true);
    off?.();
  });

  it('is safe before input has started and when pointerLockElement is undefined', () => {
    const api = touchUiApi({ flags: [TOUCH_FLAG], input: undefined }, {} as unknown as Document);
    expect(api.isAiming?.()).toBe(false);
    expect(() => api.setVirtualAction?.('jump', true)).not.toThrow();
    expect(() =>
      api.setVirtualAction?.(123 as unknown as 'jump', 'yes' as unknown as boolean),
    ).not.toThrow();
    expect(api.subscribeAiming?.(() => {})).toBeTypeOf('function');
    expect(api.subscribeTouchStick?.(() => {})).toBeTypeOf('function');
  });
});
