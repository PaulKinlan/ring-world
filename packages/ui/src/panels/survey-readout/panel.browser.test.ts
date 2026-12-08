import { featureName } from '@arcward/address';
import { CIRC_QUANTUM_M } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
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

  it('shows feature name, kind, "New" badge until in atlas, and sends setWaypoint via Mark click or M', () => {
    const setWaypoint = vi.fn();
    const ref = { i: 3, j: -1, id: 12 };
    const featurePos = { ts0: 20, s: 8, u: -40, h: 112 };
    const C = CIRC_QUANTUM_M * 4;
    const { ui, panel } = mountFake({
      explore: true,
      setWaypoint,
      readViewSnapshot: (out) => {
        out.ts0 = 10;
        out.s = 0;
        out.u = 0;
        out.h = 2;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = Math.PI / 2;
        return true;
      },
      initial: {
        ring: {
          name: 'brightwater',
          ringClass: 'class-b',
          radiusM: C / (Math.PI * 2),
          circumferenceM: C,
          widthM: 50_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'brightwater', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: { ringKey: '1-dev:class-b:1', entries: [], waypoints: [], sectorsVisited: 1 },
      },
    });
    const el = panel('survey-readout');
    const expectedName = featureName('vista', 99);

    ui.update({
      survey: {
        kind: 'ground',
        sector: 'tavu-mirel',
        material: 3,
        distanceM: 200,
        feature: { ref, kind: 'vista', nameSeed: 99, discovered: false },
      },
    });
    ui.flush();
    expect(el.querySelector('.aw-survey-feature-name')?.textContent).toBe(expectedName);
    expect(el.querySelector('.aw-survey-feature-kind')?.textContent).toBe('Vista');
    expect(el.querySelector<HTMLElement>('.aw-survey-new')?.hidden).toBe(false);

    // Clicking Mark on a snapped feature passes the generated name and feature ref.
    const markBtn = el.querySelector<HTMLButtonElement>('.aw-mark-btn');
    expect(markBtn).not.toBeNull();
    markBtn?.click();
    expect(setWaypoint).toHaveBeenCalledTimes(1);
    expect(setWaypoint.mock.calls[0]?.[0]).toMatchObject({ label: expectedName, feature: ref });

    // Companion atlas snapshot arriving in the same batch keeps "New" visible for the initial
    // survey (since sim-atlas sends discovered = !outcome.isNew) while Mark uses the entry's exact pos.
    ui.update({
      atlas: {
        ringKey: '1-dev:class-b:1',
        entries: [
          { ref, kind: 'vista', nameSeed: 99, pos: featurePos, atMs: 1000, how: 'surveyed' },
        ],
        waypoints: [],
        sectorsVisited: 1,
      },
    });
    ui.flush();
    expect(el.querySelector<HTMLElement>('.aw-survey-new')?.hidden).toBe(false);

    // A subsequent survey of the already-discovered feature hides the "New" badge.
    ui.update({
      survey: {
        kind: 'ground',
        sector: 'tavu-mirel',
        material: 3,
        distanceM: 200,
        feature: { ref, kind: 'vista', nameSeed: 99, discovered: true },
      },
    });
    ui.flush();
    expect(el.querySelector<HTMLElement>('.aw-survey-new')?.hidden).toBe(true);

    // Pressing M outside typing inputs triggers Mark without invoking ring-picker.
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyM', bubbles: true, cancelable: true }),
    );
    expect(setWaypoint).toHaveBeenCalledTimes(2);
    expect(setWaypoint.mock.calls[1]?.[0]).toEqual({
      pos: featurePos,
      label: expectedName,
      feature: ref,
    });

    // Bare ground hit shows no feature header and marks the estimated beam position.
    ui.update({
      survey: { kind: 'ground', sector: 'kela-vorn', material: 2, distanceM: 128 },
    });
    ui.flush();
    expect(el.querySelector<HTMLElement>('.aw-survey-feature')?.hidden).toBe(true);
    el.querySelector<HTMLButtonElement>('.aw-mark-btn')?.click();
    expect(setWaypoint).toHaveBeenCalledTimes(3);
    expect(setWaypoint.mock.calls[2]?.[0]).toEqual({
      pos: { ts0: 12, s: 0, u: 0, h: 2 },
      label: 'kela-vorn',
    });

    // Open sky hides the Mark button.
    ui.update({ survey: { kind: 'sky' } });
    ui.flush();
    expect(el.querySelector('.aw-mark-btn')).toBeNull();
  });
});
