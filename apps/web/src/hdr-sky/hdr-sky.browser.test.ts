// web-hdr-sky (#4894): the Options row in a real page, and the in-game test pattern on a
// real canvas.
import { afterEach, describe, expect, it } from 'vitest';
import { HDR_SKY_ROW_ID, type HdrSkyRowState, mountHdrSkyRow } from './options-row.ts';
import { DEFAULT_HDR_SKY_SETTINGS, type HdrSkySettings } from './settings.ts';
import { HDR_TEST_PATTERN_ID, mountHdrTestPattern } from './test-pattern.ts';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function drawerDialog(): HTMLDialogElement {
  const dialog = document.createElement('dialog');
  dialog.className = 'aw-opt-dialog';
  const first = document.createElement('section');
  first.className = 'aw-opt-section';
  const list = document.createElement('div');
  list.className = 'aw-opt-list-wrap';
  dialog.append(first, list);
  cleanups.push(() => dialog.remove());
  return dialog;
}

const state = (over: Partial<HdrSkyRowState> = {}): HdrSkyRowState => ({
  settings: DEFAULT_HDR_SKY_SETTINGS,
  screenIsHdr: true,
  active: true,
  qualityAllows: true,
  ...over,
});

describe('HDR sky row in Options', () => {
  it('joins the drawer after its last section and reports choices', () => {
    const dialog = drawerDialog();
    document.body.appendChild(dialog);
    const changes: Array<Partial<HdrSkySettings>> = [];
    const row = mountHdrSkyRow(document, state(), (c) => changes.push(c));
    cleanups.push(() => row.stop());

    const section = document.getElementById(HDR_SKY_ROW_ID) as HTMLElement;
    expect(section.parentElement).toBe(dialog);
    expect(section.previousElementSibling?.className).toBe('aw-opt-section');
    expect(section.nextElementSibling?.className).toBe('aw-opt-list-wrap');

    const auto = section.querySelector('[data-hdr-mode="auto"]') as HTMLButtonElement;
    const off = section.querySelector('[data-hdr-mode="off"]') as HTMLButtonElement;
    const slider = section.querySelector('input[type="range"]') as HTMLInputElement;
    expect(auto.getAttribute('aria-pressed')).toBe('true');
    expect(off.getAttribute('aria-pressed')).toBe('false');
    expect([slider.min, slider.max, slider.value]).toEqual(['1', '4', '2.5']);
    expect(section.textContent).toContain('2.5x');

    off.click();
    slider.value = '3.3';
    slider.dispatchEvent(new Event('input'));
    expect(changes).toEqual([{ mode: 'off' }, { strength: 3.3 }]);

    row.update(state({ settings: { mode: 'off', strength: 3.3 }, active: false }));
    expect(off.getAttribute('aria-pressed')).toBe('true');
    expect(slider.disabled).toBe(true);
    expect(section.querySelector('[role="status"]')?.textContent).toMatch(/^Off/);

    row.stop();
    expect(document.getElementById(HDR_SKY_ROW_ID)).toBeNull();
  });

  it('waits for a drawer that is mounted later', async () => {
    const row = mountHdrSkyRow(document, state(), () => {});
    cleanups.push(() => row.stop());
    expect(document.getElementById(HDR_SKY_ROW_ID)).toBeNull();
    document.body.appendChild(drawerDialog());
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById(HDR_SKY_ROW_ID)).not.toBeNull();
  });
});

describe('in-game HDR test pattern', () => {
  it('draws, switches range and cleans up with no GPU error', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const handle = mountHdrTestPattern(document);
    cleanups.push(() => handle.stop());
    await handle.ready;
    const root = document.getElementById(HDR_TEST_PATTERN_ID) as HTMLElement;
    const status = root.querySelector('[role="status"]') as HTMLElement;
    const frames = async (n = 3) => {
      for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
    };
    await frames();
    expect(['standard', 'extended']).toContain(handle.effective);
    console.log(`[hdr] in-game test pattern starts ${handle.effective}`);
    expect(status.textContent).toContain('Asked for: extended');

    (root.querySelector('[data-range="standard"]') as HTMLButtonElement).click();
    await frames();
    expect(handle.effective).toBe('standard');
    expect(status.textContent).toContain('Canvas is: standard');
    expect(status.textContent).not.toMatch(/WebGPU is not available|error/i);

    handle.stop();
    expect(document.getElementById(HDR_TEST_PATTERN_ID)).toBeNull();
  });
});
