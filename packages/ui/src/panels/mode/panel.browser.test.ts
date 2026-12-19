import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import { FLY_MODE_TOAST } from './panel.ts';

function pointerClick(el: HTMLElement | null | undefined): void {
  el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
}

describe('mode', () => {
  it('switches between walk and fly, blurs on pointer click while preserving keyboard focus, and shows the fly toast', () => {
    const { root, panel, api, ui } = mountFake();
    const [walk, fly] = [...panel('mode').querySelectorAll('button')];
    const modeRadioGroup = walk?.closest<HTMLElement>('[role="radiogroup"]');
    expect(modeRadioGroup).not.toBeNull();
    expect(walk?.getAttribute('role')).toBe('radio');
    expect(fly?.getAttribute('role')).toBe('radio');
    expect(walk?.hasAttribute('aria-pressed')).toBe(false);
    expect(fly?.hasAttribute('aria-pressed')).toBe(false);
    expect(walk?.getAttribute('aria-checked')).toBe('true');
    expect(walk?.tabIndex).toBe(0);
    expect(fly?.tabIndex).toBe(-1);
    // Pointer click (detail === 1) releases focus so Space ascends cleanly (#327).
    fly?.focus();
    pointerClick(fly);
    expect(document.activeElement).not.toBe(fly);
    // Keyboard activation (detail === 0) preserves focus (WCAG 2.4.7, #979).
    fly?.focus();
    fly?.click();
    expect(document.activeElement).toBe(fly);
    ui.flush();
    expect(api.callsOf('setMode')).toEqual([['fly']]);
    expect(fly?.getAttribute('aria-checked')).toBe('true');
    expect(walk?.getAttribute('aria-checked')).toBe('false');
    expect(fly?.tabIndex).toBe(0);
    expect(walk?.tabIndex).toBe(-1);
    // Arrow keys inside the radiogroup move selection + roving tabindex (#4843).
    fly?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    ui.flush();
    expect(document.activeElement).toBe(walk);
    expect(walk?.getAttribute('aria-checked')).toBe('true');
    expect(fly?.getAttribute('aria-checked')).toBe('false');
    expect(walk?.tabIndex).toBe(0);
    expect(fly?.tabIndex).toBe(-1);
    walk?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    ui.flush();
    expect(document.activeElement).toBe(fly);
    expect(fly?.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.aw-toast')?.textContent).toBe(FLY_MODE_TOAST);
    const tools = panel('mode').querySelector<HTMLElement>('[data-role="fly-tools"]');
    const toolsToggle = panel('mode').querySelector<HTMLButtonElement>(
      '[data-role="fly-tools-toggle"]',
    );
    expect(toolsToggle?.hidden).toBe(false);
    expect(toolsToggle?.getAttribute('aria-expanded')).toBe('false');
    // Collapsed by default in Fly mode so the top-right Walk/Fly pill stays compact (#5224).
    expect(tools?.hidden).toBe(true);
    toolsToggle?.focus();
    pointerClick(toolsToggle);
    expect(document.activeElement).not.toBe(toolsToggle);
    expect(toolsToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(tools?.hidden).toBe(false);
    walk?.focus();
    pointerClick(walk);
    expect(document.activeElement).not.toBe(walk);
    ui.flush();
    expect(tools?.hidden).toBe(true);
    expect(toolsToggle?.hidden).toBe(true);
  });

  it('toasts once when entering fly externally, and stays silent when mounted already flying', () => {
    const first = mountFake();
    first.ui.update({ mode: 'fly' });
    first.ui.flush();
    expect(first.root.querySelector('.aw-toast')?.textContent).toBe(FLY_MODE_TOAST);

    const alreadyFlying = mountFake({ initial: fakeState({ mode: 'fly' }) });
    alreadyFlying.ui.flush();
    expect(alreadyFlying.root.querySelector('.aw-toast')?.textContent).toBe('');
    expect(
      alreadyFlying.panel('mode').querySelector<HTMLElement>('[data-role="fly-tools"]')?.hidden,
    ).toBe(true);
    const toggle = alreadyFlying
      .panel('mode')
      .querySelector<HTMLButtonElement>('[data-role="fly-tools-toggle"]');
    expect(toggle?.hidden).toBe(false);
    toggle?.click();
    expect(
      alreadyFlying.panel('mode').querySelector<HTMLElement>('[data-role="fly-tools"]')?.hidden,
    ).toBe(false);
  });

  it('wires fly speed presets and debug hops without guessing changes from raw input', () => {
    const { panel, api } = mountFake({ initial: fakeState({ mode: 'fly' }) });
    panel('mode').querySelector<HTMLButtonElement>('[data-role="fly-tools-toggle"]')?.click();
    const speedBtn = panel('mode').querySelector<HTMLButtonElement>('button[data-speed-log10="4"]');
    expect(speedBtn?.closest('[role="radiogroup"]')).not.toBeNull();
    expect(speedBtn?.getAttribute('role')).toBe('radio');
    expect(speedBtn?.hasAttribute('aria-pressed')).toBe(false);
    expect(speedBtn?.textContent).toBe('10 km/s');
    speedBtn?.focus();
    pointerClick(speedBtn);
    expect(document.activeElement).not.toBe(speedBtn);
    expect(speedBtn?.getAttribute('aria-checked')).toBe('true');
    expect(speedBtn?.tabIndex).toBe(0);
    expect(api.callsOf('setFlySpeedLog10')).toEqual([[4]]);

    window.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    expect(speedBtn?.getAttribute('aria-checked')).toBe('true');

    const maxBtn = panel('mode').querySelector<HTMLButtonElement>('button[data-speed-log10="6"]');
    maxBtn?.focus();
    maxBtn?.click(); // keyboard activation keeps focus
    expect(document.activeElement).toBe(maxBtn);
    expect(maxBtn?.getAttribute('aria-checked')).toBe('true');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'BracketLeft' }));
    expect(maxBtn?.getAttribute('aria-checked')).toBe('true');

    const hopIds = [
      'ground',
      'up-200m',
      'ridge-2km',
      'up-5km',
      'orbit-50km',
      'fwd-10km',
      'fwd-500km',
    ] as const;
    for (const id of hopIds) {
      const btn = panel('mode').querySelector<HTMLButtonElement>(`button[data-hop="${id}"]`);
      expect(btn).not.toBeNull();
      btn?.focus();
      pointerClick(btn);
      expect(document.activeElement).not.toBe(btn);
    }
    expect(api.callsOf('debugHop')).toEqual(hopIds.map((id) => [id]));
  });

  it('updates the inline altitude, speed, and sector readout chip in place across states', () => {
    const { panel, ui } = mountFake({
      initial: fakeState({ mode: 'walk', altitudeM: 12 }),
    });
    const modePanel = panel('mode');
    const readout = modePanel.querySelector<HTMLElement>('[data-role="mode-readout"]');
    expect(readout).not.toBeNull();
    expect(readout?.hidden).toBe(false);
    expect(readout?.getAttribute('data-mode')).toBe('walk');
    expect(readout?.textContent).toBe('kalo · 12 m');

    ui.update({ mode: 'fly', altitudeM: 2_450, speedMps: 0, flySpeedLog10: 3 });
    ui.flush();
    expect(modePanel.querySelector('[data-role="mode-readout"]')).toBe(readout);
    expect(readout?.getAttribute('data-mode')).toBe('fly');
    expect(readout?.textContent).toBe('Target 1.0 km/s · h 2.5 km · kalo');

    ui.update({ altitudeM: 50_000, speedMps: 12_400 });
    ui.flush();
    expect(modePanel.querySelector('[data-role="mode-readout"]')).toBe(readout);
    expect(readout?.textContent).toBe('Target 1.0 km/s · 12 km/s · h 50.0 km · kalo');

    ui.toggleCleanView?.(true);
    expect(readout?.closest('.aw-clean')).not.toBeNull();
  });

  it('steps and clamps with /10 and 10x chips on preset-only hosts', () => {
    const { panel, api } = mountFake({
      initial: fakeState({ mode: 'fly', altitudeM: 200, speedMps: 0, flySpeedLog10: 5 }),
      adjustFlySpeedDecade: undefined,
    });
    const modePanel = panel('mode');
    modePanel.querySelector<HTMLButtonElement>('[data-role="fly-tools-toggle"]')?.click();
    const downBtn = modePanel.querySelector<HTMLButtonElement>('button[data-speed-step="-1"]');
    const upBtn = modePanel.querySelector<HTMLButtonElement>('button[data-speed-step="1"]');
    const readout = modePanel.querySelector<HTMLElement>('[data-role="mode-readout"]');
    expect(downBtn?.textContent).toBe('/10');
    expect(upBtn?.textContent).toBe('10×');

    upBtn?.focus();
    pointerClick(upBtn);
    expect(document.activeElement).not.toBe(upBtn);
    upBtn?.focus();
    upBtn?.click(); // keyboard activation keeps focus, clamped at 10^6
    expect(document.activeElement).toBe(upBtn);
    downBtn?.click(); // back to 10^5
    expect(api.callsOf('setFlySpeedLog10')).toEqual([[6], [6], [5]]);
    expect(
      modePanel.querySelector('button[data-speed-log10="5"]')?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(readout?.textContent).toBe('Target 100 km/s · h 200 m · kalo');
  });

  it('routes decades once through sim even between wheel input and the next stationary view', () => {
    const steps: number[] = [];
    const { panel, api, ui } = mountFake({
      initial: fakeState({ mode: 'fly', speedMps: 0, flySpeedLog10: 1 }),
      adjustFlySpeedDecade: (delta) => steps.push(delta),
    });
    const readout = panel('mode').querySelector('[data-role="mode-readout"]');
    const key = (code: string, repeat = false) =>
      window.dispatchEvent(new KeyboardEvent('keydown', { code, repeat, cancelable: true }));
    key('PageUp');
    key('PageUp', true);
    key('PageUp');
    ui.update({ flySpeedLog10: 3 });
    ui.flush();
    expect(readout?.textContent).toContain('Target 1.0 km/s');
    key('PageUp');
    key('PageUp');
    ui.update({ flySpeedLog10: 5 });
    ui.flush();
    expect(readout?.textContent).toContain('Target 100 km/s');
    key('Home');
    expect(readout?.textContent).toContain('Target 10 m/s');
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    key('PageDown');
    expect(steps).toEqual([1, 1, 1, 1, -1]);
    expect(api.callsOf('setFlySpeedLog10')).toEqual([[1]]);
    ui.update({ flySpeedLog10: 0.25 });
    ui.flush();
    expect(readout?.textContent).toContain('Target 2 m/s');
  });

  it('ignores speed shortcut keys while typing in an input or outside fly mode (#697)', () => {
    const { panel, ui } = mountFake({
      initial: fakeState({ mode: 'fly', altitudeM: 200, speedMps: 0, flySpeedLog10: 4 }),
      adjustFlySpeedDecade: () => {},
    });
    const modePanel = panel('mode');
    const chip4 = modePanel.querySelector('button[data-speed-log10="4"]');
    expect(chip4?.getAttribute('aria-checked')).toBe('true');

    // Typing `[` inside a text input must not wipe the active speed preset.
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'BracketLeft', bubbles: true }));
    ui.flush();
    input.remove();
    expect(chip4?.getAttribute('aria-checked')).toBe('true');

    // Modifier combos and open modal dialogs must not clear the selected fly speed preset (#979).
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'BracketLeft', ctrlKey: true, bubbles: true }),
    );
    expect(chip4?.getAttribute('aria-checked')).toBe('true');

    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'BracketRight', bubbles: true }));
    dialog.remove();
    expect(chip4?.getAttribute('aria-checked')).toBe('true');

    // Non-fly mode preserves stored flySpeedLog10 on stray speed keydown until fly is re-entered.
    ui.update({ mode: 'walk' });
    ui.flush();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Minus', bubbles: true }));
    ui.update({ mode: 'fly' });
    ui.flush();
    expect(chip4?.getAttribute('aria-checked')).toBe('true');
  });

  it('omits fly tools when neither optional callback is supplied', () => {
    const { panel } = mountFake({
      initial: fakeState({ mode: 'fly' }),
      setFlySpeedLog10: undefined,
      adjustFlySpeedDecade: undefined,
      debugHop: undefined,
    });
    expect(panel('mode').querySelector('[data-role="fly-tools"]')).toBeNull();
  });

  it('keeps glider instructions in Walk and speed instructions in Fly', () => {
    const { panel, ui } = mountFake();
    const modePanel = panel('mode');
    const [walk, fly] = [...modePanel.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(walk?.title).toContain('Ring Glider');
    expect(walk?.title).toContain('Shift+Space');
    expect(fly?.title).toContain('Free flight');

    // Collapsed by default on Walk & resting Fly so minimal HUD stays clean.
    const tools = modePanel.querySelector<HTMLElement>('[data-role="fly-tools"]');
    const hint = modePanel.querySelector<HTMLElement>('[data-role="fly-speed-hint"]');
    expect(hint).not.toBeNull();
    expect(tools?.hidden).toBe(true);

    pointerClick(fly);
    ui.flush();
    expect(tools?.hidden).toBe(true);

    modePanel.querySelector<HTMLButtonElement>('[data-role="fly-tools-toggle"]')?.click();
    expect(tools?.hidden).toBe(false);
    expect(hint?.textContent).toContain('Hold ] faster');
    expect(hint?.textContent).toContain('Page Up');
  });

  it('steps by decades in flight, resets to local speed and leaves other contexts alone', () => {
    const { api, ui } = mountFake();
    const key = (code: string, init: KeyboardEventInit = {}) =>
      window.dispatchEvent(new KeyboardEvent('keydown', { code, cancelable: true, ...init }));
    expect(key('PageUp')).toBe(true);
    ui.update({ mode: 'fly', flySpeedLog10: 1 });
    ui.flush();
    expect(key('PageUp', { ctrlKey: true })).toBe(true);
    expect(key('Home', { shiftKey: true })).toBe(true);
    expect(key('PageDown', { metaKey: true })).toBe(true);
    expect(key('PageUp', { altKey: true, shiftKey: true })).toBe(true);
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    for (const code of ['Home', 'PageUp', 'PageDown']) {
      expect(
        input.dispatchEvent(
          new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }),
        ),
      ).toBe(true);
      expect(document.activeElement).toBe(input);
    }
    input.remove();
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.showModal();
    expect(key('PageUp')).toBe(true);
    dialog.remove();
    const focus = document.activeElement;
    const lock = document.pointerLockElement;
    expect(key('PageUp')).toBe(false);
    key('PageUp', { repeat: true });
    key('PageUp');
    key('PageUp');
    key('PageUp');
    key('PageDown');
    key('Home');
    expect(api.callsOf('setFlySpeedLog10')).toEqual([[2], [3], [4], [5], [4], [1]]);
    expect(document.activeElement).toBe(focus);
    expect(document.pointerLockElement).toBe(lock);
    expect(api.callsOf('setMode')).toEqual([]);
    ui.destroy();
    expect(key('PageUp')).toBe(true);
  });
});
