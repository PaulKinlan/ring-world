// Public contracts and internal state/DOM refs for `?flags=options-drawer` (`#6955`).
import type { RingSpec } from '@arcward/core';
import type { A11yPreferences } from '@arcward/ui';
import type { ChromeCapsTriggerHandle } from '../../chrome-caps/ui-triggers.ts';
import type { FeatureFlag } from '../../skeleton/flags.ts';
import type { OptionCategoryId, OptionsPreferences } from '../preferences.ts';

export type HabitatPresetId = 'open' | 'closed-habitat' | 'banded-habitat';

export interface HabitatSelectDetail {
  readonly presetId: HabitatPresetId;
  readonly ends: 'rim' | 'caps';
  readonly bands: number;
}

export interface OptionsDrawerController {
  readonly open: boolean;
  readonly habitat: HabitatPresetId;
  readonly pendingReloadCount: number;
  setOpen(open: boolean): void;
  toggleOption(flag: string, enabled?: boolean): boolean;
  resetOptionToAuto(flag: string): boolean;
  toggleFieldPack(enabled?: boolean): boolean;
  toggleRingTravelPack(enabled?: boolean): boolean;
  selectHabitat(presetId: HabitatPresetId): Promise<boolean>;
  setFovDeg(fovDeg: number): number;
  resetDefaults(): void;
  applyReload(): string;
  readPreferences(): OptionsPreferences;
  stop(): void;
}

export interface AttachOptionsDrawerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly availableFlags?: readonly FeatureFlag[];
  readonly navigate?: (url: string) => void;
  readonly applyHabitatSpec?: (
    base: RingSpec,
    presetId: 'closed-habitat' | 'banded-habitat',
  ) => Promise<RingSpec> | RingSpec;
}

export interface OptionsDomRefs {
  triggerBtn: HTMLButtonElement | null;
  dialogEl: HTMLDialogElement | null;
  searchInputEl: HTMLInputElement | null;
  fieldPackBtnRef: HTMLButtonElement | null;
  ringTravelPackBtnRef: HTMLButtonElement | null;
  ringTravelPackBadgeEl: HTMLElement | null;
  listEl: HTMLUListElement | null;
  reloadBannerEl: HTMLElement | null;
  reloadBtnEl: HTMLButtonElement | null;
  reloadLabelEl: HTMLElement | null;
  statusEl: HTMLElement | null;
  readonly tabButtons: Map<OptionCategoryId | 'all', HTMLButtonElement>;
  readonly tabBadgeEls: Map<OptionCategoryId | 'all', HTMLElement>;
  readonly habitatButtons: Map<HabitatPresetId, HTMLButtonElement>;
  readonly a11yToggleButtons: Map<string, HTMLButtonElement>;
  muteBtnRef: HTMLButtonElement | null;
  uiScaleSliderEl: HTMLInputElement | null;
  uiScaleValueEl: HTMLElement | null;
  fovSliderEl: HTMLInputElement | null;
  fovValueEl: HTMLElement | null;
  fovResetBtnEl: HTMLButtonElement | null;
  captionScaleSliderEl: HTMLInputElement | null;
  captionScaleValueEl: HTMLElement | null;
  ambienceSliderEl: HTMLInputElement | null;
  ambienceValueEl: HTMLElement | null;
  effectsSliderEl: HTMLInputElement | null;
  effectsValueEl: HTMLElement | null;
  uiVolSliderEl: HTMLInputElement | null;
  uiVolValueEl: HTMLElement | null;
  quickWorldBoxEl: HTMLElement | null;
  quickAudioBoxEl: HTMLElement | null;
  quickComfortBoxEl: HTMLElement | null;
  chromeCapsHandle: ChromeCapsTriggerHandle | null;
}

export interface OptionsRuntimeState {
  prefs: OptionsPreferences;
  a11yPrefs: A11yPreferences;
  stopped: boolean;
  open: boolean;
  activeCategory: OptionCategoryId | 'all';
  searchQuery: string;
  statusText: string;
  currentHabitat: HabitatPresetId;
  baseOpenSpec: RingSpec | undefined;
  preMuteGains: { ambienceGain: number; effectsGain: number } | null;
  resetDensity?: () => void;
  refs: OptionsDomRefs;
}
