import { encodeSector, featureName } from '@arcward/address';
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
    // Collapsible header starts collapsed with a concise summary until opened (#5224).
    const collapseBtn = el.querySelector<HTMLButtonElement>('button.aw-collapse');
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('.aw-head-summary')?.textContent).toBe('Open sky');
    collapseBtn?.click();
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('true');

    // Clicking the clear button dismisses the readout and returns to the hidden empty state.
    const clear = el.querySelector<HTMLButtonElement>('[aria-label="Clear survey readout"]');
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

    // Survey starts collapsed at rest; expanding reveals the Mark control.
    const collapseBtn = el.querySelector<HTMLButtonElement>('button.aw-collapse');
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('false');
    collapseBtn?.click();

    // Clicking Mark on a snapped feature passes the generated name and feature ref.
    const markBtn = el.querySelector<HTMLButtonElement>('.aw-mark-btn');
    expect(markBtn).not.toBeNull();
    markBtn?.focus();
    markBtn?.click();
    expect(document.activeElement).toBe(markBtn);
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

  it('shows ring bearing/elevation, scale hint, Copy link action with fallback, and selectable 3-pin delta (#211)', async () => {
    const sector = encodeSector(8, 2);
    const C = CIRC_QUANTUM_M * 4;
    const pose = { ts0: 10, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 };
    const copyText = vi.fn().mockResolvedValue(undefined);
    const { ui, panel } = mountFake({
      origin: 'https://arcward.app',
      copyText,
      readViewSnapshot: (out) => {
        out.ts0 = pose.ts0;
        out.s = pose.s;
        out.u = pose.u;
        out.h = pose.h;
        out.yaw = pose.yaw;
        out.pitch = pose.pitch;
        out.fovRad = Math.PI / 2;
        return true;
      },
      initial: {
        ring: {
          name: 'amber-hollow',
          ringClass: 'class-b',
          radiusM: C / (Math.PI * 2),
          circumferenceM: C,
          widthM: 50_000,
          dayLengthS: 43_200,
          gravityG: 0.74,
        },
        address: { ring: 'amber-hollow', sector, x: 1, y: 2, overrides: {}, flags: [] },
        dayFraction: 0.5,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
    });
    const el = panel('survey-readout');

    // Pin 1: 300 m spinward on flat ground → (s + 300 m, u = 0, h = 10 m).
    ui.update({ survey: { kind: 'ground', sector, material: 2, distanceM: 300 } });
    ui.flush();
    expect(el.querySelector('.aw-survey-bearing')?.textContent).toBe('000° Spinward · 0° level');
    expect(el.querySelector<HTMLElement>('.aw-survey-scale')?.hidden).toBe(true);
    expect(el.querySelector<HTMLElement>('.aw-survey-history')?.hidden).toBe(true);

    const copyBtn = el.querySelector<HTMLButtonElement>('.aw-copy-point-btn');
    copyBtn?.click();
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(copyText).toHaveBeenCalledWith(`https://arcward.app/r/amber-hollow/${sector}/1.3,2`);

    // Pin 2: 300 m spinward, pitched +45°? Use exact 500 m along +u at +90° rimward, elevated +40 m.
    pose.h = 50;
    pose.yaw = Math.PI / 2;
    ui.update({ survey: { kind: 'ground', sector, material: 3, distanceM: 400 } });
    ui.flush();
    expect(el.querySelector('.aw-survey-bearing')?.textContent).toBe(
      '090° Rimward (+u) · 0° level',
    );
    expect(el.querySelector<HTMLElement>('.aw-survey-history')?.hidden).toBe(false);
    // Relative to Pin 1 (ds = -300 m, du = +400 m → span = 500 m, Δh = +40 m).
    expect(el.querySelector('.aw-survey-delta')?.textContent).toBe('Span: 500 m · Δh: +40 m');

    // Pin 3: distant arch hit pitched +42° shows Earth/tube scale hint and caps pin list at 3.
    pose.yaw = 0;
    pose.pitch = (42 * Math.PI) / 180;
    ui.update({ survey: { kind: 'arch', sector, material: 0, distanceM: 24_600_000 } });
    ui.flush();
    expect(el.querySelector('.aw-survey-bearing')?.textContent).toBe(
      '000° Spinward · +42° up-arch',
    );
    expect(el.querySelector('.aw-survey-scale')?.textContent).toBe(
      '~1.9× Earth diameter · ~41 min by tube',
    );
    const visiblePins = [...el.querySelectorAll<HTMLLIElement>('.aw-survey-pin')].filter(
      (li) => !li.hidden,
    );
    expect(visiblePins).toHaveLength(3);

    // Selecting the 3rd pin toggles comparison anchor aria-pressed.
    const pinBtns = el.querySelectorAll<HTMLButtonElement>('.aw-survey-pin-btn');
    expect(pinBtns[0]?.getAttribute('aria-pressed')).toBe('true');
    pinBtns[1]?.click();
    expect(pinBtns[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(pinBtns[0]?.getAttribute('aria-pressed')).toBe('false');

    // Clipboard rejection reveals the readonly selectable link fallback box.
    copyText.mockRejectedValueOnce(new Error('denied'));
    copyBtn?.click();
    const field = el.querySelector<HTMLInputElement>('.aw-survey-link');
    await vi.waitFor(() => expect(field?.hidden).toBe(false));
    expect(field?.value).toContain(`https://arcward.app/r/amber-hollow/${sector}`);

    // Switching rings clears pin history and hides the copy fallback input.
    ui.update({
      ring: {
        name: 'other-ring',
        ringClass: 'class-b',
        radiusM: C / (Math.PI * 2),
        circumferenceM: C,
        widthM: 50_000,
        dayLengthS: 43_200,
        gravityG: 0.74,
      },
      address: { ring: 'other-ring', overrides: {}, flags: [] },
      survey: { kind: 'ground', sector, material: 2, distanceM: 100 },
    });
    ui.flush();
    expect(el.querySelector<HTMLElement>('.aw-survey-history')?.hidden).toBe(true);
    expect(field?.hidden).toBe(true);
  });

  it('shows bearing, Copy link coordinates, and same-vantage delta from state.address when readViewSnapshot is omitted', async () => {
    const sector = encodeSector(4, -1);
    const copyText = vi.fn().mockResolvedValue(undefined);
    const { ui, panel } = mountFake({
      origin: 'https://arcward.app',
      copyText,
      initial: {
        ring: {
          name: 'amber-hollow',
          ringClass: 'class-b',
          radiusM: 347_000_000,
          widthM: 14_400_000,
          dayLengthS: 43_200,
          gravityG: 0.74,
        },
        address: {
          ring: 'amber-hollow',
          sector,
          x: 1,
          y: 2,
          look: [0, 42],
          overrides: {},
          flags: [],
        },
        dayFraction: 0.45,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
    });
    const el = panel('survey-readout');

    // Arch hit without readViewSnapshot displays bearing from state.address.look.
    ui.update({ survey: { kind: 'arch', sector, material: 2, distanceM: 465_000_000 } });
    ui.flush();
    expect(el.querySelector('.aw-survey-bearing')?.textContent).toBe(
      '000° Spinward · +42° up-arch',
    );

    // Two ground hits from the same vantage compute exact <x>,<y> link and Span + Δh.
    ui.update({
      address: {
        ring: 'amber-hollow',
        sector,
        x: 1,
        y: 2,
        look: [0, 0],
        overrides: {},
        flags: [],
      },
      survey: { kind: 'ground', sector, material: 2, distanceM: 300 },
    });
    ui.flush();
    el.querySelector<HTMLButtonElement>('.aw-copy-point-btn')?.click();
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(copyText).toHaveBeenCalledWith(`https://arcward.app/r/amber-hollow/${sector}/1.3,2`);

    ui.update({
      address: {
        ring: 'amber-hollow',
        sector,
        x: 1,
        y: 2,
        look: [90, 30],
        overrides: {},
        flags: [],
      },
      survey: { kind: 'ground', sector, material: 3, distanceM: 200 },
    });
    ui.flush();
    expect(el.querySelector('.aw-survey-bearing')?.textContent).toBe('090° Rimward (+u) · +30° up');
    expect(el.querySelector('.aw-survey-delta')?.textContent).toContain('Δh: +100 m');
  });

  it('displays artificial-light segment faults and invokes repairArtificialSegment on click (#264)', () => {
    const repairArtificialSegment = vi.fn();
    const { ui, panel, root } = mountFake({ repairArtificialSegment });
    const el = panel('survey-readout');

    ui.update({
      survey: {
        kind: 'sky',
        distanceM: 120_000_000,
        artificial: {
          segmentIndex: 6,
          segmentNumber: 7,
          fault: 'dead',
          health: 0.1,
          conditionPct: 25,
          offAxisM: 120,
          repaired: false,
        },
      },
    });
    ui.flush();

    expect(el.textContent).toContain('Relay Segment 7/24');
    expect(el.textContent).toContain('Light Spine');
    expect(el.textContent).toContain('Dead Segment · 25% ring');

    const repairBtn = el.querySelector<HTMLButtonElement>('.aw-repair-btn');
    expect(repairBtn).not.toBeNull();
    expect(repairBtn?.hidden).toBe(false);
    repairBtn?.click();
    ui.flush();

    expect(repairArtificialSegment).toHaveBeenCalledTimes(1);
    expect(repairArtificialSegment).toHaveBeenCalledWith(6);
    expect(root.textContent).toContain('Restored Relay Segment #7');
    expect(repairBtn?.hidden).toBe(true);
    expect(el.textContent).toContain('Nominal (Repaired) · 25% ring');
  });

  it('ignores async point-link clipboard rejection after destroy and KeyM inside open dialogs (#717)', async () => {
    const sector = encodeSector(2, 1);
    const setWaypoint = vi.fn();
    let rejectCopy!: (err: Error) => void;
    const { ui, panel, root } = mountFake({
      explore: true,
      origin: 'https://arcward.app',
      setWaypoint,
      getSurveyHitPos: () => ({ ts0: 2, s: 10, u: 5, h: 1 }),
      copyText: () =>
        new Promise<void>((_resolve, reject) => {
          rejectCopy = reject;
        }),
    });
    const el = panel('survey-readout');
    ui.update({ survey: { kind: 'ground', sector, material: 1, distanceM: 50 } });
    ui.flush();

    const dialog = document.createElement('dialog');
    root.append(dialog);
    dialog.showModal();
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', bubbles: true }));
    expect(setWaypoint).not.toHaveBeenCalled();
    dialog.close();
    dialog.remove();

    el.querySelector<HTMLButtonElement>('.aw-copy-point-btn')?.click();
    ui.destroy();
    ui.update({ survey: { kind: 'sky' } });
    ui.flush();
    rejectCopy(new Error('denied'));
    await new Promise((r) => setTimeout(r, 0));

    expect(el.querySelector<HTMLInputElement>('.aw-survey-link')?.hidden).toBe(true);
  });
});
