import { type AudioBusCategory, DEFAULT_CATEGORY_GAINS } from '@arcward/audio';
import { type AudioA11yPreferences, DEFAULT_AUDIO_A11Y_PREFERENCES } from '../audio/a11y-bridge.ts';

export type SoundMixerChannelId = 'master' | 'music' | 'habitat' | 'movement' | 'weather';

type MixerBus = Exclude<AudioBusCategory, 'ui'>;

export interface SoundMixerChannelDef {
  readonly id: SoundMixerChannelId;
  readonly label: string;
  readonly categories: readonly MixerBus[];
}

export const SOUND_MIXER_CHANNELS: readonly SoundMixerChannelDef[] = Object.freeze([
  { id: 'master', label: 'Master', categories: [] },
  { id: 'music', label: 'Ambient Music', categories: ['ambience', 'echoStones', 'stings'] },
  { id: 'habitat', label: 'Habitat & Birds', categories: ['soundscape', 'fauna'] },
  { id: 'movement', label: 'Footsteps & Craft', categories: ['footsteps', 'craft'] },
  { id: 'weather', label: 'Storms & Wind', categories: ['weather'] },
]);

/** Match syncA11yToDirector per bus: both Music and Habitat span two groups. */
export function mixerBusGain(
  cat: MixerBus,
  slider: number,
  prefs: AudioA11yPreferences = DEFAULT_AUDIO_A11Y_PREFERENCES,
): number {
  const scale =
    cat === 'ambience' || cat === 'soundscape' || cat === 'weather'
      ? prefs.ambienceGain
      : prefs.effectsGain;
  return slider * DEFAULT_CATEGORY_GAINS[cat] * scale;
}
