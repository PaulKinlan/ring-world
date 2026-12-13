import {
  loadOptionsPreferences,
  type OptionsPreferences,
  saveOptionsPreferences,
} from './preferences.ts';

const modes = ['minimal', 'serene', 'rich'] as const;
export type LifeDensityMode = (typeof modes)[number];
type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function readLifeDensityPreference(
  storage?: Pick<Storage, 'getItem'> | null,
): LifeDensityMode {
  return loadOptionsPreferences(storage).lifeDensity ?? 'serene';
}

export function writeLifeDensityPreference(mode: LifeDensityMode, storage?: Store | null): boolean {
  return saveOptionsPreferences({ ...loadOptionsPreferences(storage), lifeDensity: mode }, storage);
}

export function resolveEffectiveLifeDensity(
  mode: LifeDensityMode,
  lowStart: boolean,
  search: string,
): LifeDensityMode {
  if (lowStart) return 'minimal';
  const override = new URLSearchParams(search).get('lifeDensity');
  return override === 'rich' || override === 'minimal' || override === 'serene' ? override : mode;
}

// The same lazy module serves the drawer and skeleton. No global cross-tab
// broadcast: a choice applies only to this page's worker and future boots.
const subscribers = new Set<(mode: LifeDensityMode) => void>();
export function connectLifeDensity(
  worker: Pick<Worker, 'postMessage'>,
  search: string,
  low: boolean,
): () => void {
  const send = (mode: LifeDensityMode) =>
    worker.postMessage({ __arcwardLifeDensity: resolveEffectiveLifeDensity(mode, low, search) });
  send(readLifeDensityPreference());
  subscribers.add(send);
  const detach = typeof document === 'undefined' ? undefined : attachCoreOptions(document);
  return () => {
    subscribers.delete(send);
    detach?.();
  };
}

/** Bare / hydrates the core Options grid on first open. The optional full
 * drawer has a separate World & Visuals section and shares this preference. */
function attachCoreOptions(doc: Document): () => void {
  const cleanup: Array<() => void> = [];
  const mount = () => {
    const grid = doc.querySelector<HTMLElement>('dialog.aw-opt-dialog[open] .aw-opt-grid');
    if (!grid || grid.querySelector('[data-life-density]')) return;
    const section = doc.createElement('section');
    section.className = 'aw-opt-section aw-opt-section-wide';
    section.dataset.lifeDensity = '';
    const heading = doc.createElement('h3');
    heading.className = 'aw-opt-section-title';
    heading.textContent = 'World & Visuals';
    section.appendChild(heading);
    const reset = renderLifeDensityControl(
      doc,
      section,
      loadOptionsPreferences(),
      cleanup,
      (mode) => writeLifeDensityPreference(mode),
      true,
    );
    const resetButton = grid.closest('dialog')?.querySelector('[data-opt-reset]');
    resetButton?.addEventListener('click', reset);
    cleanup.push(() => resetButton?.removeEventListener('click', reset));
    grid.appendChild(section);
    cleanup.push(() => section.remove());
  };
  mount();
  doc.addEventListener('toggle', mount, true);
  return () => {
    doc.removeEventListener('toggle', mount, true);
    for (const off of cleanup) off();
  };
}

/** Reuse drawer button tokens including contrast, focus and coarse pointer
 * variants. Roving tabindex keeps the whole group one keyboard stop. */
export function renderLifeDensityControl(
  doc: Document,
  parent: HTMLElement,
  prefs: OptionsPreferences,
  cleanup: Array<() => void>,
  onChange: (mode: LifeDensityMode, save: boolean) => void,
  core = false,
): () => void {
  const group = doc.createElement('div');
  group.className = core ? 'aw-opt-group' : 'aw-opt-quick-row';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Life Density');
  const label = doc.createElement('span');
  label.textContent = 'Life Density';
  group.appendChild(label);
  const buttons: HTMLButtonElement[] = [];
  function select(mode: LifeDensityMode, notify: boolean): void {
    buttons.forEach((button, i) => {
      const checked = modes[i] === mode;
      button.tabIndex = checked ? 0 : -1;
      button.setAttribute('aria-checked', String(checked));
      const name = ['Minimal', 'Serene', 'Rich'][i] ?? '';
      button.textContent = core ? name : `${checked ? '●' : '○'} ${name}`;
    });
    if (notify) {
      onChange(mode, true);
      for (const send of subscribers) if (send !== sync) send(mode);
    }
  }
  modes.forEach((mode, i) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.id = `${core ? 'core-' : ''}life-density-${mode}`;
    button.className = core ? 'aw-opt-chip' : 'aw-opt-btn';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-label', mode[0]?.toUpperCase() + mode.slice(1));
    button.setAttribute('data-aw-kind', 'choice');
    button.addEventListener('click', () => select(mode, true));
    button.addEventListener('keydown', (event) => {
      const delta =
        event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? -1
            : 0;
      if (!delta) return;
      event.preventDefault();
      const next = (i + delta + modes.length) % modes.length;
      select(modes[next] ?? 'serene', true);
      buttons[next]?.focus();
    });
    group.appendChild(button);
    buttons.push(button);
  });
  const sync = (mode: LifeDensityMode) => {
    select(mode, false);
    // The full drawer also holds an in-memory copy used by its other controls.
    if (!core) onChange(mode, false);
  };
  subscribers.add(sync);
  cleanup.push(() => subscribers.delete(sync));
  select(prefs.lifeDensity ?? 'serene', false);
  parent.appendChild(group);
  return () => select('serene', true);
}
