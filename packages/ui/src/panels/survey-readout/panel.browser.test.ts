import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';

describe('survey-readout', () => {
  it('starts empty and hidden until a survey arrives', () => {
    const { panel } = mountFake();
    const el = panel('survey-readout');
    expect(el.childElementCount).toBe(0);
    expect(getComputedStyle(el).display).toBe('none');
  });

  it('displays ground, arch and sky survey hits with sensible units and clears on click', () => {
    const { ui, panel } = mountFake();
    const el = panel('survey-readout');

    ui.update({
      survey: { kind: 'ground', sector: 'tavu-mirel', material: 2, distanceM: 420 },
    });
    ui.flush();
    expect(el.childElementCount).toBe(1);
    expect(getComputedStyle(el).display).not.toBe('none');
    expect(el.textContent).toContain('tavu-mirel');
    expect(el.textContent).toContain('Ground');
    expect(el.textContent).toContain('Grass');
    expect(el.textContent).toContain('420 m');

    ui.update({
      survey: { kind: 'arch', sector: 'kela-vorn', material: 0, distanceM: 153_000_000_000 },
    });
    ui.flush();
    expect(el.textContent).toContain('kela-vorn');
    expect(el.textContent).toContain('Arch');
    expect(el.textContent).toContain('Water');
    expect(el.textContent).toContain('153 million km');

    ui.update({
      survey: {
        kind: 'ground',
        sector: 'tavu-mirel',
        material: 2,
        distanceM: 12,
        water: { kind: 'river', depthM: 2.4 },
      },
    });
    ui.flush();
    const depthTerm = [...el.querySelectorAll('dt')].find((d) => d.textContent === 'Depth');
    expect(depthTerm?.hidden).toBe(false);
    expect(depthTerm?.nextElementSibling?.textContent).toBe('2.4 m');
    expect(el.textContent).toContain('Water (river)');
    expect(el.querySelector('[role="status"]')?.textContent).toContain('depth 2.4 m');

    ui.update({ survey: { kind: 'sky' } });
    ui.flush();
    expect(depthTerm?.hidden).toBe(true);
    expect(el.textContent).toContain('Open sky');
    expect(el.textContent).toContain('Sky');

    // Clicking the clear button dismisses the readout and returns to the hidden empty state.
    const clear = el.querySelector<HTMLButtonElement>('button');
    expect(clear?.getAttribute('aria-label')).toBe('Clear survey readout');
    clear?.click();
    ui.flush();
    expect(el.childElementCount).toBe(0);
    expect(getComputedStyle(el).display).toBe('none');
  });
});
