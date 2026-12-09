import type { MainToSim, RingPos } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachQuickJump } from './boot.ts';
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
});
