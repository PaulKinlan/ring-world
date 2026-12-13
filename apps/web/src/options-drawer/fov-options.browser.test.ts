// Real-Chromium tests for the Field of View row in the default Options dialog (#5896).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attachFovOptions, FOV_OPTIONS_ROW_ATTR } from './fov-options.ts';
import { CAMERA_FOV_CHANGE_EVENT, OPTIONS_STORAGE_KEY } from './storage.ts';

/** A dialog shaped like `@arcward/ui` Options: grid, Controls section, Look Sensitivity row. */
function addDefaultOptionsDialog(): HTMLDialogElement {
  const dialog = document.createElement('dialog');
  dialog.className = 'aw-opt-dialog';
  const grid = document.createElement('div');
  grid.className = 'aw-opt-grid';
  const controls = document.createElement('section');
  controls.setAttribute('data-opt-section', 'controls');
  const mode = document.createElement('div');
  mode.className = 'aw-opt-row';
  mode.textContent = 'Movement Mode';
  const sens = document.createElement('div');
  sens.className = 'aw-opt-slider-row';
  sens.textContent = 'Look Sensitivity';
  const invert = document.createElement('div');
  invert.className = 'aw-opt-row';
  invert.textContent = 'Invert Look Y';
  controls.append(mode, sens, invert);
  grid.appendChild(controls);
  dialog.appendChild(grid);
  document.body.appendChild(dialog);
  return dialog;
}

function slider(dialog: Element): HTMLInputElement {
  const el = dialog.querySelector<HTMLInputElement>(
    `[${FOV_OPTIONS_ROW_ATTR}] input[type="range"]`,
  );
  if (!el) throw new Error('no FOV slider');
  return el;
}

