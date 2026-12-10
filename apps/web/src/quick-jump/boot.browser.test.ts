import type { MainToSim, RingPos } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachQuickJump, QUICK_JUMP_STYLE_ID } from './boot.ts';
import type { QuickJumpLanding, QuickJumpTarget } from './target.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

type ViewListener = (msg: { pos: RingPos; look: [number, number] }) => void;

function mockApp(withLiveView = true): {
  app: App;
  sent: MainToSim[];
  exitPointerLock: ReturnType<typeof vi.fn>;
  emitView: ViewListener;
  unsubCount: () => number;
} {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const sent: MainToSim[] = [];
  const listeners = new Set<ViewListener>();
  let unsubs = 0;
  const exitPointerLock = vi.fn();
  const app = {
    spec,
    started: Promise.resolve(true),
    sim: {
      send(msg: MainToSim) {
        sent.push(msg);
      },
      on(type: string, fn: ViewListener) {
        if (type === 'view') listeners.add(fn);
        return () => {
          listeners.delete(fn);
          unsubs++;
        };
      },
    },
    readLiveView() {
      if (!withLiveView) return null;
      return {
        tick: 1,
        pos: { ts0: 10, s: 0, u: 0, h: 100 },
        look: [0.25, 0.1] as const,
      };
    },
    exitPointerLock,
  } as unknown as App;
  return {
    app,
    sent,
    exitPointerLock,
    emitView: (msg) => {
      for (const fn of listeners) fn(msg);
    },
    unsubCount: () => unsubs,
  };
}

