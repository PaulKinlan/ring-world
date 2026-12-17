import type { A11yPreferences } from '@arcward/ui';

type Preset = NonNullable<A11yPreferences['oneHandedPreset']>;

// Input and the settings flag load independently. Replay the normalized preference
// whichever attaches first, without making either lazy chunk import the other.
const active = new WeakMap<Document, Preset>();
const listeners = new WeakMap<Document, (preset: Preset) => void>();

export function applyKeyboardPreset(doc: Document, preset: Preset = 'standard'): void {
  if ((active.get(doc) ?? 'standard') === preset) return;
  if (preset === 'standard') active.delete(doc);
  else active.set(doc, preset);
  listeners.get(doc)?.(preset);
}

export function watchKeyboardPreset(doc: Document, update: (preset: Preset) => void): () => void {
  listeners.set(doc, update);
  update(active.get(doc) ?? 'standard');
  return () => {
    if (listeners.get(doc) === update) listeners.delete(doc);
  };
}
