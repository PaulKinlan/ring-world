import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import type { UiTouchStick, UiVirtualAction } from '../../types.ts';

const touchSeen = () =>
  document.dispatchEvent(
    new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 99, bubbles: true }),
  );

function wired() {
  const sent: [UiVirtualAction, boolean][] = [];
  let stickFn: ((s: UiTouchStick) => void) | undefined;
  const m = mountFake({
    setVirtualAction: (a, d) => sent.push([a, d]),
    subscribeTouchStick: (fn) => {
      stickFn = fn;
      return () => {
        stickFn = undefined;
      };
    },
  });
  const el = m.panel('touch-controls');
  const btn = (action: string) =>
    el.querySelector<HTMLButtonElement>(`[data-action="${action}"]`) as HTMLButtonElement;
  return {
    ...m,
    el,
    sent,
    btn,
    stick: (s: UiTouchStick) => stickFn?.(s),
    hasStick: () => !!stickFn,
  };
}

function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

describe('touch-controls', () => {
  it('stays hidden with no buttons when the page does not wire setVirtualAction', () => {
    const { panel } = mountFake();
    touchSeen();
    const el = panel('touch-controls');
    expect(el.hidden).toBe(true);
    expect(el.querySelectorAll('button').length).toBe(0);
  });

  it('is hidden on a mouse desktop and shows once a touch is seen', () => {
    const { el } = wired();
    // The test browser has a fine pointer.
    expect(el.hidden).toBe(true);
    touchSeen();
    expect(el.hidden).toBe(false);
  });

  it('hides with the rest of the overlay in clean view', () => {
    const { el, ui } = wired();
    touchSeen();
    ui.toggleCleanView?.(true);
    expect(el.offsetParent).toBeNull();
    ui.toggleCleanView?.(false);
    expect(el.offsetParent).not.toBeNull();
  });

  it('holds survey and jump while pressed and releases on up, cancel or lost capture', () => {
    const { btn, sent } = wired();
    touchSeen();
    const survey = btn('survey');
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      survey.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: 5, pointerType: 'touch', bubbles: true }),
      );
      expect(survey.dataset.down).toBe('true');
      survey.dispatchEvent(new PointerEvent(end, { pointerId: 5, pointerType: 'touch' }));
      expect(survey.dataset.down).toBe('false');
    }
    expect(sent).toEqual([
      ['survey', true],
      ['survey', false],
      ['survey', true],
      ['survey', false],
      ['survey', true],
      ['survey', false],
    ]);
  });

  it('a keyboard activation taps the button', async () => {
    const { btn, sent } = wired();
    btn('jump').click();
    expect(sent).toEqual([['jump', true]]);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toEqual([
      ['jump', true],
      ['jump', false],
    ]);
  });

  it('Fly switches mode, toggling Walk Run vs Fly Up and Down', () => {
    const { btn, api, ui, sent } = wired();
    touchSeen();
    expect(btn('crouch').hidden).toBe(true);
    expect(btn('run').hidden).toBe(false);
    expect(btn('run').getAttribute('aria-pressed')).toBe('false');
    expect(btn('jump').textContent).toBe('Jump');

    // Toggle Sprint on while walking -> emits run=true, updates aria-pressed, and disengages on Fly!
    btn('run').click();
    expect(btn('run').getAttribute('aria-pressed')).toBe('true');
    expect(sent).toEqual([['run', true]]);

    btn('fly').click();
    expect(api.callsOf('setMode')).toEqual([['fly']]);
    ui.flush();
    expect(btn('fly').getAttribute('aria-pressed')).toBe('true');
    expect(btn('fly').textContent).toBe('Walk');
    expect(btn('jump').textContent).toBe('Up');
    expect(btn('crouch').hidden).toBe(false);
    expect(btn('run').hidden).toBe(true);
    expect(btn('run').getAttribute('aria-pressed')).toBe('false');
    expect(sent).toEqual([
      ['run', true],
      ['run', false],
    ]);
  });

  it('toggles Sprint cleanly on tap and releases on second tap, blur, and destroy', () => {
    const a = wired();
    touchSeen();
    const runBtn = a.btn('run');
    runBtn.click();
    expect(runBtn.getAttribute('aria-pressed')).toBe('true');
    runBtn.click();
    expect(runBtn.getAttribute('aria-pressed')).toBe('false');
    expect(a.sent).toEqual([
      ['run', true],
      ['run', false],
    ]);

    // Window blur releases latched sprint.
    runBtn.click();
    expect(runBtn.getAttribute('aria-pressed')).toBe('true');
    window.dispatchEvent(new Event('blur'));
    expect(runBtn.getAttribute('aria-pressed')).toBe('false');
    expect(a.sent.at(-1)).toEqual(['run', false]);

    // Destroy releases latched sprint.
    runBtn.click();
    a.ui.destroy();
    expect(a.sent.at(-1)).toEqual(['run', false]);
  });

  it('visible buttons are at least 44 px, labelled and high contrast in both Walk and Fly modes', () => {
    const { el, btn, ui } = wired();
    touchSeen();
    for (const mode of ['walk', 'fly'] as const) {
      if (mode === 'fly') {
        btn('fly').click();
        ui.flush();
      }
      const buttons = [...el.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
      expect(buttons.length).toBe(4);
      for (const b of buttons) {
        const r = b.getBoundingClientRect();
        expect(r.width).toBeGreaterThanOrEqual(44);
        expect(r.height).toBeGreaterThanOrEqual(44);
        expect(b.getAttribute('aria-label')).toBeTruthy();
        const cs = getComputedStyle(b);
        // Text over the button's own near-opaque fill (dark, or amber when pressed).
        const [a, b2] = [luminance(cs.color), luminance(cs.backgroundColor)];
        const ratio = (Math.max(a, b2) + 0.05) / (Math.min(a, b2) + 0.05);
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('draws the floating stick under the thumb', () => {
    const { el, stick, hasStick, ui } = wired();
    touchSeen();
    expect(hasStick()).toBe(true);
    const s = el.querySelector<HTMLElement>('.aw-touch-stick') as HTMLElement;
    expect(s.hidden).toBe(true);
    stick({ active: true, originX: 100, originY: 300, x: 100, y: 260, radiusPx: 56 });
    expect(s.hidden).toBe(false);
    expect(s.style.transform).toBe('translate(44px, 244px)');
    const knob = s.querySelector<HTMLElement>('.aw-touch-knob') as HTMLElement;
    expect(knob.style.transform).toBe('translate(0px, -40px)');
    stick({ active: false, originX: 0, originY: 0, x: 0, y: 0, radiusPx: 56 });
    expect(s.hidden).toBe(true);
    ui.destroy();
    expect(hasStick()).toBe(false);
  });

  it('a second finger on a held button does not release the first', () => {
    const { btn, sent } = wired();
    const jump = btn('jump');
    const ev = (t: string, id: number) =>
      jump.dispatchEvent(
        new PointerEvent(t, { pointerId: id, pointerType: 'touch', bubbles: true }),
      );
    ev('pointerdown', 1);
    ev('pointerdown', 2);
    ev('pointerup', 2);
    expect(jump.dataset.down).toBe('true');
    expect(sent).toEqual([['jump', true]]);
    ev('pointerup', 1);
    expect(sent).toEqual([
      ['jump', true],
      ['jump', false],
    ]);
  });

  it('window blur lets go of held buttons so the next press works', () => {
    const { btn, sent } = wired();
    const s = btn('survey');
    const down = (id: number) =>
      s.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: id, pointerType: 'touch', bubbles: true }),
      );
    down(1);
    window.dispatchEvent(new Event('blur'));
    expect(s.dataset.down).toBe('false');
    down(2);
    expect(sent).toEqual([
      ['survey', true],
      ['survey', false],
      ['survey', true],
    ]);
  });

  it('a held button is released when the overlay goes away', () => {
    const { btn, sent, ui } = wired();
    btn('survey').dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 3, pointerType: 'touch', bubbles: true }),
    );
    ui.destroy();
    expect(sent.at(-1)).toEqual(['survey', false]);
  });

  it('cancels pending keyboard-tap timer on destroy, blur, and overlapping pointer hold (#580)', async () => {
    // 1. Destroy cancels pending TAP_MS timer and releases immediately (no post-destroy callback).
    const a = wired();
    a.btn('jump').click();
    expect(a.sent).toEqual([['jump', true]]);
    a.ui.destroy();
    expect(a.sent).toEqual([
      ['jump', true],
      ['jump', false],
    ]);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.sent).toEqual([
      ['jump', true],
      ['jump', false],
    ]);

    // 2. Window blur releases an in-flight keyboard tap immediately and cancels its timer.
    const b = wired();
    b.btn('survey').click();
    expect(b.sent).toEqual([['survey', true]]);
    window.dispatchEvent(new Event('blur'));
    expect(b.sent).toEqual([
      ['survey', true],
      ['survey', false],
    ]);
    await new Promise((r) => setTimeout(r, 100));
    expect(b.sent).toEqual([
      ['survey', true],
      ['survey', false],
    ]);

    // 3. A finger hold starting within 60 ms of a keyboard tap is NOT released early by TAP_MS.
    const c = wired();
    const jump = c.btn('jump');
    jump.click();
    jump.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 11, pointerType: 'touch', bubbles: true }),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(jump.dataset.down).toBe('true');
    expect(c.sent.every(([, down]) => down)).toBe(true);
    jump.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, pointerType: 'touch' }));
    expect(c.sent.at(-1)).toEqual(['jump', false]);
  });

  it('hides stick on non-finite/non-positive radiusPx and updates size when radius changes (#580)', () => {
    const { el, stick } = wired();
    touchSeen();
    const s = el.querySelector<HTMLElement>('.aw-touch-stick') as HTMLElement;
    stick({ active: true, originX: 100, originY: 100, x: 110, y: 100, radiusPx: 50 });
    expect(s.hidden).toBe(false);
    expect(s.style.width).toBe('100px');
    stick({ active: true, originX: 100, originY: 100, x: 110, y: 100, radiusPx: 70 });
    expect(s.style.width).toBe('140px');
    stick({ active: true, originX: 100, originY: 100, x: 110, y: 100, radiusPx: Number.NaN });
    expect(s.hidden).toBe(true);
    stick({ active: true, originX: 100, originY: 100, x: 110, y: 100, radiusPx: 0 });
    expect(s.hidden).toBe(true);
  });

  it('releases held Down (crouch) on Fly->Walk, ignores non-primary mouse buttons, and guards drawStick overflow (#1040)', () => {
    const { el, btn, sent, stick, ui } = wired();
    touchSeen();
    btn('fly').click();
    ui.flush();

    const downBtn = btn('crouch');
    expect(downBtn.hidden).toBe(false);

    // Non-primary mouse click (right-click) must not activate virtual action.
    downBtn.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 30,
        pointerType: 'mouse',
        button: 2,
        bubbles: true,
      }),
    );
    expect(sent).toEqual([]);

    // Hold Down with touch, then switch back to Walk -> must release crouch cleanly!
    downBtn.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 31, pointerType: 'touch', bubbles: true }),
    );
    expect(sent).toEqual([['crouch', true]]);
    btn('fly').click();
    ui.flush();
    expect(downBtn.hidden).toBe(true);
    expect(sent).toEqual([
      ['crouch', true],
      ['crouch', false],
    ]);

    // Overflowing x - originX must never write translate(NaNpx, NaNpx).
    const s = el.querySelector<HTMLElement>('.aw-touch-stick') as HTMLElement;
    const knob = s.querySelector<HTMLElement>('.aw-touch-knob') as HTMLElement;
    stick({ active: true, originX: -1e308, originY: 0, x: 1e308, y: 0, radiusPx: 56 });
    expect(knob.style.transform).not.toContain('NaN');
  });

  it('highlights the stick halo while sprinting and shows the fly speed scrub slider in Fly mode', () => {
    const speeds: number[] = [];
    let stickFn: ((s: UiTouchStick) => void) | undefined;
    const m = mountFake({
      setVirtualAction: () => {},
      setFlySpeedLog10: (v) => speeds.push(v),
      subscribeTouchStick: (fn) => {
        stickFn = fn;
        return () => {
          stickFn = undefined;
        };
      },
    });
    touchSeen();
    const el = m.panel('touch-controls');
    const stickEl = el.querySelector<HTMLElement>('.aw-touch-stick') as HTMLElement;
    const speedWrap = el.querySelector<HTMLElement>('.aw-touch-speed') as HTMLElement;
    const speedInput = el.querySelector<HTMLInputElement>(
      'input[data-action="fly-speed"]',
    ) as HTMLInputElement;
    const speedVal = el.querySelector<HTMLElement>('.aw-touch-speed-val') as HTMLElement;

    // Sprint halo toggles with stick.sprinting and clears when stick hides.
    stickFn?.({
      active: true,
      originX: 100,
      originY: 200,
      x: 100,
      y: 170,
      radiusPx: 56,
      sprinting: false,
    });
    expect(stickEl.classList.contains('aw-sprinting')).toBe(false);
    stickFn?.({
      active: true,
      originX: 100,
      originY: 200,
      x: 100,
      y: 145,
      radiusPx: 56,
      sprinting: true,
    });
    expect(stickEl.classList.contains('aw-sprinting')).toBe(true);
    stickFn?.({
      active: false,
      originX: 0,
      originY: 0,
      x: 0,
      y: 0,
      radiusPx: 56,
      sprinting: false,
    });
    expect(stickEl.classList.contains('aw-sprinting')).toBe(false);

    // Fly speed slider stays hidden in Walk mode and shows in Fly mode when setFlySpeedLog10 is wired.
    expect(speedWrap.hidden).toBe(true);
    const flyBtn = el.querySelector<HTMLButtonElement>('[data-action="fly"]') as HTMLButtonElement;
    flyBtn.click();
    m.ui.flush();
    expect(speedWrap.hidden).toBe(false);
    expect(el.querySelectorAll('button:not([hidden])').length).toBe(4);
    expect(speedVal.textContent).toBe('10 m/s');

    speedInput.value = '3';
    speedInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(speeds).toEqual([3]);
    expect(speedVal.textContent).toBe('1.0 km/s');

    // External state update refreshes the slider readout cleanly.
    m.ui.update({ flySpeedLog10: 4 });
    m.ui.flush();
    expect(speedInput.value).toBe('4');
    expect(speedVal.textContent).toBe('10 km/s');

    // Switching back to Walk hides the slider again.
    flyBtn.click();
    m.ui.flush();
    expect(speedWrap.hidden).toBe(true);
  });

  it('gives the Fly speed slider a >= 44px touch target and avoids double safe-area margin inside .aw-phone (#5290)', () => {
    const m = wired();
    touchSeen();
    m.btn('fly').click();
    m.ui.flush();
    const host = m.root.querySelector<HTMLElement>('.aw-ui');
    host?.classList.add('aw-phone');
    const { el } = m;
    const cs = getComputedStyle(el);
    expect(cs.marginBottom).toBe('0px');
    expect(cs.marginRight).toBe('0px');

    const speedInput = el.querySelector<HTMLInputElement>(
      '.aw-touch-speed input[type="range"]',
    ) as HTMLInputElement;
    expect(speedInput.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  });
});
