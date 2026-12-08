import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';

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

  it('collapses and expands cleanly with a compact header summary', () => {
    const { panel } = mountFake();
    const el = panel('ring-picker');
    const toggle = el.querySelector<HTMLButtonElement>('button.aw-collapse');
    const body = el.querySelector<HTMLElement>('.aw-body');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(body?.hidden).toBe(false);
    toggle?.click();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(body?.hidden).toBe(true);
    expect(el.querySelector('.aw-head-summary')?.textContent).toBe('brightwater');
    toggle?.click();
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(body?.hidden).toBe(false);
  });
});
