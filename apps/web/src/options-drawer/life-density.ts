import { type LowStartQualityOptions, startsOnLowQuality } from '../skeleton/low-start.ts';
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
  requested: ReadonlySet<string>,
  opts: LowStartQualityOptions,
): () => void {
  const low = startsOnLowQuality(search, requested, undefined, opts);
  const send = (mode: LifeDensityMode) =>
    worker.postMessage({ __arcwardLifeDensity: resolveEffectiveLifeDensity(mode, low, search) });
  send(readLifeDensityPreference());
  subscribers.add(send);
  return () => subscribers.delete(send);
}

/** Reuse drawer button tokens including contrast, focus and coarse pointer
 * variants. Roving tabindex keeps the whole group one keyboard stop. */
export function renderLifeDensityControl(
  doc: Document,
  parent: HTMLElement,
  prefs: OptionsPreferences,
  onChange: (mode: LifeDensityMode) => void,
): () => void {
  const group = doc.createElement('div');
  group.className = 'aw-opt-quick-row';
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
      button.textContent = `${checked ? '●' : '○'} ${['Minimal', 'Serene', 'Rich'][i]}`;
    });
    if (notify) {
      onChange(mode);
      for (const send of subscribers) send(mode);
    }
  }
  modes.forEach((mode, i) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.id = `life-density-${mode}`;
    button.className = 'aw-opt-btn';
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
  select(prefs.lifeDensity ?? 'serene', false);
  parent.appendChild(group);
  return () => select('serene', true);
}
