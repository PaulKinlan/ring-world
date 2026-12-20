import {
  emptyInputState,
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  readInput,
  snapshotViews,
} from '@arcward/core';
import { defaultBindings, startInput } from '@arcward/input';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachBindingsEditorOptions } from '../options-drawer/bindings-editor.ts';
import { attachInteractionV2 } from './boot.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

describe('interaction-v2 browser integration', () => {
  it('docks cleanly above telemetry-notice, respects Clean View, and drives real startInput auto-walk without single-click lock', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:400px;height:300px';
    let lockCalls = 0;
    canvas.requestPointerLock = (() => {
      lockCalls++;
      return Promise.resolve();
    }) as typeof canvas.requestPointerLock;
    document.body.append(canvas);
    cleanups.push(() => canvas.remove());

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
    privacy.style.cssText = 'width:260px;height:120px;pointer-events:auto';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const input = startInput(canvas, buf, {
      bindings: defaultBindings,
      lockOnClick: false,
      dragLook: {},
      touch: {},
      gamepad: false,
    });
    cleanups.push(() => input.stop());

    const read = () => {
      const out = emptyInputState();
      expect(readInput(snapshotViews(buf), out)).toBe(true);
      return out;
    };

    const sent: MainToSim[] = [];
    const app = {
      flags: ['interaction-v2'],
      started: Promise.resolve(true),
      input,
      sim: {
        send: (msg: MainToSim) => sent.push(msg),
        on: () => () => {},
      },
      exitPointerLock: () => input.exitPointerLock(),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 2 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    const detach = attachInteractionV2(app);
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const pill = document.querySelector<HTMLElement>('[data-flag="interaction-v2"]');
    const reticle = document.querySelector<HTMLElement>('[data-flag="interaction-v2-reticle"]');
    expect(pill).not.toBeNull();
    expect(reticle).not.toBeNull();
    expect(pill?.parentElement).toBe(area);
    expect(pill?.nextElementSibling).toBe(privacy);
    expect(reticle?.hidden).toBe(false);

    const pillRect = pill?.getBoundingClientRect();
    const privacyRect = privacy.getBoundingClientRect();
    expect(pillRect?.bottom ?? 9999).toBeLessThanOrEqual(privacyRect.top + 0.5);

    // Single click on canvas does NOT request pointer lock in drag-first mode.
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 1,
        pointerType: 'mouse',
        clientX: 100,
        clientY: 100,
        button: 0,
        bubbles: true,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 1,
        pointerType: 'mouse',
        clientX: 100,
        clientY: 100,
        button: 0,
        bubbles: true,
      }),
    );
    expect(lockCalls).toBe(0);

    // Double-click on canvas explicitly requests pointer lock.
    canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(lockCalls).toBe(1);

    // Live editor bindings win over both shortcuts, until reset.
    const dialog = document.createElement('dialog');
    dialog.className = 'aw-opt-dialog';
    document.body.append(dialog);
    cleanups.push(() => dialog.remove());
    const detachEditor = attachBindingsEditorOptions({ input, storage: null });
    cleanups.push(detachEditor);
    const press = (code: string, type = 'keydown') =>
      document.body.dispatchEvent(
        new KeyboardEvent(type, { code, bubbles: true, cancelable: true }),
      );
    dialog.showModal();
    for (const [action, code] of [
      ['moveLeft', 'KeyL'],
      ['moveRight', 'KeyV'],
    ] as const) {
      dialog.querySelector<HTMLButtonElement>(`[data-rebind-action="${action}"]`)?.click();
      press(code);
      press(code, 'keyup');
    }
    dialog.close();
    press('KeyL');
    expect(lockCalls).toBe(1);
    expect(read().moveX).toBe(-1);
    press('KeyL', 'keyup');
    press('KeyV');
    expect(read().moveX).toBe(1);
    expect(read().moveY).toBe(0);
    press('KeyV', 'keyup');
    expect(read().moveX).toBe(0);
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('[data-rebind-reset-all]')?.click();
    dialog.close();
    press('KeyL');
    expect(lockCalls).toBe(2);

    // Press V -> forward movement with default bindings.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyV', key: 'v', bubbles: true, cancelable: true }),
    );
    expect(read().moveY).toBe(1);

    // Press S -> cruise releases cleanly (moveY drops out of forward cruise).
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', key: 's', bubbles: true }));
    expect(read().moveY).toBe(0);

    // A priority brake (as in the right-hand preset) never reaches window bubble listeners.
    input.setBindings(
      { ...defaultBindings, moveForward: ['KeyI'], moveBack: ['KeyK'], survey: ['KeyW'] },
      new Set(['KeyI', 'KeyK']),
    );
    const key = (code: string, type = 'keydown') =>
      window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
    const button = pill?.querySelector('[data-action="cruise"]');
    const surveys = read().surveyPresses;
    key('KeyV');
    expect(read().surveyPresses).toBe(surveys);
    expect(read().moveY).toBe(1);
    for (const code of ['KeyS', 'ArrowDown', 'KeyI']) {
      key(code);
      key(code, 'keyup');
      expect(read().moveY).toBe(1);
    }
    key('KeyK');
    expect(read().moveY).toBe(-1);
    expect(button?.getAttribute('aria-pressed')).toBe('false');
    key('KeyV');
    expect(button?.getAttribute('aria-pressed')).toBe('false');
    expect(read().moveY).toBe(-1);
    key('KeyK', 'keyup');
    expect(read().moveY).toBe(0);

    // Turning cruise off must not release a physically held forward key.
    key('KeyI');
    key('KeyV');
    expect(button?.getAttribute('aria-pressed')).toBe('true');
    key('KeyV');
    expect(read().moveY).toBe(1);
    key('KeyI', 'keyup');
    expect(read().moveY).toBe(0);
    key('KeyV');
    input.releaseAll();
    expect(button?.getAttribute('aria-pressed')).toBe('false');
    expect(read().moveY).toBe(0);

    // Clean View (.aw-ui.aw-clean) hides the persistent reticle automatically.
    ui.classList.add('aw-clean');
    await new Promise((r) => setTimeout(r, 20));
    expect(reticle?.hidden).toBe(true);
    ui.classList.remove('aw-clean');
    await new Promise((r) => setTimeout(r, 20));
    expect(reticle?.hidden).toBe(false);
  });
});