describe('Field of View in the default Options (#5896)', () => {
  let stop: (() => void) | undefined;
  const dialogs: Element[] = [];

  beforeEach(() => {
    window.localStorage.removeItem(OPTIONS_STORAGE_KEY);
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    for (const d of dialogs.splice(0)) d.remove();
    window.localStorage.removeItem(OPTIONS_STORAGE_KEY);
  });

  it('adds one slider right after Look Sensitivity, 50-110° in whole steps, default 80°', () => {
    const dialog = addDefaultOptionsDialog();
    dialogs.push(dialog);
    stop = attachFovOptions({ app: null });
    const rows = dialog.querySelectorAll(`[${FOV_OPTIONS_ROW_ATTR}]`);
    expect(rows.length).toBe(1);
    const sens = Array.from(dialog.querySelectorAll('.aw-opt-slider-row')).find(
      (el) => el.textContent === 'Look Sensitivity',
    );
    expect(sens?.nextElementSibling).toBe(rows[0]);
    const input = slider(dialog);
    expect([input.min, input.max, input.step, input.value]).toEqual(['50', '110', '1', '80']);
    const label = dialog.querySelector<HTMLLabelElement>(`[${FOV_OPTIONS_ROW_ATTR}] label`);
    expect(label?.htmlFor).toBe(input.id);
    expect(label?.textContent).toBe('Field of View');
    expect(dialog.querySelector<HTMLButtonElement>('[data-opt-fov-reset]')?.disabled).toBe(true);
  });

  it('changes call app.setFov, save fovDeg without dropping other keys, and announce the change', () => {
    window.localStorage.setItem(
      OPTIONS_STORAGE_KEY,
      JSON.stringify({ quality: 'low', uiScale: 1.25, customBindings: { jump: ['KeyJ'] } }),
    );
    const dialog = addDefaultOptionsDialog();
    dialogs.push(dialog);
    const calls: number[] = [];
    const heard: number[] = [];
    const onHeard = (ev: Event) =>
      heard.push((ev as CustomEvent<{ fovDeg: number }>).detail.fovDeg);
    document.addEventListener(CAMERA_FOV_CHANGE_EVENT, onHeard);
    stop = attachFovOptions({ app: { setFov: (d) => calls.push(d) } });
    const input = slider(dialog);
    input.value = '97';
    input.dispatchEvent(new Event('input'));
    document.removeEventListener(CAMERA_FOV_CHANGE_EVENT, onHeard);

    expect(calls).toEqual([97]);
    expect(heard).toEqual([97]);
    const saved = JSON.parse(window.localStorage.getItem(OPTIONS_STORAGE_KEY) ?? '{}');
    expect(saved.fovDeg).toBe(97);
    expect(saved.quality).toBe('low');
    expect(saved.uiScale).toBe(1.25);
    expect(saved.customBindings).toEqual({ jump: ['KeyJ'] });
    expect(dialog.querySelector('[data-opt-fov-value]')?.textContent).toBe('97°');

    const reset = dialog.querySelector<HTMLButtonElement>('[data-opt-fov-reset]');
    expect(reset?.disabled).toBe(false);
    reset?.click();
    expect(calls).toEqual([97, 80]);
    expect(input.value).toBe('80');
    expect(JSON.parse(window.localStorage.getItem(OPTIONS_STORAGE_KEY) ?? '{}').fovDeg).toBe(80);
  });

  it('reads a value saved by the options drawer and follows later changes from it', () => {
    window.localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify({ version: 1, fovDeg: 64 }));
    const dialog = addDefaultOptionsDialog();
    dialogs.push(dialog);
    stop = attachFovOptions({ app: null });
    expect(slider(dialog).value).toBe('64');
    document.dispatchEvent(new CustomEvent(CAMERA_FOV_CHANGE_EVENT, { detail: { fovDeg: 102 } }));
    expect(slider(dialog).value).toBe('102');
  });

  it('mounts in dialogs added later, skips ones that already have a FOV slider, and stops cleanly', async () => {
    stop = attachFovOptions({ app: null });
    const drawer = document.createElement('dialog');
    drawer.className = 'aw-opt-dialog';
    drawer.id = 'aw-options-drawer-dialog';
    document.body.appendChild(drawer);
    dialogs.push(drawer);
    const withOwn = document.createElement('dialog');
    withOwn.className = 'aw-opt-dialog';
    const own = document.createElement('input');
    own.setAttribute('data-opt-slider', 'fovDeg');
    withOwn.appendChild(own);
    document.body.appendChild(withOwn);
    dialogs.push(withOwn);
    const bare = document.createElement('dialog');
    bare.className = 'aw-opt-dialog';
    const bareGrid = document.createElement('div');
    bareGrid.className = 'aw-opt-grid';
    bare.appendChild(bareGrid);
    document.body.appendChild(bare);
    dialogs.push(bare);
    const later = addDefaultOptionsDialog();
    dialogs.push(later);
    await new Promise((r) => setTimeout(r, 0));

    expect(drawer.querySelector(`[${FOV_OPTIONS_ROW_ATTR}]`)).toBeNull();
    expect(withOwn.querySelector(`[${FOV_OPTIONS_ROW_ATTR}]`)).toBeNull();
    expect(later.querySelectorAll(`[${FOV_OPTIONS_ROW_ATTR}]`).length).toBe(1);
    // A filled dialog with no Controls section gets its own Camera section, inside its grid.
    expect(bareGrid.querySelector('section[data-opt-section="camera"]')).not.toBeNull();
    expect(bare.querySelectorAll(`[${FOV_OPTIONS_ROW_ATTR}]`).length).toBe(1);

    stop();
    stop = undefined;
    expect(document.querySelector(`[${FOV_OPTIONS_ROW_ATTR}]`)).toBeNull();
    expect(bare.querySelector('section[data-opt-section="camera"]')).toBeNull();
  });

  it('waits for a lazily filled Options dialog, then mounts after Look Sensitivity (empty shell first)', async () => {
    // `@arcward/ui` boots `<dialog class="aw-opt-dialog" hidden>` empty and fills it on first open.
    const shell = document.createElement('dialog');
    shell.className = 'aw-opt-dialog';
    shell.hidden = true;
    document.body.appendChild(shell);
    dialogs.push(shell);
    stop = attachFovOptions({ app: null });
    expect(shell.childElementCount).toBe(0);

    const filled = addDefaultOptionsDialog();
    const grid = filled.querySelector('.aw-opt-grid');
    filled.remove();
    if (grid) shell.appendChild(grid);
    await new Promise((r) => setTimeout(r, 0));

    expect(shell.querySelector('section[data-opt-section="camera"]')).toBeNull();
    const rows = shell.querySelectorAll(`[${FOV_OPTIONS_ROW_ATTR}]`);
    expect(rows.length).toBe(1);
    expect(rows[0]?.parentElement?.getAttribute('data-opt-section')).toBe('controls');
    expect(rows[0]?.previousElementSibling?.textContent).toBe('Look Sensitivity');

    // A re-render that replaces the grid gets the row back.
    shell.replaceChildren();
    const again = addDefaultOptionsDialog();
    const grid2 = again.querySelector('.aw-opt-grid');
    again.remove();
    if (grid2) shell.appendChild(grid2);
    await new Promise((r) => setTimeout(r, 0));
    expect(shell.querySelectorAll(`[${FOV_OPTIONS_ROW_ATTR}]`).length).toBe(1);
  });
});
