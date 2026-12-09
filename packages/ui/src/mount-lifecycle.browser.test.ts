// Lifecycle, clean-view focus restoration, perf-hud, and time slider edge-case regressions (#580).
import { afterEach, describe, expect, it } from 'vitest';
import { mountUi } from './mount.ts';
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
});
