import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { mountFake, slide } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';

function parts(el: HTMLElement) {
  const [speed, day] = [...el.querySelectorAll<HTMLInputElement>('input[type="range"]')];
  const outs = [...el.querySelectorAll('output')];
  const pause = el.querySelector<HTMLButtonElement>('button[data-action="pause"]');
  const toggle = el.querySelector<HTMLButtonElement>('button.aw-collapse');
  return { pause, toggle, speed, day, outs } as {
    pause: HTMLButtonElement;
    toggle: HTMLButtonElement;
    speed: HTMLInputElement;
    day: HTMLInputElement;
    outs: HTMLOutputElement[];
  };
}

describe('time', () => {
  it('pauses and resumes at the speed it had', () => {
    const { panel, api, ui } = mountFake();
    const { pause, speed } = parts(panel('time'));
    slide(speed, 3);
    pause.click();
    ui.flush();
    expect(pause.getAttribute('aria-pressed')).toBe('true');
    expect(pause.textContent).toBe('Play');
    pause.click();
    expect(api.callsOf('setTimeScale')).toEqual([[1000], [0], [1000]]);
  });

  it('maps the speed slider to 1x..100,000x and shows it', () => {
    const { panel, api, ui } = mountFake();
    const { speed, outs } = parts(panel('time'));
    slide(speed, 5);
    slide(speed, 0);
    slide(speed, Math.log10(250));
    ui.flush();
    expect(api.callsOf('setTimeScale')).toEqual([[100_000], [1], [250]]);
    expect(outs[0]?.textContent).toBe('×250');
  });

  it('sets the time of day and shows game updates as a clock', () => {
    const { panel, api, ui } = mountFake();
    const { day, outs } = parts(panel('time'));
    slide(day, 0.5);
    expect(api.callsOf('setTimeOfDay')).toEqual([[0.5]]);
    ui.update({ dayFraction: 0.75 });
    ui.flush();
    expect(day.value).toBe('0.75');
    expect(outs[1]?.textContent).toBe('18:00');
  });

  it('resumes at a speed the game set, not the last slider move', () => {
    const { panel, api, ui } = mountFake();
    const { pause } = parts(panel('time'));
    ui.update({ timeScale: 1000 });
    pause.click();
    pause.click();
    expect(api.callsOf('setTimeScale')).toEqual([[0], [1000]]);
  });

  it('never freezes slider updates when pointer is released outside the input, cancelled, or blurred', () => {
    const { panel, ui } = mountFake();
    const { day, speed } = parts(panel('time'));

    // While dragging, game updates must not jump the slider under the pointer.
    day.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
    ui.update({ dayFraction: 0.6 });
    ui.flush();
    expect(day.value).toBe('0.25');

    // Releasing the pointer outside the input (on document.body / window) must clear drag-lock.
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    ui.flush();
    expect(day.value).toBe('0.6');
    ui.update({ dayFraction: 0.8 });
    ui.flush();
    expect(day.value).toBe('0.8');

    // lostpointercapture also clears drag-lock.
    day.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2 }));
    day.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 2 }));
    ui.update({ dayFraction: 0.9 });
    ui.flush();
    expect(day.value).toBe('0.9');

    // pointercancel and blur also clear drag-lock on speed slider.
    speed.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3 }));
    speed.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 3 }));
    ui.update({ timeScale: 100 });
    ui.flush();
    expect(Number(speed.value)).toBeCloseTo(2, 2);

    speed.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 4 }));
    speed.dispatchEvent(new FocusEvent('blur'));
    ui.update({ timeScale: 1000 });
    ui.flush();
    expect(Number(speed.value)).toBeCloseTo(3, 2);
  });

  it('starts collapsed with compact header summary and expands its controls from the header button (#5224)', () => {
    const { panel } = mountFake();
    const el = panel('time');
    const { toggle } = parts(el);
    const body = el.querySelector<HTMLElement>('.aw-body');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body?.hidden).toBe(true);
    expect(el.querySelector('.aw-head-summary')?.textContent).toBe('06:00 · ×1');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(body?.hidden).toBe(false);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body?.hidden).toBe(true);
  });

  it.each([
    [320, 640, 2],
    [390, 844, 2],
    [844, 390, 1],
  ])(
    'keeps both sliders and jump buttons usable in a %i×%i phone menu at scale %i',
    async (w, h, scale) => {
      await page.viewport(w, h);
      const matchMedia = window.matchMedia.bind(window);
      const pointer = vi
        .spyOn(window, 'matchMedia')
        .mockImplementation((query) => matchMedia(query === '(pointer: coarse)' ? 'all' : query));
      try {
        const { panel, root, ui, api } = mountFake({ mobileLayout: true });
        root.style.width = `${w}px`;
        root.style.height = `${h}px`;
        root.querySelector<HTMLElement>('.aw-ui')?.style.setProperty('--aw-scale', String(scale));
        root.querySelector<HTMLButtonElement>('.aw-menu-btn')?.click();
        const el = panel('time');
        expect(el.closest('dialog[open]')).not.toBeNull();
        const { toggle, speed, day, outs } = parts(el);
        toggle.click();
        speed.focus();
        await userEvent.keyboard('{End}');
        ui.flush();
        expect(api.callsOf('setTimeScale')).toEqual([[100_000]]);
        expect(outs[0]?.textContent).toBe('×100,000');
        for (const slider of [speed, day]) {
          expect(slider.clientWidth).toBeGreaterThanOrEqual(200);
          expect(slider.clientHeight).toBeGreaterThanOrEqual(44);
        }
        expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
        ui.update({
          ring: {
            ...api.initial.ring,
            spectacles: [
              { kind: 'dawn', label: 'Dawn', dayFraction: 0.21 },
              {
                kind: 'eclipse',
                label: 'A very long eclipse name that must wrap in the phone menu',
                dayFraction: 0.79,
              },
            ],
          },
        });
        ui.flush();
        const jumps = el.querySelectorAll<HTMLButtonElement>('button[data-spectacle]');
        expect(jumps).toHaveLength(2);
        for (const jump of jumps) {
          expect(jump.offsetWidth).toBeGreaterThanOrEqual(44);
          expect(jump.offsetHeight).toBeGreaterThanOrEqual(44);
        }
        expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
        jumps[1]?.click();
        expect(api.callsOf('setTimeOfDay')).toEqual([[0.79]]);
      } finally {
        pointer.mockRestore();
        await page.viewport(1280, 720);
      }
    },
  );

  it('renders scheme-native spectacle jump buttons inline, updates in place, and jumps time of day (#176)', () => {
    const { panel, api, ui } = mountFake();
    const el = panel('time');
    parts(el).toggle.click();
    const group = el.querySelector<HTMLElement>('.aw-time-spectacles');
    expect(group?.hidden).toBe(true);

    const baseRing = fakeState().ring;
    const baseHeight = el.getBoundingClientRect().height;
    ui.update({
      ring: {
        ...baseRing,
        spectacles: [
          { kind: 'dawn', label: 'Dawn', dayFraction: 0.21, leadS: 20 },
          { kind: 'dusk', label: 'Dusk', dayFraction: 0.72, leadS: 20 },
          { kind: 'eclipse', label: 'Eclipse', dayFraction: 0.79, leadS: 20 },
        ],
      },
    });
    ui.flush();
    expect(group?.hidden).toBe(false);
    const btns = [...el.querySelectorAll<HTMLButtonElement>('button[data-spectacle]')].filter(
      (b) => !b.hidden,
    );
    expect(btns.map((b) => b.textContent)).toEqual(['Dawn', 'Dusk', 'Eclipse']);
    for (const b of btns) {
      const r = b.getBoundingClientRect();
      expect(r.width).toBeGreaterThanOrEqual(24);
      expect(r.height).toBeGreaterThanOrEqual(24);
    }
    // Inline on the Pause row: no extra vertical height on desktop.
    expect(el.getBoundingClientRect().height).toBeLessThanOrEqual(baseHeight + 2);

    btns[2]?.click();
    ui.flush();
    expect(api.callsOf('setTimeOfDay')).toEqual([[0.79]]);
    expect(parts(el).day.value).toBe('0.79');

    // Switching ring reuses existing DOM button nodes and updates label/target in place.
    const firstNode = btns[0];
    ui.update({
      ring: {
        ...baseRing,
        name: 'vavri',
        spectacles: [
          { kind: 'dawn', label: 'Dawn', dayFraction: 0.24, leadS: 20 },
          { kind: 'dusk', label: 'Dusk', dayFraction: 0.74, leadS: 20 },
          { kind: 'eclipse', label: 'Archlight', dayFraction: 0.76, leadS: 20 },
        ],
      },
    });
    ui.flush();
    const updated = [...el.querySelectorAll<HTMLButtonElement>('button[data-spectacle]')].filter(
      (b) => !b.hidden,
    );
    expect(updated[0]).toBe(firstNode);
    expect(updated[2]?.textContent).toBe('Archlight');
    updated[2]?.click();
    expect(api.callsOf('setTimeOfDay')).toEqual([[0.79], [0.76]]);

    // Clearing spectacles hides the group again.
    ui.update({ ring: { ...baseRing, spectacles: [] } });
    ui.flush();
    expect(group?.hidden).toBe(true);
    expect(group?.style.display).toBe('none');
  });
});
