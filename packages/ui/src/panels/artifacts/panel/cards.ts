// Shared-arrival status strip and selected-artifact inspector card for Physical World Artifacts.
import { h, setText } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import {
  formatBottleTravel,
  formatPatinaState,
  type PhysicalArtifactsPanelDetail,
  type UiArtifactItem,
} from '../types.ts';

export interface ArtifactArrivalStrip {
  readonly root: HTMLDivElement;
  isVisible: () => boolean;
  render: (preview: PhysicalArtifactsPanelDetail['arrivalPreview']) => void;
}

/** Creates the dismissible "Shared River Bottle / Wind Chime" arrival status strip. */
export function createArtifactArrivalStrip(opts: { onDismiss: () => void }): ArtifactArrivalStrip {
  const textEl = h('span', { class: 'aw-artifact-arrival-text' });
  const dismissBtn = h(
    'button',
    { type: 'button', 'aria-label': 'Dismiss shared artifact preview' },
    'Dismiss',
  );
  dismissBtn.addEventListener('click', () => {
    opts.onDismiss();
  });
  const root = h(
    'div',
    { class: 'aw-artifact-arrival', role: 'status', hidden: true },
    textEl,
    dismissBtn,
  );
  return {
    root,
    isVisible: () => !root.hidden,
    render(preview) {
      if (preview) {
        const prefix = preview.kind === 'bottle' ? 'Shared River Bottle:' : 'Shared Wind Chime:';
        setText(textEl, `${prefix} ${preview.label}`);
        root.hidden = false;
      } else {
        root.hidden = true;
      }
    },
  };
}

export interface ArtifactInspectorCard {
  readonly root: HTMLElement;
  isVisible: () => boolean;
  /** Renders `item` (or hides the card when `null`). */
  render: (item: UiArtifactItem | null, audibleChimeId: string | null, muted: boolean) => void;
}

/** Creates the selected-artifact inspector card with Track / Copy Permalink / Remove actions. */
export function createArtifactInspectorCard(opts: {
  isDestroyed: () => boolean;
  onClose: () => void;
  onTrack: () => void;
  onCopy: () => void;
  onRemove: () => void;
}): ArtifactInspectorCard {
  const { isDestroyed, onClose, onTrack, onCopy, onRemove } = opts;

  const kindEl = h('span', { class: 'aw-artifact-inspector-kind' });
  const closeBtn = h('button', { type: 'button', 'aria-label': 'Close artifact card' }, 'Close');
  closeBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onClose();
  });
  const titleEl = h('p', { class: 'aw-artifact-inspector-title' });
  const metaEl = h('p', { class: 'aw-artifact-inspector-meta' });

  const trackBtn = h('button', { type: 'button' }, 'Track as Waypoint');
  trackBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onTrack();
  });
  const copyBtn = h('button', { type: 'button' }, 'Copy Permalink');
  copyBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onCopy();
  });
  const removeBtn = h('button', { type: 'button' }, 'Remove');
  removeBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onRemove();
  });

  const root = h(
    'section',
    { class: 'aw-artifact-inspector', hidden: true, 'aria-label': 'Artifact details' },
    h('div', { class: 'aw-artifact-inspector-head' }, kindEl, closeBtn),
    titleEl,
    metaEl,
    h('div', { class: 'aw-artifact-inspector-actions' }, trackBtn, copyBtn, removeBtn),
  );

  return {
    root,
    isVisible: () => !root.hidden,
    render(item, audibleChimeId, muted) {
      if (!item) {
        root.hidden = true;
        return;
      }
      root.hidden = false;
      const distLabel = Number.isFinite(item.distanceM) ? formatLength(item.distanceM) : '—';
      const patinaLabel = formatPatinaState(item.patina);
      if (item.kind === 'bottle') {
        const stateText = item.bottleState === 'beached' ? 'Beached bottle' : 'Drifting bottle';
        setText(kindEl, stateText);
        setText(titleEl, item.label);
        const travel = formatBottleTravel(item.traveledM ?? 0);
        const origin = item.originLabel ? ` · from ${item.originLabel}` : '';
        setText(metaEl, `${distLabel} · ${travel}${origin} · ${patinaLabel}`);
      } else {
        const isAudible = Boolean(item.audible) || item.id === audibleChimeId;
        const cue = isAudible
          ? muted
            ? ' · Audible range (audio muted)'
            : ' · Singing on wind'
          : '';
        setText(kindEl, 'Wind Chime');
        setText(titleEl, item.label);
        setText(metaEl, `${distLabel} · ${patinaLabel}${cue}`);
      }
    },
  };
}
