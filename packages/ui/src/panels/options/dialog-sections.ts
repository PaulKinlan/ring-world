// Dialog DOM section builders for `panels/options` (split under 600-LOC max-loc, #5374).
import { QUALITY_PRESETS, type QualityPreset } from '@arcward/core';
import { h, uid } from '../../dom.ts';
import { formatShortcut } from '../../key-labels.ts';
import { type RadioGroupHandle, wireRadioGroup } from '../../radiogroup.ts';
import type { UiApi } from '../../types.ts';
import type { A11yOneHandedPreset } from '../a11y-settings/types.ts';
import {
  OPTIONS_QUICK_LAUNCHERS,
  OPTIONS_UI_SCALE_CHOICES,
  type OptionsSettings,
} from './types.ts';

export const OPTIONS_PRESET_DEFS: readonly {
  readonly id: A11yOneHandedPreset;
  readonly label: string;
}[] = [
  { id: 'standard', label: 'Standard' },
  { id: 'left-hand', label: 'Left' },
  { id: 'right-hand', label: 'Right' },
];

export const QUALITY_PRESET_LABELS: Readonly<Record<QualityPreset, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  ultra: 'Ultra',
};

interface OptionsDialogDom {
  readonly closeBtn: HTMLButtonElement;
  readonly resetBtn: HTMLButtonElement;
  readonly statusLine: HTMLSpanElement;
  readonly qualityHighBtn: HTMLButtonElement;
  readonly qualityLowBtn: HTMLButtonElement;
  readonly qualityPresetBtns: readonly HTMLButtonElement[];
  readonly scaleBtns: readonly HTMLButtonElement[];
  readonly reducedMotionBtn: HTMLButtonElement;
  readonly highContrastBtn: HTMLButtonElement;
  readonly perfHudBtn: HTMLButtonElement;
  readonly telemetryBtn: HTMLButtonElement;
  readonly perfReportBtn: HTMLButtonElement;
  readonly muteBtn: HTMLButtonElement;
  readonly monoBtn: HTMLButtonElement;
  readonly captionsBtn: HTMLButtonElement;
  readonly masterValue: HTMLSpanElement;
  readonly masterRange: HTMLInputElement;
  readonly effectsValue: HTMLSpanElement;
  readonly effectsRange: HTMLInputElement;
  readonly walkModeBtn: HTMLButtonElement;
  readonly flyModeBtn: HTMLButtonElement;
  readonly sensValue: HTMLSpanElement;
  readonly sensRange: HTMLInputElement;
  readonly invertYBtn: HTMLButtonElement;
  readonly holdToggleBtn: HTMLButtonElement;
  readonly presetBtns: readonly HTMLButtonElement[];
  readonly launcherBtns: readonly HTMLButtonElement[];
  readonly qualityGroup: RadioGroupHandle;
  readonly scaleGroup: RadioGroupHandle;
  readonly modeGroup: RadioGroupHandle;
  readonly presetGroup: RadioGroupHandle;
  readonly headEl: HTMLElement;
  readonly gridEl: HTMLElement;
  readonly footerEl: HTMLElement;
}

