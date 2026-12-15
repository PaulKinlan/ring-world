import { describe, expect, it } from 'vitest';
import { mountUi } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { fakeApi } from '../../testing.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('controls-hint', () => {
  it('walks through fresh-start hints one at a time and persists dismissal across reload', () => {
    const storage = memoryStorage();
    const { panel } = mountFake({ arrival: 'fresh', storage });
    const el = panel('controls-hint');
    expect(el.textContent).toContain('Look up');

    // Dismiss first hint -> advances to movement hint while preserving keyboard focus.
    const dismiss = el.querySelector<HTMLButtonElement>(
      'button[data-action="dismiss"]',
    ) as HTMLButtonElement;
    dismiss.focus();
    dismiss.click();
    expect(el.textContent).toContain('W A S D');
    expect(el.textContent).toContain('Shift sprints');
    expect(el.textContent).toContain('Scroll / [ ] speed · Shift 10x');
    expect(document.activeElement).toBe(dismiss);

    // Dismiss second hint -> advances to survey hint and drops Hide hints while keeping focus.
    dismiss.click();
    expect(el.textContent).toContain('survey');
    expect(el.querySelector('button[data-action="dismiss-all"]')).toBeNull();
    expect(document.activeElement).toBe(dismiss);

    // Dismiss final hint -> panel becomes empty and hidden via :empty CSS.
    dismiss.click();
    expect(el.childElementCount).toBe(0);
    expect(getComputedStyle(el).display).toBe('none');

    // Remounting with the same storage keeps all hints dismissed.
    const root2 = document.createElement('div');
    document.body.append(root2);
    const ui2 = mountUi(root2, fakeApi({ arrival: 'fresh', storage }));
    const el2 = root2.querySelector<HTMLElement>('[data-panel="controls-hint"]') as HTMLElement;
    expect(el2.childElementCount).toBe(0);
    ui2.destroy();
    root2.remove();
  });

  it('shows a single one-line controls hint on shared-link arrivals (no sequence)', () => {
    const storage = memoryStorage();
    const { panel } = mountFake({ arrival: 'shared', storage });
    const el = panel('controls-hint');
    expect(el.textContent).toContain('W A S D');
    expect(el.textContent).toContain('Shift sprints');
    expect(el.textContent).toContain('Scroll / [ ] speed · Shift 10x');
    expect(el.textContent).toContain('survey');
    expect(el.querySelector('button[data-action="dismiss-all"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('button[data-action="dismiss"]')?.click();
    expect(el.childElementCount).toBe(0);
  });

  it('lets players dismiss all remaining fresh-start hints at once', () => {
    const storage = memoryStorage();
    const { panel } = mountFake({ arrival: 'fresh', storage });
    const el = panel('controls-hint');
    el.querySelector<HTMLButtonElement>('button[data-action="dismiss-all"]')?.click();
    expect(el.childElementCount).toBe(0);
  });

  it('survives a throwing custom storage backend without crashing mount or dismissal', () => {
    const throwingStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    const { panel } = mountFake({ arrival: 'fresh', storage: throwingStorage });
    const el = panel('controls-hint');
    expect(el.textContent).toContain('Look up');
    el.querySelector<HTMLButtonElement>('button[data-action="dismiss"]')?.click();
    expect(el.textContent).toContain('W A S D');
  });

  it('suppresses competing look-up card while .aw-first-light is visible and skips look-up on dismissal (#6305)', () => {
    const firstLight = document.createElement('aside');
    firstLight.className = 'aw-first-light';
    firstLight.textContent = 'Look up at the arch';
    document.body.append(firstLight);

    try {
      const storage = memoryStorage();
      const { panel } = mountFake({ arrival: 'fresh', storage });
      const el = panel('controls-hint');
      expect(el.hidden).toBe(true);
      expect(el.childElementCount).toBe(0);

      firstLight.hidden = true;
      window.dispatchEvent(
        new CustomEvent('arcward:first-light', { detail: { step: 'complete', dismissed: true } }),
      );
      expect(el.hidden).toBe(false);
      expect(el.textContent).toContain('W A S D');
      expect(el.textContent).not.toContain('Look up');
    } finally {
      firstLight.remove();
    }
  });
});
