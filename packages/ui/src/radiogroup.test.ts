import { describe, expect, it, vi } from 'vitest';
import { wireRadioGroup } from './radiogroup.ts';

interface FakeDoc {
  activeElement: FakeEl | null;
}

class FakeEl {
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  readonly ownerDocument: FakeDoc;
  disabled = false;
  hidden = false;
  tabIndex = 0;
  textContent: string;

  constructor(doc: FakeDoc, label = '') {
    this.ownerDocument = doc;
    this.textContent = label;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  contains(node: unknown): boolean {
    return node === this;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  click(): void {
    for (const fn of [...(this.listeners.get('click') ?? [])]) {
      fn({ detail: 0, target: this });
    }
  }
  dispatchKey(key: string, target: FakeEl, extra: Record<string, unknown> = {}): boolean {
    let prevented = false;
    const ev = {
      key,
      target,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 0,
      defaultPrevented: false,
      preventDefault() {
        prevented = true;
      },
      ...extra,
    };
    for (const fn of [...(this.listeners.get('keydown') ?? [])]) fn(ev);
    return prevented;
  }
}

function makeRadioRow(labels: readonly string[]): {
  doc: FakeDoc;
  row: FakeEl;
  buttons: FakeEl[];
} {
  const doc: FakeDoc = { activeElement: null };
  const row = new FakeEl(doc);
  const buttons = labels.map((label) => {
    const b = new FakeEl(doc, label);
    b.setAttribute('aria-pressed', 'false');
    return b;
  });
  return { doc, row, buttons };
}

describe('wireRadioGroup (#4843)', () => {
  it('assigns radiogroup/radio roles, drops aria-pressed, and tracks roving tabindex', () => {
    const { row, buttons } = makeRadioRow(['Low', 'Medium', 'High']);
    const rg = wireRadioGroup(row as unknown as HTMLElement, {
      buttons: buttons as unknown as HTMLButtonElement[],
      label: 'Quality',
    });
    expect(row.getAttribute('role')).toBe('radiogroup');
    expect(row.getAttribute('aria-label')).toBe('Quality');
    for (const b of buttons) {
      expect(b.getAttribute('role')).toBe('radio');
      expect(b.hasAttribute('aria-pressed')).toBe(false);
      expect(b.getAttribute('aria-checked')).toBe('false');
    }
    // When nothing is checked yet, the first enabled button receives tabindex=0.
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1]);

    rg.sync((buttons[1] ?? null) as unknown as HTMLButtonElement | null);
    expect(buttons.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(buttons.map((b) => b.tabIndex)).toEqual([-1, 0, -1]);

    rg.destroy();
  });

  it('moves selection with Arrow/Home/End keys, skips disabled radios, and preserves focus', () => {
    const { doc, row, buttons } = makeRadioRow(['Suit', 'Flycycle', 'Ship']);
    let currentIdx = 0;
    const clicks: number[] = [];
    for (let i = 0; i < buttons.length; i += 1) {
      const b = buttons[i];
      b?.addEventListener('click', () => {
        b.blur(); // Simulate #327 blur-on-click; keyboard handler must restore focus on radio.
        currentIdx = i;
        clicks.push(i);
        rg.sync((buttons[currentIdx] ?? null) as unknown as HTMLButtonElement | null);
      });
    }
    const disabledBtn = buttons[1];
    if (disabledBtn) disabledBtn.disabled = true;

    const rg = wireRadioGroup(row as unknown as HTMLElement, {
      buttons: buttons as unknown as HTMLButtonElement[],
      label: 'Craft tier',
    });
    rg.sync((buttons[0] ?? null) as unknown as HTMLButtonElement | null);

    const b0 = buttons[0];
    const b2 = buttons[2];
    expect(b0 && b2).toBeTruthy();
    if (!b0 || !b2) return;

    b0.focus();
    expect(row.dispatchKey('ArrowRight', b0)).toBe(true);
    expect(clicks).toEqual([2]); // Skipped disabled index 1.
    expect(doc.activeElement).toBe(b2);
    expect(buttons.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);

    expect(row.dispatchKey('ArrowDown', b2)).toBe(true);
    expect(clicks).toEqual([2, 0]); // Wraps cleanly.
    expect(doc.activeElement).toBe(b0);

    expect(row.dispatchKey('ArrowLeft', b0)).toBe(true);
    expect(clicks).toEqual([2, 0, 2]);
    expect(doc.activeElement).toBe(b2);

    expect(row.dispatchKey('Home', b2)).toBe(true);
    expect(clicks).toEqual([2, 0, 2, 0]);
    expect(doc.activeElement).toBe(b0);

    expect(row.dispatchKey('End', b0)).toBe(true);
    expect(clicks).toEqual([2, 0, 2, 0, 2]);
    expect(doc.activeElement).toBe(b2);

    // Modifier combinations are ignored.
    const spy = vi.fn();
    b0.addEventListener('click', spy);
    expect(row.dispatchKey('ArrowLeft', b2, { ctrlKey: true })).toBe(false);
    expect(spy).not.toHaveBeenCalled();

    // destroy() removes keydown listener.
    rg.destroy();
    expect(row.dispatchKey('ArrowLeft', b2)).toBe(false);
    expect(clicks).toEqual([2, 0, 2, 0, 2]);
  });
});