export function buildOptionsDialogDom(opts: {
  readonly api: UiApi;
  readonly win: Window | null;
  readonly titleId: string;
  readonly settings: OptionsSettings;
  readonly captionsEnabled: boolean;
  readonly telemetryOn: boolean;
  readonly fourTierEnabled: boolean;
}): OptionsDialogDom {
  const { api, win, titleId, settings, captionsEnabled, telemetryOn, fourTierEnabled } = opts;
  const masterId = uid('aw-opt-master');
  const effectsId = uid('aw-opt-effects');
  const sensId = uid('aw-opt-sens');
  const perfHudHintId = uid('aw-opt-fps-hint');

  const closeBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-opt-btn',
      'aria-label': 'Close Options & Settings',
    },
    'Close',
  ) as HTMLButtonElement;

  const resetBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-opt-btn',
      'data-opt-reset': '1',
    },
    'Reset Defaults',
  ) as HTMLButtonElement;

  const statusLine = h(
    'span',
    { class: 'aw-opt-status', 'aria-live': 'polite' },
    '',
  ) as HTMLSpanElement;

  const qualityHighBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-opt-chip',
      'data-opt-quality': 'high',
      'data-aw-kind': 'choice',
    },
    'High',
  ) as HTMLButtonElement;
  const qualityLowBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-quality': 'low', 'data-aw-kind': 'choice' },
    'Low (lighter)',
  ) as HTMLButtonElement;
  const qualityPresetBtns = fourTierEnabled
    ? QUALITY_PRESETS.map(
        (preset) =>
          h(
            'button',
            {
              type: 'button',
              class: 'aw-opt-chip',
              'data-quality-preset': preset,
              'data-aw-kind': 'choice',
              'aria-label': `${QUALITY_PRESET_LABELS[preset]} quality preset`,
            },
            QUALITY_PRESET_LABELS[preset],
          ) as HTMLButtonElement,
      )
    : [];
  const scaleBtns = OPTIONS_UI_SCALE_CHOICES.map(
    (scale) =>
      h(
        'button',
        {
          type: 'button',
          class: 'aw-opt-chip',
          'data-opt-scale': String(scale),
          'data-aw-kind': 'choice',
        },
        `${Math.round(scale * 100)}%`,
      ) as HTMLButtonElement,
  );
  const reducedMotionBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'reducedMotion' },
    'Off',
  ) as HTMLButtonElement;
  const highContrastBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'highContrast' },
    'Off',
  ) as HTMLButtonElement;
  const perfHudShortcutLabel = formatShortcut('Alt+Shift+O', { nav: win?.navigator });
  const perfHudBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-opt-chip',
      'data-opt-toggle': 'showPerfHud',
      'aria-keyshortcuts': 'Alt+Shift+O',
      'aria-describedby': perfHudHintId,
      title: `FPS counter (${perfHudShortcutLabel})`,
    },
    'Off',
  ) as HTMLButtonElement;
  const telemetryBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'telemetry' },
    telemetryOn ? 'On' : 'Off',
  ) as HTMLButtonElement;
  const perfReportBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-btn', 'data-opt-perf-report': 'true' },
    'Copy JSON',
  ) as HTMLButtonElement;

  const muteBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'audioMuted' },
    'Off',
  ) as HTMLButtonElement;
  const monoBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'monoAudio' },
    'Off',
  ) as HTMLButtonElement;
  const captionsBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'audioCaptions' },
    captionsEnabled ? 'On' : 'Off',
  ) as HTMLButtonElement;
  const masterValue = h('span', { class: 'aw-opt-value' }, '85%') as HTMLSpanElement;
  const masterRange = h('input', {
    id: masterId,
    type: 'range',
    class: 'aw-opt-range',
    min: '0',
    max: '100',
    step: '5',
    value: String(Math.round(settings.masterVolume * 100)),
    'aria-label': 'Master Volume',
  }) as HTMLInputElement;
  const effectsValue = h('span', { class: 'aw-opt-value' }, '85%') as HTMLSpanElement;
  const effectsRange = h('input', {
    id: effectsId,
    type: 'range',
    class: 'aw-opt-range',
    min: '0',
    max: '100',
    step: '5',
    value: String(Math.round(settings.effectsVolume * 100)),
    'aria-label': 'Effects Volume',
  }) as HTMLInputElement;

  const walkModeBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-mode': 'walk', 'data-aw-kind': 'choice' },
    'Walk',
  ) as HTMLButtonElement;
  const flyModeBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-mode': 'fly', 'data-aw-kind': 'choice' },
    'Fly',
  ) as HTMLButtonElement;
  const sensValue = h('span', { class: 'aw-opt-value' }, '1.00x') as HTMLSpanElement;
  const sensRange = h('input', {
    id: sensId,
    type: 'range',
    class: 'aw-opt-range',
    min: '50',
    max: '200',
    step: '5',
    value: String(Math.round(settings.lookSensitivity * 100)),
    'aria-label': 'Look Sensitivity',
  }) as HTMLInputElement;
  const invertYBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'invertY' },
    'Off',
  ) as HTMLButtonElement;
  const holdToggleBtn = h(
    'button',
    { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'holdToToggleInput' },
    'Off',
  ) as HTMLButtonElement;
  const presetBtns = OPTIONS_PRESET_DEFS.map(
    (p) =>
      h(
        'button',
        {
          type: 'button',
          class: 'aw-opt-chip',
          'data-opt-preset': p.id,
          'data-aw-kind': 'choice',
        },
        p.label,
      ) as HTMLButtonElement,
  );
  const launcherBtns = OPTIONS_QUICK_LAUNCHERS.map(
    (entry) =>
      h(
        'button',
        {
          type: 'button',
          class: 'aw-opt-launcher',
          'data-opt-launch': entry.id,
        },
        h('span', {}, entry.label),
        h('span', { class: 'aw-opt-launcher-hint' }, entry.hint),
      ) as HTMLButtonElement,
  );

  const qualityGroupEl = h(
    'div',
    { class: 'aw-opt-group', 'aria-label': 'Graphics quality' },
    ...(fourTierEnabled ? qualityPresetBtns : [qualityHighBtn, qualityLowBtn]),
  );
  const qualityGroup = wireRadioGroup(qualityGroupEl, {
    buttons: fourTierEnabled ? qualityPresetBtns : [qualityHighBtn, qualityLowBtn],
    label: 'Graphics quality',
  });
  const scaleGroupEl = h('div', { class: 'aw-opt-group' }, ...scaleBtns);
  const scaleGroup = wireRadioGroup(scaleGroupEl, { buttons: scaleBtns, label: 'UI Scale' });

  const graphicsSection = h(
    'section',
    { class: 'aw-opt-section', 'data-opt-section': 'graphics' },
    h('h3', { class: 'aw-opt-section-title' }, 'Graphics & Display'),
    h(
      'div',
      { class: 'aw-opt-row', 'data-opt-row': 'fps' },
      h('span', { class: 'aw-opt-label' }, `FPS counter (${perfHudShortcutLabel})`),
      perfHudBtn,
      h(
        'p',
        { class: 'aw-opt-hint', id: perfHudHintId },
        'Shows live FPS in the corner; click it for frame times. Press ` (backquote) for the detailed Performance panel.',
      ),
    ),
    h(
      'div',
      { class: 'aw-opt-row', 'data-opt-row': 'quality' },
      h('span', { class: 'aw-opt-label' }, 'Graphics quality'),
      qualityGroupEl,
      h(
        'p',
        { class: 'aw-opt-hint' },
        fourTierEnabled
          ? 'Low = the "lighter graphics" Arcward suggests when it runs slowly · Medium = balanced Apple Silicon/integrated 60 fps · Ultra = showcase max'
          : 'Low is the "lighter graphics" Arcward suggests when it runs slowly: the same world, much smoother.',
      ),
    ),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'UI Scale'),
      scaleGroupEl,
    ),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Reduced Motion'),
      reducedMotionBtn,
    ),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'High Contrast'),
      highContrastBtn,
    ),
    ...(api.setTelemetryConsent
      ? [
          h(
            'div',
            { class: 'aw-opt-row' },
            h('span', { class: 'aw-opt-label' }, 'Diagnostics Telemetry'),
            telemetryBtn,
          ),
        ]
      : []),
    ...(api.getPerformanceReport
      ? [
          h(
            'div',
            { class: 'aw-opt-row' },
            h('span', { class: 'aw-opt-label' }, 'Performance Report'),
            perfReportBtn,
          ),
        ]
      : []),
  );

  const audioSection = h(
    'section',
    { class: 'aw-opt-section', 'data-opt-section': 'audio' },
    h('h3', { class: 'aw-opt-section-title' }, 'Audio'),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Mute All Audio'),
      muteBtn,
    ),
    h(
      'div',
      { class: 'aw-opt-slider-row' },
      h(
        'div',
        { class: 'aw-opt-slider-head' },
        h('label', { class: 'aw-opt-label', for: masterId }, 'Master Volume'),
        masterValue,
      ),
      masterRange,
    ),
    h(
      'div',
      { class: 'aw-opt-slider-row' },
      h(
        'div',
        { class: 'aw-opt-slider-head' },
        h('label', { class: 'aw-opt-label', for: effectsId }, 'Effects Volume'),
        effectsValue,
      ),
      effectsRange,
    ),
    h('div', { class: 'aw-opt-row' }, h('span', { class: 'aw-opt-label' }, 'Mono Audio'), monoBtn),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Sound Captions'),
      captionsBtn,
    ),
  );

  const modeGroupEl = h('div', { class: 'aw-opt-group' }, walkModeBtn, flyModeBtn);
  const modeGroup = wireRadioGroup(modeGroupEl, {
    buttons: [walkModeBtn, flyModeBtn],
    label: 'Movement Mode',
  });
  const presetGroupEl = h('div', { class: 'aw-opt-group' }, ...presetBtns);
  const presetGroup = wireRadioGroup(presetGroupEl, {
    buttons: presetBtns,
    label: 'Keyboard Layout',
  });

  const controlsSection = h(
    'section',
    { class: 'aw-opt-section aw-opt-section-wide', 'data-opt-section': 'controls' },
    h('h3', { class: 'aw-opt-section-title' }, 'Controls & Flight'),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Movement Mode'),
      modeGroupEl,
    ),
    h(
      'div',
      { class: 'aw-opt-slider-row' },
      h(
        'div',
        { class: 'aw-opt-slider-head' },
        h('label', { class: 'aw-opt-label', for: sensId }, 'Look Sensitivity'),
        sensValue,
      ),
      sensRange,
    ),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Invert Look Y'),
      invertYBtn,
    ),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Toggle Sprint & Survey'),
      holdToggleBtn,
    ),
    h(
      'div',
      { class: 'aw-opt-row' },
      h('span', { class: 'aw-opt-label' }, 'Keyboard Layout'),
      presetGroupEl,
    ),
  );

  const launchersSection = h(
    'section',
    { class: 'aw-opt-section aw-opt-section-wide', 'data-opt-section': 'launchers' },
    h('h3', { class: 'aw-opt-section-title' }, 'Quick Launch'),
    h('div', { class: 'aw-opt-launchers' }, ...launcherBtns),
  );

  const headEl = h(
    'div',
    { class: 'aw-opt-head' },
    h(
      'div',
      {},
      h('h2', { id: titleId, class: 'aw-opt-title' }, 'Options & Settings'),
      h(
        'p',
        { class: 'aw-opt-sub' },
        'Graphics, audio, controls, and quick launchers — saved automatically.',
      ),
    ),
    closeBtn,
  );
  const gridEl = h(
    'div',
    { class: 'aw-opt-grid' },
    graphicsSection,
    audioSection,
    controlsSection,
    launchersSection,
  );
  const publicLinks = h(
    'nav',
    { class: 'aw-opt-group aw-opt-status', 'aria-label': 'Public pages' },
    h(
      'a',
      {
        href: '/benchmarks',
        target: '_blank',
        rel: 'noopener noreferrer',
        'data-opt-link': 'benchmarks',
      },
      'Benchmarks',
    ),
    h('span', { 'aria-hidden': 'true' }, '·'),
    h(
      'a',
      {
        href: '/changelog',
        target: '_blank',
        rel: 'noopener noreferrer',
        'data-opt-link': 'changelog',
      },
      'Changelog',
    ),
    h('span', { 'aria-hidden': 'true' }, '·'),
    h(
      'a',
      {
        href: '/legal/privacy',
        target: '_blank',
        rel: 'noopener noreferrer',
        'data-opt-link': 'privacy',
      },
      'Privacy',
    ),
    h('span', { 'aria-hidden': 'true' }, '·'),
    h(
      'a',
      {
        href: '/legal/terms',
        target: '_blank',
        rel: 'noopener noreferrer',
        'data-opt-link': 'terms',
      },
      'Terms',
    ),
  );
  const footerEl = h('footer', { class: 'aw-opt-footer' }, statusLine, publicLinks, resetBtn);

  return {
    closeBtn,
    resetBtn,
    statusLine,
    qualityHighBtn,
    qualityLowBtn,
    qualityPresetBtns,
    scaleBtns,
    reducedMotionBtn,
    highContrastBtn,
    perfHudBtn,
    telemetryBtn,
    perfReportBtn,
    muteBtn,
    monoBtn,
    captionsBtn,
    masterValue,
    masterRange,
    effectsValue,
    effectsRange,
    walkModeBtn,
    flyModeBtn,
    sensValue,
    sensRange,
    invertYBtn,
    holdToggleBtn,
    presetBtns,
    launcherBtns,
    qualityGroup,
    scaleGroup,
    modeGroup,
    presetGroup,
    headEl,
    gridEl,
    footerEl,
  };
}