describe('quick-jump interactive overlay (#169)', () => {
  it('toggles via T or button, ignores T inside text inputs, cancels on Escape/right-click, and teleports on click', async () => {
    const { app, sent, exitPointerLock } = mockApp();
    let nextTarget: QuickJumpTarget = {
      kind: 'arch',
      distanceM: 465_000_000,
      pos: { ts0: 500, s: 12, u: 0, h: 20 },
      sector: 'kora-vane',
      materialId: 2,
    };
    const landingPos: RingPos = { ts0: 500, s: 12, u: 0, h: 100 };
    const landing: QuickJumpLanding = {
      pos: landingPos,
      look: [0.25, -0.18],
      mode: 'fly',
      exact: true,
    };

    const detach = attachQuickJump(app, {
      hoverThrottleMs: 0,
      fadeMs: 0,
      resolveTarget: () => nextTarget,
      planLanding: () => landing,
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="quick-jump"]');
    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    const badge = overlay?.querySelector<HTMLDivElement>('[data-role="quick-jump-badge"]');
    expect(btn).not.toBeNull();
    expect(overlay?.hidden).toBe(true);

    // Pressing T inside an editable text input must NOT open targeting mode.
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true }));
    expect(overlay?.hidden).toBe(true);
    input.remove();

    // Pressing T on window toggles targeting ON, releases pointer lock, and shows arch badge.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }),
    );
    expect(overlay?.hidden).toBe(false);
    expect(btn?.getAttribute('aria-pressed')).toBe('true');
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(badge?.textContent).toBe('Jump across arch · kora-vane · Grass · 465,000 km');

    // Escape cancels cleanly without teleporting.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(overlay?.hidden).toBe(true);
    expect(sent).toHaveLength(0);

    // Clicking button activates targeting; hovering open sky and clicking does NOT teleport.
    btn?.click();
    expect(overlay?.hidden).toBe(false);
    nextTarget = { kind: 'sky' };
    overlay?.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 200, clientY: 150, bubbles: true }),
    );
    expect(badge?.textContent).toContain('Open sky');
    overlay?.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 150, bubbles: true }),
    );
    expect(sent).toHaveLength(0);
    expect(overlay?.hidden).toBe(false);

    // Right-click cancels cleanly.
    overlay?.dispatchEvent(
      new PointerEvent('pointerdown', { button: 2, clientX: 200, clientY: 150, bubbles: true }),
    );
    expect(overlay?.hidden).toBe(true);

    // Left-clicking a resolved arch hit sends setMode('fly') + teleport and exits targeting.
    nextTarget = {
      kind: 'arch',
      distanceM: 465_000_000,
      pos: { ts0: 500, s: 12, u: 0, h: 20 },
      sector: 'kora-vane',
      materialId: 2,
    };
    btn?.click();
    overlay?.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, clientX: 640, clientY: 360, bubbles: true }),
    );
    expect(overlay?.hidden).toBe(true);
    expect(sent).toEqual([
      { v: 1, type: 'setMode', mode: 'fly' },
      { v: 1, type: 'teleport', pos: landingPos, look: [0.25, -0.18] },
    ]);

    // Detaching cleans up all injected DOM nodes.
    detach();
    expect(document.querySelector('button[data-flag="quick-jump"]')).toBeNull();
    expect(document.querySelector('div[data-flag="quick-jump-overlay"]')).toBeNull();
  });

  it('falls back to sim view messages when readLiveView returns null (copy-fallback mode)', async () => {
    const { app, sent, emitView, unsubCount } = mockApp(false);
    const landingPos: RingPos = { ts0: 12, s: 4, u: 0, h: 20 };
    const detach = attachQuickJump(app, {
      hoverThrottleMs: 0,
      fadeMs: 0,
      resolveTarget: () => ({
        kind: 'ground',
        distanceM: 180,
        pos: landingPos,
        sector: 'tavu-mirel',
        materialId: 3,
      }),
      planLanding: () => ({
        pos: landingPos,
        look: [0.5, -0.08],
        mode: 'walk',
        exact: true,
      }),
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    emitView({ pos: { ts0: 10, s: 0, u: 0, h: 10 }, look: [0.5, -0.1] });
    document.querySelector<HTMLButtonElement>('button[data-flag="quick-jump"]')?.click();
    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    expect(overlay?.querySelector('[data-role="quick-jump-badge"]')?.textContent).toBe(
      'Jump to tavu-mirel · Rock · 180 m',
    );
    overlay?.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, clientX: 640, clientY: 360, bubbles: true }),
    );
    expect(sent).toEqual([
      { v: 1, type: 'setMode', mode: 'walk' },
      { v: 1, type: 'teleport', pos: landingPos, look: [0.5, -0.08] },
    ]);
    detach();
    expect(unsubCount()).toBe(1);
  });

  it('ignores KeyT and Shift+T while a modal dialog is open (#836)', async () => {
    const { app } = mockApp(true);
    const detach = attachQuickJump(app, { hoverThrottleMs: 0, fadeMs: 0 });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    expect(overlay?.hidden).toBe(true);

    // Shift+T must not activate targeting.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'T', code: 'KeyT', shiftKey: true, bubbles: true }),
    );
    expect(overlay?.hidden).toBe(true);

    // KeyT while a modal <dialog open> is active must neither activate targeting nor swallow the key.
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    let sawKeyInDialog = false;
    dialog.addEventListener('keydown', () => {
      sawKeyInDialog = true;
    });
    dialog.showModal();
    try {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true }));
      expect(overlay?.hidden).toBe(true);
      expect(sawKeyInDialog).toBe(true);
    } finally {
      dialog.close();
      dialog.remove();
    }
  });

  it('keeps button focus, allows Enter/Space on focused buttons, and leaves Escape to open dialogs (#917)', async () => {
    const { app, sent } = mockApp(true);
    const detach = attachQuickJump(app, {
      hoverThrottleMs: 0,
      fadeMs: 0,
      resolveTarget: () => ({
        kind: 'ground',
        distanceM: 120,
        pos: { ts0: 12, s: 4, u: 0, h: 20 },
        sector: 'tavu-mirel',
        materialId: 3,
      }),
      planLanding: () => ({
        pos: { ts0: 12, s: 4, u: 0, h: 20 },
        look: [0.5, -0.08],
        mode: 'walk',
        exact: true,
      }),
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="quick-jump"]');
    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    expect(btn).not.toBeNull();

    // Clicking focused toggle button must retain focus (not blur back to document.body).
    btn?.focus();
    btn?.click();
    expect(overlay?.hidden).toBe(false);
    expect(document.activeElement).toBe(btn);

    // Pressing Enter or Space while toggleBtn is focused must not hijack focus with a jump.
    btn?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(sent).toHaveLength(0);

    // Pressing Escape while a <dialog open> is shown must not swallow Escape before the dialog sees it.
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    let sawEscInDialog = false;
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') sawEscInDialog = true;
    });
    dialog.showModal();
    try {
      dialog.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(sawEscInDialog).toBe(true);
      expect(overlay?.hidden).toBe(false);
    } finally {
      dialog.close();
      dialog.remove();
    }
  });

  it('mounts inside .aw-area.aw-bottom-right above telemetry-notice with zero overlap and keeps overlay below .aw-ui (#1337)', async () => {
    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    area.style.cssText =
      'position:absolute;bottom:12px;right:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-end';
    const privacy = document.createElement('section');
    privacy.className = 'aw-panel';
    privacy.dataset.panel = 'telemetry-notice';
    privacy.style.cssText = 'width:260px;height:140px;pointer-events:auto';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    const { app } = mockApp();
    const detach = attachQuickJump(app, { hoverThrottleMs: 0, fadeMs: 0 });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="quick-jump"]');
    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    expect(btn).not.toBeNull();
    if (!btn) throw new Error('expected quick-jump button');
    expect(btn.parentElement).toBe(area);
    expect(btn.nextElementSibling).toBe(privacy);
    expect(btn.style.position).not.toBe('fixed');
    expect(Number(overlay?.style.zIndex)).toBeLessThan(10);

    const btnRect = btn.getBoundingClientRect();
    const privacyRect = privacy.getBoundingClientRect();
    expect(btnRect.bottom).toBeLessThanOrEqual(privacyRect.top + 0.5);

    // Clean View (H) hides .aw-ui -> button hides automatically with the HUD.
    ui.hidden = true;
    expect(btn.getBoundingClientRect().height).toBe(0);
    ui.hidden = false;

    // While targeting is active, the toggle button stays above the z-index:9 overlay and cancels cleanly.
    btn.click();
    expect(overlay?.hidden).toBe(false);
    const centerHit = document.elementFromPoint(
      btnRect.left + btnRect.width * 0.5,
      btnRect.top + btnRect.height * 0.5,
    );
    expect(centerHit).toBe(btn);
    btn.click();
    expect(overlay?.hidden).toBe(true);
  });

  it('re-parents into .aw-area.aw-bottom-right via MutationObserver when UI shell mounts after app.started resolves (#1337)', async () => {
    const { app } = mockApp();
    const detach = attachQuickJump(app, { hoverThrottleMs: 0, fadeMs: 0 });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="quick-jump"]');
    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    expect(btn?.parentElement).toBe(document.body);
    expect(overlay?.style.zIndex).toBe('15');

    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    const privacy = document.createElement('section');
    privacy.dataset.panel = 'telemetry-notice';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    await new Promise((r) => setTimeout(r, 0));
    expect(btn?.parentElement).toBe(area);
    expect(btn?.nextElementSibling).toBe(privacy);
    expect(btn?.style.position).not.toBe('fixed');
    expect(overlay?.style.zIndex).toBe('9');
  });

  it('cancels active targeting on ring change and ignores KeyT in .aw-clean or defaultPrevented (#1852)', async () => {
    const { app } = mockApp();
    const ringListeners = new Set<() => void>();
    (app as unknown as { onRingChange: (cb: () => void) => () => void }).onRingChange = (cb) => {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    };

    const detach = attachQuickJump(app, {
      fovRad: Number.NaN,
      hoverThrottleMs: Number.NaN,
      fadeMs: Number.NaN,
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const overlay = document.querySelector<HTMLDivElement>('div[data-flag="quick-jump-overlay"]');
    expect(overlay?.hidden).toBe(true);

    // .aw-clean ignores KeyT activation.
    document.documentElement.classList.add('aw-clean');
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }));
      expect(overlay?.hidden).toBe(true);
    } finally {
      document.documentElement.classList.remove('aw-clean');
    }

    // defaultPrevented ignores KeyT activation.
    const prePrevented = new KeyboardEvent('keydown', {
      code: 'KeyT',
      key: 't',
      bubbles: true,
      cancelable: true,
    });
    prePrevented.preventDefault();
    window.dispatchEvent(prePrevented);
    expect(overlay?.hidden).toBe(true);

    // Normal KeyT activates, then ring change cancels cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }));
    expect(overlay?.hidden).toBe(false);
    for (const cb of ringListeners) cb();
    expect(overlay?.hidden).toBe(true);

    // Dispose unsubscribes onRingChange.
    detach();
    expect(ringListeners.size).toBe(0);
  });

  it('enforces 4-selector Clean View, bare-/ caption+toast upward yields, 390x844 mobile tap targets & ref-counted style teardown', async () => {
    await page.viewport(1440, 900);
    const { app } = mockApp();
    const detach = attachQuickJump(app, { hoverThrottleMs: 0, fadeMs: 0 });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="quick-jump"]');
    const styleEl = document.getElementById(QUICK_JUMP_STYLE_ID);
    expect(btn).not.toBeNull();
    expect(styleEl).not.toBeNull();
    if (!btn) throw new Error('expected quick-jump button');

    // Standalone bare-/ caption + toast upward yield lifts button cleanly to bottom: 196px.
    expect(getComputedStyle(btn).bottom).toBe('58px');
    const capWrap = document.createElement('div');
    capWrap.className = 'aw-p-audio-captions';
    const p1 = document.createElement('div');
    p1.className = 'aw-cap-pill';
    const p2 = document.createElement('div');
    p2.className = 'aw-cap-pill';
    capWrap.append(p1, p2);
    const toast = document.createElement('div');
    toast.className = 'aw-toast aw-show';
    document.body.append(capWrap, toast);
    cleanups.push(() => {
      capWrap.remove();
      toast.remove();
    });
    expect(getComputedStyle(btn).bottom).toBe('196px');

    // Mobile 390x844 preserves the 196px upward yield AND meets WCAG 2.2 >= 44px tap target height.
    try {
      await page.viewport(390, 844);
      expect(getComputedStyle(btn).bottom).toBe('196px');
      const mRect = btn.getBoundingClientRect();
      expect(mRect.height).toBeGreaterThanOrEqual(43.5);
      expect(mRect.right).toBeLessThanOrEqual(390.5);
    } finally {
      await page.viewport(1440, 900);
    }

    // body.aw-clean immediately hides standalone Quick-jump button without !important.
    document.body.classList.add('aw-clean');
    try {
      expect(getComputedStyle(btn).display).toBe('none');
    } finally {
      document.body.classList.remove('aw-clean');
    }

    // Teardown removes the ref-counted stylesheet cleanly.
    detach();
    expect(document.getElementById(QUICK_JUMP_STYLE_ID)).toBeNull();
  });
});
