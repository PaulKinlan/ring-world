import { spinSpeedForGravity } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountFake, slide } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import { hydrateSpinUi } from './spin-ui.ts';
import { TOUR_STORAGE_KEY } from './tour.ts';

afterEach(() => {
  try {
    sessionStorage.removeItem(TOUR_STORAGE_KEY);
  } catch {
    // ignore
  }
});

describe('ring-picker', () => {
  it('lists the presets it is given and shows the ring facts without duplicating Class', () => {
    const { panel } = mountFake();
    const el = panel('ring-picker');
    const select = el.querySelector('select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['class-a', 'class-b', 'class-c']);
    expect(select.value).toBe('class-b');
    expect(el.querySelector('.aw-title')?.textContent).toBe('brightwater');
    const labels = [...el.querySelectorAll('dt')].map((d) => d.textContent);
    expect(labels).toEqual(['Radius', 'Width', 'Day', 'Gravity']);
    const facts = [...el.querySelectorAll('dd')].map((d) => d.textContent);
    expect(facts).toEqual(['95.3 million km', '1.6 million km', '30 h', '0.99 g']);
  });

  it('loads the same ring with the chosen class, keeping flags', () => {
    const { panel, api } = mountFake();
    const select = panel('ring-picker').querySelector('select') as HTMLSelectElement;
    select.value = 'class-c';
    select.dispatchEvent(new Event('change'));
    expect(api.callsOf('navigate')).toEqual([['/r/brightwater?class=class-c&flags=hud']]);
  });

  it('starts a new world with a random name', () => {
    const { panel, api } = mountFake();
    const button = [...panel('ring-picker').querySelectorAll('button')].find(
      (b) => b.textContent === 'New world',
    );
    button?.click();
    const [[path]] = api.callsOf('navigate') as [[string]];
    expect(path).toMatch(/^\/r\/[a-z-]+\?flags=hud$/);
    expect(path).not.toContain('brightwater');
  });

  it('shows a class that is not a preset, and follows ring changes', () => {
    const { panel, ui } = mountFake();
    const base = fakeState().ring;
    ui.update({ ring: { ...base, name: 'elsewhere', ringClass: 'typed-in', gravityG: 0.5 } });
    ui.flush();
    const el = panel('ring-picker');
    expect((el.querySelector('select') as HTMLSelectElement).value).toBe('typed-in');
    expect(el.querySelector('.aw-title')?.textContent).toBe('elsewhere');
    const facts = [...el.querySelectorAll('dd')].map((d) => d.textContent);
    expect(facts[3]).toBe('0.5 g');
  });

  it('shows spin controls only while the host reports a spin, and sends the choice back', async () => {
    const { panel } = mountFake();
    const box = panel('ring-picker').querySelector('[data-role="spin-box"]') as HTMLElement;
    expect(box.hidden).toBe(true);
    expect(box.childElementCount).toBe(0);

    const radiusM = 3_259.5;
    const oneG = spinSpeedForGravity(radiusM, 1);
    const report = (spinMps: number, effectiveG: number) =>
      document.dispatchEvent(
        new CustomEvent('arcward:spin-state', {
          detail: {
            radiusM,
            circumferenceM: 20_480,
            nominalSpinMps: oneG,
            spinMps,
            effectiveG,
            hydrate: hydrateSpinUi,
          },
        }),
      );
    const sent: number[] = [];
    const onSet = (ev: Event) => {
      sent.push((ev as CustomEvent<{ spinMps: number }>).detail.spinMps);
    };
    document.addEventListener('arcward:set-spin', onSet);
    try {
      report(oneG, 0.99);
      await vi.waitFor(() => expect(box.querySelector('dl')).not.toBeNull());
      const facts = () => [...box.querySelectorAll('dd')].map((d) => d.textContent);
      const slider = box.querySelector('input') as HTMLInputElement;
      expect(box.hidden).toBe(false);
      expect(facts()).toEqual(['179 m/s', '0.524 rpm', '115 s', '0.99 g']);
      expect(Number(slider.value)).toBeCloseTo(1, 2);

      // While the slider moves, an older report from the world does not pull it back.
      slide(slider, 2);
      report(oneG, 0.99);
      expect(slider.value).toBe('2');
      slider.dispatchEvent(new Event('change', { bubbles: true }));

      const press = (label: string) =>
        [...box.querySelectorAll('button')].find((b) => b.textContent === label)?.click();
      press('0 g');
      report(0, 0);
      expect(facts()).toEqual(['0 m/s', '0 rpm', 'stopped', '0 g']);
      press('Reset');
      expect(sent).toEqual([spinSpeedForGravity(radiusM, 2), 0, oneG]);

      document.dispatchEvent(new CustomEvent('arcward:spin-state', { detail: null }));
      expect(box.hidden).toBe(true);
    } finally {
      document.removeEventListener('arcward:set-spin', onSet);
    }
  });

  it('starts collapsed on boot and expands cleanly to expose Habitat, Orrery, Tour, and ring details (#5224)', () => {
    const { panel } = mountFake();
    const el = panel('ring-picker');
    const toggle = el.querySelector<HTMLButtonElement>('button.aw-collapse');
    const body = el.querySelector<HTMLElement>('.aw-body');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(body?.hidden).toBe(true);
    expect(el.querySelector('.aw-head-summary')?.textContent).toBe('brightwater');
    // Habitat and Orrery stay tucked inside the expandable body rather than crowding the collapsed chip.
    expect(toggle?.closest('.aw-panel > *')?.querySelectorAll('button')).toHaveLength(1);
    toggle?.click();
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(body?.hidden).toBe(false);
    toggle?.click();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(body?.hidden).toBe(true);
  });

  it('toggles guided tour controls, steps presets cleanly, toggles Ground/Arch, and sets time bookmarks in-place', async () => {
    const { panel, api, ui } = mountFake({
      presets: [
        { id: 'great', name: 'Great' },
        { id: 'orbital', name: 'Orbital' },
        { id: 'tuned', name: 'Tuned' },
        { id: 'small', name: 'Small' },
        { id: 'bishop', name: 'Bishop' },
      ],
      initial: {
        ...fakeState(),
        ring: { ...fakeState().ring, ringClass: 'great' },
      },
    });
    const el = panel('ring-picker');
    const tourBtn = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Tour');
    const tourBar = el.querySelector<HTMLElement>('[data-tour="bar"]');
    expect(tourBtn).toBeDefined();
    expect(tourBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(tourBtn?.getAttribute('aria-controls')).toBe(tourBar?.id);
    expect(tourBar?.id).toBeTruthy();
    expect(tourBar?.hidden).toBe(true);

    tourBtn?.click();
    expect(tourBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(tourBar?.hidden).toBe(false);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-tour-step]')?.textContent).toBe('1/5 · Great · Ground'),
    );

    // Step forward from Great -> Orbital preserving tour=1 and current view/time.
    el.querySelector<HTMLButtonElement>('button[aria-label="Next preset"]')?.click();
    expect(api.callsOf('navigate').at(-1)).toEqual([
      '/r/brightwater?t=0.25&look=90,5&class=orbital&flags=hud&tour=1',
    ]);

    // Arch view button navigates with ?look=0,40 and keeps tour active.
    el.querySelector<HTMLButtonElement>('[data-tour-view="arch"]')?.click();
    expect(api.callsOf('navigate').at(-1)).toEqual([
      '/r/brightwater?t=0.25&look=0,40&class=great&flags=hud&tour=1',
    ]);

    // Time bookmark sets dayFraction in place without navigating.
    const navBefore = api.callsOf('navigate').length;
    el.querySelector<HTMLButtonElement>('[data-tour-time="dusk"]')?.click();
    expect(api.callsOf('navigate').length).toBe(navBefore);
    expect(api.callsOf('setTimeOfDay')).toEqual([[0.72]]);
    ui.flush();
    expect(el.querySelector('[data-tour-time="dusk"]')?.getAttribute('aria-pressed')).toBe('true');

    // Exit closes tour and clears stored state.
    el.querySelector<HTMLButtonElement>('button[aria-label="Exit guided tour"]')?.click();
    expect(tourBar?.hidden).toBe(true);
    expect(sessionStorage.getItem(TOUR_STORAGE_KEY)).toBeNull();
  });

  it('toggles the Pocket Orrery SVG diagram and updates sightline & phase in place (#177)', async () => {
    const { panel, ui } = mountFake();
    const el = panel('ring-picker');
    const btn = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Orrery');
    const box = el.querySelector<HTMLElement>('[data-orrery="panel"]');
    expect(btn?.getAttribute('aria-expanded')).toBe('false');
    expect(box?.hidden).toBe(true);
    expect(getComputedStyle(box as HTMLElement).display).toBe('none');

    btn?.click();
    expect(btn?.getAttribute('aria-expanded')).toBe('true');
    expect(box?.hidden).toBe(false);
    await vi.waitFor(() => expect(el.querySelector('[data-orrery="ray"]')).not.toBeNull());
    expect(getComputedStyle(box as HTMLElement).display).not.toBe('none');
    const summaryEl = el.querySelector<HTMLElement>('[data-orrery="summary"]');
    const ray = el.querySelector<SVGLineElement>('[data-orrery="ray"]');
    const phase = el.querySelector<SVGCircleElement>('[data-orrery="phase"]');

    // Update look upward at +45 deg (phi = 90 deg) and move clock to noon.
    const base = fakeState();
    ui.update({
      address: { ...base.address, look: [0, 45] },
      dayFraction: 0.5,
    });
    ui.flush();
    expect(summaryEl?.textContent).toContain('Arch +90°');
    expect(Number(ray?.getAttribute('x2'))).toBeCloseTo(92, 0);
    expect(Number(ray?.getAttribute('y2'))).toBeCloseTo(52, 0);
    const noonPhaseY = Number(phase?.getAttribute('cy'));

    ui.update({ dayFraction: 0 });
    ui.flush();
    const midnightPhaseY = Number(phase?.getAttribute('cy'));
    expect(noonPhaseY).not.toBeCloseTo(midnightPhaseY, 1);

    // Non-finite inputs must never leak "NaN" into SVG attributes (#697).
    ui.update({
      address: { ...base.address, look: [Number.NaN, Number.POSITIVE_INFINITY] },
      dayFraction: Number.NaN,
    });
    ui.flush();
    expect(Number.isFinite(Number(ray?.getAttribute('x2')))).toBe(true);
    expect(Number.isFinite(Number(ray?.getAttribute('y2')))).toBe(true);
    expect(Number.isFinite(Number(phase?.getAttribute('cx')))).toBe(true);
    expect(Number.isFinite(Number(phase?.getAttribute('cy')))).toBe(true);
    expect(Number.isFinite(Number(phase?.getAttribute('opacity')))).toBe(true);

    // Collapsing hides cleanly again.
    btn?.click();
    expect(btn?.getAttribute('aria-expanded')).toBe('false');
    expect(box?.hidden).toBe(true);
  });

  it('hides Keep view when switchPreset is omitted and falls back to navigate (#179)', () => {
    const { panel, api } = mountFake();
    const el = panel('ring-picker');
    const keepView = el.querySelector<HTMLInputElement>('input[data-role="keep-view"]');
    const row = el.querySelector<HTMLElement>('[data-role="keep-view-row"]');
    expect(keepView).not.toBeNull();
    expect(row?.hidden).toBe(true);

    const select = el.querySelector('select') as HTMLSelectElement;
    select.value = 'class-c';
    select.dispatchEvent(new Event('change'));
    expect(api.callsOf('navigate')).toEqual([['/r/brightwater?class=class-c&flags=hud']]);
  });

  it('defaults Keep view to checked when switchPreset is given and switches dropdown presets in place (#179)', () => {
    const switched: { ringClass: string; preserveView: boolean }[] = [];
    const { panel, api } = mountFake({
      switchPreset(ringClass, opts) {
        switched.push({ ringClass, preserveView: opts.preserveView });
      },
    });
    const el = panel('ring-picker');
    const row = el.querySelector<HTMLElement>('[data-role="keep-view-row"]');
    const keepView = el.querySelector<HTMLInputElement>('input[data-role="keep-view"]');
    expect(row?.hidden).toBe(false);
    expect(keepView?.checked).toBe(true);
    const label = el.querySelector<HTMLLabelElement>(`label[for="${keepView?.id}"]`);
    expect(label?.textContent?.trim()).toBe('Keep view');

    const select = el.querySelector('select') as HTMLSelectElement;
    select.value = 'class-c';
    select.dispatchEvent(new Event('change'));
    expect(switched).toEqual([{ ringClass: 'class-c', preserveView: true }]);
    expect(api.callsOf('navigate')).toEqual([]);

    // Unchecking Keep view performs a full page navigation on select change; rechecking restores live swap.
    keepView?.click();
    expect(keepView?.checked).toBe(false);
    select.value = 'class-a';
    select.dispatchEvent(new Event('change'));
    expect(switched).toHaveLength(1);
    expect(api.callsOf('navigate')).toEqual([['/r/brightwater?class=class-a&flags=hud']]);

    keepView?.click();
    expect(keepView?.checked).toBe(true);
    select.value = 'class-c';
    select.dispatchEvent(new Event('change'));
    expect(switched).toEqual([
      { ringClass: 'class-c', preserveView: true },
      { ringClass: 'class-c', preserveView: true },
    ]);

    // New world always navigates to a fresh ring rather than calling switchPreset.
    const newWorldBtn = [...el.querySelectorAll('button')].find(
      (b) => b.textContent === 'New world',
    );
    newWorldBtn?.click();
    expect(api.callsOf('navigate')).toHaveLength(2);
    expect(switched).toHaveLength(2);
  });
});
