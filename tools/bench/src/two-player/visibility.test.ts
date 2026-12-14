import { describe, expect, it, vi } from 'vitest';
import { inspectVisibility } from './run.ts';

describe('two-player visibility action (#6198)', () => {
  it.each([
    ['Hide me', false, 'public', false],
    ['Go Public', false, 'stealth', true],
    ['Go Public', true, 'stealth', false],
    ['Unknown', false, null, false],
    ['', false, null, false],
  ] as const)('%s (disabled: %s)', (textContent, disabled, state, clicked) => {
    const button = { textContent, disabled, click: vi.fn() };
    expect(inspectVisibility(button, true)).toEqual({ state, disabled, clicked });
    expect(button.click).toHaveBeenCalledTimes(clicked ? 1 : 0);
  });

  it('observes the action after a click without toggling again', () => {
    const button = {
      textContent: 'Go Public',
      disabled: false,
      click() {
        this.textContent = 'Hide me';
      },
    };
    expect(inspectVisibility(button, false).state).toBe('stealth');
    expect(inspectVisibility(button, true).state).toBe('stealth');
    expect(inspectVisibility(button, false).state).toBe('public');
  });
});
