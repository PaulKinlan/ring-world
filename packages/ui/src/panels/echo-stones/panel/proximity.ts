// Proximity & synchronized Tier 1 transcript card DOM builder and renderer for Echo-Stones.
import { h, setAttr, setText } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import { directionIndicator } from '../../audio-captions/captions.ts';
import {
  DEFAULT_UI_ECHO_CADENCE,
  DEFAULT_UI_ECHO_TIMBRE,
  type EchoStonesPlaybackState,
  formatEchoMotif,
  formatEchoPatinaState,
  type UiEchoPlaybackPolicy,
  type UiEchoStoneItem,
} from '../types.ts';

export interface EchoProximityCard {
  readonly root: HTMLElement;
  isVisible: () => boolean;
  render: (state: {
    nearest: UiEchoStoneItem | null;
    playback: EchoStonesPlaybackState | null;
    playbackPolicy: UiEchoPlaybackPolicy;
  }) => void;
}

/** Creates the proximity & synchronized Tier 1 transcript card (`section.aw-echo-proximity`). */
export function createEchoProximityCard(opts: {
  isDestroyed: () => boolean;
  onPlayToggle: () => void;
  onPolicyToggle: () => void;
  onVisibilityChange: () => void;
}): EchoProximityCard {
  const { isDestroyed, onPlayToggle, onPolicyToggle, onVisibilityChange } = opts;

  const proxDirEl = h('span', { class: 'aw-echo-dir' });
  const proxMetaEl = h('span', { class: 'aw-echo-meta' });
  const proxTranscriptEl = h('p', {
    class: 'aw-echo-transcript',
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true',
  });
  const proxProgressFill = h('div', { class: 'aw-echo-progress-fill' });
  const proxProgressTrack = h(
    'div',
    { class: 'aw-echo-progress-track', hidden: true, 'aria-hidden': 'true' },
    proxProgressFill,
  );
  const proxPlayBtn = h(
    'button',
    { type: 'button', class: 'aw-echo-play-btn', 'data-action': 'toggle-play' },
    'Play Echo',
  );
  proxPlayBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onPlayToggle();
  });

  const proxPolicyBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-echo-policy-btn',
      'data-action': 'toggle-policy',
      'aria-pressed': 'false',
    },
    'Auto-play: Off',
  );
  proxPolicyBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onPolicyToggle();
  });

  const root = h(
    'section',
    {
      class: 'aw-echo-proximity',
      hidden: true,
      'data-playing': 'false',
      'aria-label': 'Nearby Echo-Stone resonance',
    },
    h('div', { class: 'aw-echo-prox-head' }, proxDirEl, proxMetaEl),
    proxTranscriptEl,
    proxProgressTrack,
    h('div', { class: 'aw-echo-prox-actions' }, proxPlayBtn, proxPolicyBtn),
  );

  return {
    root,
    isVisible: () => !root.hidden,
    render({ nearest, playback, playbackPolicy }) {
      const isPlaying = Boolean(playback?.active);

      if (!nearest && !isPlaying) {
        root.hidden = true;
        setAttr(root, 'data-playing', 'false');
        onVisibilityChange();
        return;
      }

      root.hidden = false;
      setAttr(root, 'data-playing', String(isPlaying));
      onVisibilityChange();

      const dir = isPlaying && playback ? playback.direction : (nearest?.direction ?? 'center');
      const ind = directionIndicator(dir);
      setText(proxDirEl, `${ind.chevron} ${ind.tag}`);
      setAttr(proxDirEl, 'aria-label', `Echo-Stone ${ind.aria}`);

      const motifTimbre =
        (isPlaying && playback?.timbre ? playback.timbre : nearest?.timbre) ??
        DEFAULT_UI_ECHO_TIMBRE;
      const motifCadence =
        (isPlaying && playback?.cadence ? playback.cadence : nearest?.cadence) ??
        DEFAULT_UI_ECHO_CADENCE;
      const distText =
        nearest && Number.isFinite(nearest.distanceM) ? formatLength(nearest.distanceM) : 'Nearby';
      const patinaState = formatEchoPatinaState(
        isPlaying && playback ? playback.patina : (nearest?.patina ?? 0),
      );
      setText(
        proxMetaEl,
        `${distText} · ${formatEchoMotif(motifTimbre, motifCadence)} · ${patinaState}`,
      );

      if (isPlaying && playback) {
        setText(proxTranscriptEl, playback.label);
        proxProgressTrack.hidden = false;
        const progress = Number.isFinite(playback.progress) ? playback.progress : 0;
        const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
        proxProgressFill.style.width = `${pct}%`;
        setText(proxPlayBtn, 'Stop');
        setAttr(proxPlayBtn, 'aria-label', 'Stop Echo-Stone playback');
      } else {
        setText(proxTranscriptEl, 'Echo-Stone nearby — press Play to resonate');
        proxProgressTrack.hidden = true;
        proxProgressFill.style.width = '0%';
        setText(proxPlayBtn, 'Play Echo');
        setAttr(proxPlayBtn, 'aria-label', 'Play nearby Echo-Stone');
      }

      const autoOn = playbackPolicy === 'auto';
      setAttr(proxPolicyBtn, 'aria-pressed', String(autoOn));
      setText(proxPolicyBtn, autoOn ? 'Auto-play: On' : 'Auto-play: Off');
    },
  };
}
