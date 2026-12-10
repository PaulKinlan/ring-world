// Lifecycle, clean-view focus restoration, perf-hud, and time slider edge-case regressions (#580).
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_TOAST_TEXT_LEN, mountUi } from './mount.ts';
import perfHudPanel from './panels/perf-hud/panel.ts';
import timePanel from './panels/time/panel.ts';
import { fakeApi } from './testing.ts';
import type { Panel, UiHandle } from './types.ts';

const live: { ui: UiHandle; root: HTMLElement }[] = [];

function mountHost(api = fakeApi(), panels?: Panel[]) {
  const root = document.createElement('div');
  document.body.append(root);
  const ui = mountUi(root, api, panels ? { panels } : {});
  live.push({ ui, root });
  return { ui, root, api };
}

afterEach(() => {
  for (const { ui, root } of live.splice(0)) {
    ui.destroy();
    root.remove();
  }
});

describe('mountUi lifecycle & clean-view focus (#580)', () => {
  it('ignores update, flush, toggleHud, toggleCleanView, and sink.write after destroy()', async () => {
    let renders = 0;
    let visibleCalls = 0;
    let recordsCalls = 0;
    let savedInvalidate: (() => void) | undefined;
    let savedToast: ((t: string) => void) | undefined;

    const spyPanel: Panel = {
      id: 'spy',
      area: 'top-left',
      order: 0,
      toggled: true,
      mount({ invalidate, toast }) {
        savedInvalidate = invalidate;
        savedToast = toast;
        return {
          render() {
            renders++;
          },
          setVisible() {
            visibleCalls++;
          },
          records() {
            recordsCalls++;
          },
        };
      },
    };

    const { ui } = mountHost(fakeApi({ dev: true }), [spyPanel]);
    const baseRenders = renders;
    const baseVisible = visibleCalls;
    ui.destroy();
    // Double destroy is a clean no-op.
    ui.destroy();

    ui.update({ mode: 'fly', dayFraction: 0.9 });
    ui.flush();
    ui.toggleHud(true);
    ui.toggleCleanView?.(true);
    ui.sink.write([{ k: 'error', th: 'main', t: Date.now(), msg: 'late' }]);
    savedInvalidate?.();
    savedToast?.('should not schedule');

    await new Promise((r) => setTimeout(r, 300));
    expect(renders).toBe(baseRenders);
    expect(visibleCalls).toBe(baseVisible);
    expect(recordsCalls).toBe(0);
  });

  it('restoring from clean view skips controls inside hidden panels/collapsed bodies', () => {
    const hiddenPanel: Panel = {
      id: 'hidden-first',
      area: 'top-left',
      order: 0,
      mount({ el }) {
        el.hidden = true;
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'Hidden';
        el.append(b);
        return {};
      },
    };
    const visiblePanel: Panel = {
      id: 'visible-second',
      area: 'top-left',
      order: 1,
      mount({ el }) {
        const hiddenWrap = document.createElement('div');
        hiddenWrap.hidden = true;
        const inner = document.createElement('button');
        inner.type = 'button';
        inner.textContent = 'Collapsed';
        hiddenWrap.append(inner);
        const target = document.createElement('button');
        target.type = 'button';
        target.className = 'expected-focus';
        target.textContent = 'Visible';
        el.append(hiddenWrap, target);
        return {};
      },
    };

    const { ui, root } = mountHost(fakeApi(), [hiddenPanel, visiblePanel]);
    ui.toggleCleanView?.(true);
    const restore = root.querySelector<HTMLButtonElement>('.aw-restore') as HTMLButtonElement;
    restore.focus();
    expect(document.activeElement).toBe(restore);
    restore.click();
    const expected = root.querySelector<HTMLButtonElement>('.expected-focus');
    expect(document.activeElement).toBe(expected);
  });

  it('does not leak perf-hud copyResetTimer or mutate DOM when clipboard resolves after destroy()', async () => {
    let resolveCopy!: () => void;
    const api = fakeApi({
      dev: true,
      copyText: () =>
        new Promise<void>((res) => {
          resolveCopy = res;
        }),
    });
    const { ui, root } = mountHost(api, [perfHudPanel]);
    const btn = root.querySelector<HTMLButtonElement>('.aw-hud-copy') as HTMLButtonElement;
    btn.click();
    ui.destroy();
    resolveCopy();
    await new Promise((r) => setTimeout(r, 20));
    expect(btn.textContent).toBe('Copy JSON');
  });

  it('wraps out-of-range dayFraction, guards NaN timeScale, and cleanly switches slider drag', () => {
    const { ui, root } = mountHost(fakeApi(), [timePanel]);
    const sliders = root.querySelectorAll<HTMLInputElement>('input[type="range"]');
    const speed = sliders[0] as HTMLInputElement;
    const day = sliders[1] as HTMLInputElement;
    const outputs = root.querySelectorAll<HTMLOutputElement>('output');
    const speedOut = outputs[0] as HTMLOutputElement;
    const dayOut = outputs[1] as HTMLOutputElement;

    ui.update({ dayFraction: 1.25, timeScale: Number.NaN });
    ui.flush();
    expect(Number(day.value)).toBeCloseTo(0.25, 3);
    expect(dayOut.textContent).toBe('06:00');
    expect(speedOut.textContent).not.toContain('NaN');
    expect(Number.isFinite(Number(speed.value))).toBe(true);

    ui.update({ dayFraction: -0.25, timeScale: 10 });
    ui.flush();
    expect(Number(day.value)).toBeCloseTo(0.75, 3);
    expect(dayOut.textContent).toBe('18:00');

    // Starting a drag on `day` while `speed` was held cleanly ends `speed` drag so updates resume.
    speed.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true }));
    day.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, bubbles: true }));
    ui.update({ timeScale: 100 });
    ui.flush();
    expect(Number(speed.value)).toBeCloseTo(2, 2);
    day.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, bubbles: true }));
  });

  it('ignores Shift+Backquote, Shift+H, defaultPrevented events, and Backquote inside open dialogs (#927)', () => {
    const { ui, root } = mountHost(fakeApi({ dev: true }), [perfHudPanel]);
    const hudSection = root.querySelector<HTMLElement>('[data-panel="perf-hud"]');
    expect(hudSection?.hidden).toBe(false);

    // Shift+Backquote (~) and Shift+H must not toggle Perf HUD or clean view.
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Backquote', shiftKey: true, bubbles: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyH', shiftKey: true, bubbles: true }),
    );
    expect(hudSection?.hidden).toBe(false);
    expect(root.querySelector('.aw-ui.aw-clean')).toBeNull();

    // defaultPrevented Backquote/KeyH must be ignored.
    const prevented = new KeyboardEvent('keydown', {
      code: 'Backquote',
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    document.dispatchEvent(prevented);
    expect(hudSection?.hidden).toBe(false);

    // Backquote while an open <dialog open> modal is active must not toggle Perf HUD.
    const dialog = document.createElement('dialog');
    root.append(dialog);
    dialog.showModal();
    try {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote', bubbles: true }));
      expect(hudSection?.hidden).toBe(false);
    } finally {
      dialog.close();
      dialog.remove();
    }

    // Plain un-prevented Backquote still toggles Perf HUD cleanly.
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote', bubbles: true }));
    expect(hudSection?.hidden).toBe(true);

    ui.destroy();
  });

  it('isolates panel mount/render/setVisible/records/destroy throws and guards nullish update/options', () => {
    let healthyRenders = 0;
    let healthyVisible: boolean[] = [];
    let healthyRecords = 0;
    let healthyDestroyed = 0;

    const brokenMountPanel: Panel = {
      id: 'broken-mount',
      area: 'top-left',
      order: 0,
      mount() {
        throw new Error('mount boom');
      },
    };
    const throwingPanel: Panel = {
      id: 'throwing-panel',
      area: 'top-left',
      order: 1,
      toggled: true,
      mount() {
        return {
          render() {
            throw new Error('render boom');
          },
          setVisible() {
            throw new Error('visible boom');
          },
          records() {
            throw new Error('records boom');
          },
          destroy() {
            throw new Error('destroy boom');
          },
        };
      },
    };
    const healthyPanel: Panel = {
      id: 'healthy-panel',
      area: 'top-left',
      order: 2,
      toggled: true,
      mount({ el }) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Focus me';
        el.append(btn);
        return {
          render() {
            healthyRenders++;
          },
          setVisible(v) {
            healthyVisible.push(v);
          },
          records() {
            healthyRecords++;
          },
          destroy() {
            healthyDestroyed++;
          },
        };
      },
    };

    const api = fakeApi({
      dev: true,
      isPointerLocked: () => {
        throw new Error('lock probe boom');
      },
      exitPointerLock: () => {
        throw new Error('exit lock boom');
      },
    });
    const { ui, root } = mountHost(api, [brokenMountPanel, throwingPanel, healthyPanel]);
    // Broken mount panel was detached cleanly while healthy sibling mounted and rendered.
    expect(root.querySelector('[data-panel="broken-mount"]')).toBeNull();
    expect(healthyRenders).toBeGreaterThanOrEqual(1);
    expect(healthyVisible).toContain(true);

    // Nullish update is a clean no-op; valid update still renders healthy sibling despite throwing panel.
    expect(() => ui.update(null as unknown as Partial<typeof api.initial>)).not.toThrow();
    const beforeRenders = healthyRenders;
    ui.update({ mode: 'fly' });
    expect(() => ui.flush()).not.toThrow();
    expect(healthyRenders).toBe(beforeRenders + 1);

    expect(() =>
      ui.sink.write([{ k: 'error', th: 'main', t: Date.now(), msg: 'probe' }]),
    ).not.toThrow();
    expect(healthyRecords).toBe(1);

    healthyVisible = [];
    expect(() => ui.toggleHud(false)).not.toThrow();
    expect(healthyVisible).toEqual([false]);

    // destroy() must still invoke healthy sibling destroy() and detach host from root.
    expect(() => ui.destroy()).not.toThrow();
    expect(healthyDestroyed).toBe(1);
    expect(root.querySelector('.aw-ui')).toBeNull();

    // Null options object falls back cleanly.
    const root2 = document.createElement('div');
    document.body.append(root2);
    const ui2 = mountUi(root2, fakeApi(), null);
    live.push({ ui: ui2, root: root2 });
    expect(root2.querySelector('.aw-ui')).not.toBeNull();
    ui2.destroy();
  });

  it('guards IME composition, prototype hotkey codes, ARIA editables/modals, external clean view, sanitized toast, and throwing craft/preset callbacks', () => {
    let craftCalls = 0;
    let presetCalls = 0;
    let savedToast: ((t: string) => void) | undefined;
    const probePanel: Panel = {
      id: 'probe',
      area: 'top-left',
      order: 0,
      mount({ toast, el }) {
        savedToast = toast;
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'Focusable';
        el.append(b);
        return {};
      },
    };
    const api = fakeApi({
      dev: true,
      presets: [{ id: 'great', name: 'Great Ring' }],
      setCraftTier() {
        craftCalls++;
        throw new Error('craft boom');
      },
      switchPreset() {
        presetCalls++;
        throw new Error('preset boom');
      },
    });
    const { ui, root } = mountHost(api, [perfHudPanel, probePanel]);
    const hudSection = root.querySelector<HTMLElement>('[data-panel="perf-hud"]');
    expect(hudSection?.hidden).toBe(false);

    // IME composition (isComposing or keyCode 229) must not trigger hotkeys or blur focus.
    const imeKey = new KeyboardEvent('keydown', {
      code: 'KeyH',
      isComposing: true,
      bubbles: true,
    });
    document.dispatchEvent(imeKey);
    expect(root.querySelector('.aw-ui.aw-clean')).toBeNull();

    const ime229 = new KeyboardEvent('keydown', { code: 'Backquote', bubbles: true });
    Object.defineProperty(ime229, 'keyCode', { value: 229 });
    document.dispatchEvent(ime229);
    expect(hudSection?.hidden).toBe(false);

    // Prototype keys on PANEL_HOTKEYS never crash or treat inherited keys as panels.
    expect(() =>
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'toString', bubbles: true })),
    ).not.toThrow();

    // ARIA combobox/textbox ignores overlay hotkeys.
    const combo = document.createElement('div');
    combo.setAttribute('role', 'combobox');
    combo.tabIndex = 0;
    root.append(combo);
    combo.focus();
    combo.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH', bubbles: true }));
    expect(root.querySelector('.aw-ui.aw-clean')).toBeNull();
    combo.remove();

    // ARIA modal dialog blocks hotkeys.
    const ariaModal = document.createElement('div');
    ariaModal.setAttribute('role', 'dialog');
    ariaModal.setAttribute('aria-modal', 'true');
    root.append(ariaModal);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote', bubbles: true }));
    expect(hudSection?.hidden).toBe(false);
    ariaModal.remove();

    // External body.aw-clean blocks KeyG & Digit1.
    document.body.classList.add('aw-clean');
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', bubbles: true }));
      expect(craftCalls).toBe(0);
      expect(presetCalls).toBe(0);
    } finally {
      document.body.classList.remove('aw-clean');
    }

    // Throwing setCraftTier / switchPreset are isolated without emitting false toast.
    const toastEl = root.querySelector<HTMLElement>('.aw-toast');
    expect(() =>
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true })),
    ).not.toThrow();
    expect(craftCalls).toBe(1);
    expect(toastEl?.textContent).toBe('');
    expect(() =>
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', bubbles: true })),
    ).not.toThrow();
    expect(presetCalls).toBe(1);

    // Toast strips C0/C1/DEL control chars and caps length; array/proto update() payloads are ignored.
    savedToast?.(`  Hello\u0000\n\u007f${'z'.repeat(400)}  `);
    expect((toastEl?.textContent ?? '').length).toBeLessThanOrEqual(MAX_TOAST_TEXT_LEN);
    expect(toastEl?.textContent?.startsWith('Hello ')).toBe(true);
    expect(() => ui.update([] as unknown as Partial<typeof api.initial>)).not.toThrow();
    expect(() =>
      ui.update(JSON.parse('{"__proto__":{"polluted":true}}') as Partial<typeof api.initial>),
    ).not.toThrow();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    ui.destroy();
  });
});
