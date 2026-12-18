// Public interfaces and internal DOM/state contracts for `?flags=sound-mixer`.
import type {
  AcousticEnvironmentBadge,
  AudioDirectorBridgeLike,
  SoundMixerChannelId,
  SoundMixerEngineChip,
  SoundMixerEngineChipId,
  SoundMixerGeneratorSoundscape,
  SoundMixerHabitatStatus,
  SoundMixerPresetId,
  SoundMixerState,
  StorageLike,
} from '../model.ts';

export interface AttachSoundMixerOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: StorageLike | null;
  readonly resolveDirector?: () => AudioDirectorBridgeLike | null;
  readonly mountHud?: boolean;
  readonly mountTrigger?: boolean;
  /** Optional clipboard writer override for deterministic tests. */
  readonly copyText?: (text: string) => Promise<void> | void;
}

export interface SoundMixerController {
  readonly expanded: boolean;
  getState(): SoundMixerState;
  getEnvironment(): AcousticEnvironmentBadge;
  getHabitatStatus(): SoundMixerHabitatStatus;
  getGeneratorSoundscape(): SoundMixerGeneratorSoundscape;
  getTelemetry(): readonly SoundMixerEngineChip[];
  getMixSnapshotText(): string;
  copyMixSnapshot(): Promise<boolean>;
  setChannel(id: SoundMixerChannelId, value: number): SoundMixerState;
  applyPreset(id: SoundMixerPresetId): SoundMixerState;
  setMono(mono: boolean): SoundMixerState;
  setMuted(muted: boolean): SoundMixerState;
  resetDefaults(): SoundMixerState;
  setExpanded(next: boolean): void;
  toggleExpanded(): boolean;
  stop(): void;
}

export interface SoundMixerDomRefs {
  rootEl: HTMLDivElement | null;
  pillBtn: HTMLButtonElement | null;
  panelEl: HTMLDivElement | null;
  badgeEl: HTMLDivElement | null;
  badgeTitleEl: HTMLSpanElement | null;
  badgeDetailEl: HTMLSpanElement | null;
  habitatStripEl: HTMLDivElement | null;
  atmoPillEl: HTMLSpanElement | null;
  stripPillEl: HTMLSpanElement | null;
  soundscapeHeadEl: HTMLSpanElement | null;
  soundscapeLayersEl: HTMLDivElement | null;
  copySnapshotBtn: HTMLButtonElement | null;
  liveStatusEl: HTMLDivElement | null;
  muteBtn: HTMLButtonElement | null;
  monoBtn: HTMLButtonElement | null;
  readonly presetBtns: Map<SoundMixerPresetId, HTMLButtonElement>;
  readonly chipEls: Map<SoundMixerEngineChipId, HTMLSpanElement>;
  readonly sliderInputs: Map<SoundMixerChannelId, HTMLInputElement>;
  readonly sliderVals: Map<SoundMixerChannelId, HTMLSpanElement>;
}
