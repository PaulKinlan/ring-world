// Dormant No Man's Sky Starship Docking Guidance Reticle & Aerial Race Split Timer HUD
// (`packages/ui/src/panels/starship-hud`). Stays completely dormant (`el.hidden = true`, zero
// child DOM, zero style injection) until activated via `STARSHIP_HUD_EVENT`.
// Zero innerHTML, zero !important, zero .aw-ui[hidden], full Clean View + forced-colors + WCAG AA.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  formatDockingDistance,
  formatDockingLockBadge,
  formatDockingVectors,
  formatGhostDeltaMs,
  formatRaceClockMs,
  type NormalizedStarshipHudDetail,
  normalizeStarshipHudDetail,
  STARSHIP_HUD_EVENT,
  STARSHIP_HUD_READY_EVENT,
} from './types.ts';

export const STARSHIP_HUD_CSS = `
.aw-panel.aw-p-starship-hud {
  min-width: 17em;
  max-width: min(21em, calc(100vw - 24px));
  padding: 0.6em 0.8em;
  border-radius: var(--aw-radius, 0.8em);
  background: rgb(10 14 22 / 0.90);
  background-color: rgb(10 14 22 / 0.90);
  color: #f3f7ff;
  border: 1px solid rgb(138 206 255 / 0.34);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.36);
  font-variant-numeric: tabular-nums;
}
@media (min-width: 641px) {
  .aw-panel.aw-p-starship-hud {
    position: fixed;
    left: 14px;
    top: 240px;
    z-index: 12;
  }
}
.aw-panel.aw-p-starship-hud[data-dock-tone="locked"] {
  border-color: rgb(126 242 180 / 0.72);
}
.aw-panel.aw-p-starship-hud[data-dock-tone="warn"] {
  border-color: rgb(255 158 158 / 0.78);
}
.aw-panel.aw-p-starship-hud[hidden],
html.aw-clean .aw-panel.aw-p-starship-hud,
.aw-ui.aw-clean .aw-panel.aw-p-starship-hud {
  display: none;
}
.aw-p-starship-hud .aw-sh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-p-starship-hud .aw-sh-title {
  font-size: 0.76em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #c6d4e8;
  white-space: nowrap;
}
.aw-p-starship-hud .aw-sh-dismiss {
  appearance: none;
  border: 1px solid rgb(138 206 255 / 0.34);
  background: #142033;
  color: #f3f7ff;
  border-radius: 999px;
  padding: 0.1em 0.52em;
  font-size: 0.72em;
  font-weight: 700;
  cursor: pointer;
}
.aw-p-starship-hud .aw-sh-dismiss:focus-visible {
  outline: 2px solid #7ce6ff;
  outline-offset: 2px;
}
.aw-p-starship-hud .aw-sh-section {
  margin-top: 0.5em;
  padding-top: 0.45em;
  border-top: 1px solid rgb(255 255 255 / 0.16);
}
.aw-p-starship-hud .aw-sh-section[hidden] {
  display: none;
}
.aw-p-starship-hud .aw-sh-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-p-starship-hud .aw-sh-pad-name {
  font-size: 0.84em;
  font-weight: 700;
  color: #f3f7ff;
}
.aw-p-starship-hud .aw-sh-badge {
  font-size: 0.72em;
  font-weight: 800;
  letter-spacing: 0.04em;
  padding: 0.14em 0.5em;
  border-radius: 999px;
  background: #142033;
  color: #f3f7ff;
  border: 1px solid rgb(138 206 255 / 0.34);
  white-space: nowrap;
}
.aw-p-starship-hud .aw-sh-badge[data-tone="guide"] {
  background: #7ce6ff;
  color: #081420;
  border-color: #7ce6ff;
}
.aw-p-starship-hud .aw-sh-badge[data-tone="locked"] {
  background: #7ef2b4;
  color: #081420;
  border-color: #7ef2b4;
}
.aw-p-starship-hud .aw-sh-badge[data-tone="warn"] {
  background: #ff9e9e;
  color: #081420;
  border-color: #ff9e9e;
}
.aw-p-starship-hud .aw-sh-reticle {
  position: relative;
  height: 2.4em;
  margin-top: 0.42em;
  border-radius: 0.5em;
  background: #142033;
  border: 1px solid rgb(138 206 255 / 0.34);
  overflow: hidden;
}
.aw-p-starship-hud .aw-sh-cross-h {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 1px;
  background: rgb(198 212 232 / 0.32);
}
.aw-p-starship-hud .aw-sh-cross-v {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: rgb(198 212 232 / 0.32);
}
.aw-p-starship-hud .aw-sh-pip {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 0.72em;
  height: 0.72em;
  margin: -0.36em 0 0 -0.36em;
  border-radius: 999px;
  background: #7ce6ff;
  border: 2px solid #f3f7ff;
  transition: transform 0.08s linear;
  will-change: transform;
}
.aw-p-starship-hud .aw-sh-pip[data-tone="locked"] {
  background: #7ef2b4;
}
.aw-p-starship-hud .aw-sh-pip[data-tone="warn"] {
  background: #ff9e9e;
}
.aw-p-starship-hud .aw-sh-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5em;
  margin-top: 0.38em;
  font-size: 0.76em;
  font-weight: 600;
  color: #c6d4e8;
}
.aw-p-starship-hud .aw-sh-align {
  color: #7ce6ff;
  font-weight: 700;
}
.aw-p-starship-hud .aw-sh-align[data-tone="locked"] {
  color: #7ef2b4;
}
.aw-p-starship-hud .aw-sh-align[data-tone="warn"] {
  color: #ff9e9e;
}
.aw-p-starship-hud .aw-sh-flare {
  color: #f3f7ff;
  font-weight: 700;
}
.aw-p-starship-hud .aw-sh-clock {
  font-size: 1.08em;
  font-weight: 800;
  color: #f3f7ff;
  letter-spacing: 0.03em;
}
.aw-p-starship-hud .aw-sh-delta {
  font-size: 0.74em;
  font-weight: 800;
  padding: 0.14em 0.48em;
  border-radius: 999px;
  background: #142033;
  color: #c6d4e8;
  border: 1px solid rgb(138 206 255 / 0.34);
  white-space: nowrap;
}
.aw-p-starship-hud .aw-sh-delta[data-tone="ahead"] {
  background: #7ef2b4;
  color: #081420;
  border-color: #7ef2b4;
}
.aw-p-starship-hud .aw-sh-delta[data-tone="behind"] {
  background: #ffd479;
  color: #081420;
  border-color: #ffd479;
}
.aw-p-starship-hud .aw-sh-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.aw-panel.aw-p-starship-hud[data-reduced-motion="true"] .aw-sh-pip {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-starship-hud .aw-sh-pip {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-starship-hud {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    box-shadow: none;
  }
  .aw-p-starship-hud .aw-sh-title,
  .aw-p-starship-hud .aw-sh-pad-name,
  .aw-p-starship-hud .aw-sh-meta,
  .aw-p-starship-hud .aw-sh-align,
  .aw-p-starship-hud .aw-sh-flare,
  .aw-p-starship-hud .aw-sh-clock {
    color: CanvasText;
  }
  .aw-p-starship-hud .aw-sh-section {
    border-top-color: CanvasText;
  }
  .aw-p-starship-hud .aw-sh-reticle {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-starship-hud .aw-sh-cross-h,
  .aw-p-starship-hud .aw-sh-cross-v {
    background: CanvasText;
  }
  .aw-p-starship-hud .aw-sh-dismiss,
  .aw-p-starship-hud .aw-sh-badge,
  .aw-p-starship-hud .aw-sh-delta {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-p-starship-hud .aw-sh-dismiss:focus-visible {
    outline-color: Highlight;
  }
  .aw-p-starship-hud .aw-sh-pip,
  .aw-p-starship-hud .aw-sh-badge[data-tone="guide"],
  .aw-p-starship-hud .aw-sh-badge[data-tone="locked"],
  .aw-p-starship-hud .aw-sh-badge[data-tone="warn"],
  .aw-p-starship-hud .aw-sh-delta[data-tone="ahead"],
  .aw-p-starship-hud .aw-sh-delta[data-tone="behind"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

const panel: Panel = {
  id: 'starship-hud',
  area: 'bottom-left',
  order: 6,
  mount({ el, api }) {
    const doc = el.ownerDocument ?? document;
    el.hidden = true;

    let destroyed = false;
    let built = false;
    let dismissedByUser = false;
    let lastActive = false;
    let styleEl: HTMLStyleElement | null = null;
    let dismissBtn: HTMLButtonElement | null = null;

    let dockSectionEl: HTMLElement | null = null;
    let dockPadNameEl: HTMLElement | null = null;
    let dockBadgeEl: HTMLElement | null = null;
    let dockReticleEl: HTMLElement | null = null;
    let dockPipEl: HTMLElement | null = null;
    let dockAlignEl: HTMLElement | null = null;
    let dockFlareEl: HTMLElement | null = null;
    let dockDistEl: HTMLElement | null = null;

    let raceSectionEl: HTMLElement | null = null;
    let raceTrackEl: HTMLElement | null = null;
    let raceGateEl: HTMLElement | null = null;
    let raceClockEl: HTMLElement | null = null;
    let raceDeltaEl: HTMLElement | null = null;
    let raceSplitEl: HTMLElement | null = null;
    let raceBestEl: HTMLElement | null = null;

    let liveEl: HTMLElement | null = null;
    let lastPipTransform = '';
    let lastAnnounceKey = '';

    const hidePanel = () => {
      dismissedByUser = true;
      el.hidden = true;
      if (doc.activeElement && el.contains(doc.activeElement)) {
        (doc.activeElement as HTMLElement).blur?.();
        doc.body?.focus?.();
      }
      api.releaseGameInput?.();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !built || el.hidden) return;
      if (!doc.activeElement || !el.contains(doc.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      hidePanel();
    };

    const ensureDom = (): void => {
      if (built) return;
      built = true;

      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-aw-panel-style', 'starship-hud');
      styleEl.textContent = STARSHIP_HUD_CSS;
      (doc.head ?? el).appendChild(styleEl);

      setAttr(el, 'role', 'region');
      setAttr(el, 'aria-label', 'Starship docking and aerial race telemetry');

      dismissBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-sh-dismiss',
          'aria-label': 'Hide starship telemetry panel',
        },
        'HIDE',
      );
      dismissBtn.addEventListener('click', () => hidePanel());

      const headEl = h(
        'div',
        { class: 'aw-sh-head' },
        h('span', { class: 'aw-sh-title' }, 'FLIGHT GUIDANCE'),
        dismissBtn,
      );

      dockPadNameEl = h('span', { class: 'aw-sh-pad-name' }, 'LANDING PAD');
      dockBadgeEl = h('span', { class: 'aw-sh-badge' }, 'PAD SCANNING');
      dockPipEl = h('span', { class: 'aw-sh-pip', 'aria-hidden': 'true' });
      dockReticleEl = h(
        'div',
        {
          class: 'aw-sh-reticle',
          role: 'meter',
          'aria-label': 'Landing pad alignment reticle',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': '0',
        },
        h('span', { class: 'aw-sh-cross-h', 'aria-hidden': 'true' }),
        h('span', { class: 'aw-sh-cross-v', 'aria-hidden': 'true' }),
        dockPipEl,
      );
      dockAlignEl = h('span', { class: 'aw-sh-align' }, 'ALIGN 0%');
      dockFlareEl = h('span', { class: 'aw-sh-flare' }, 'FLARE 0.0 m');
      dockDistEl = h('span', { class: 'aw-sh-dist' }, '0 m');
      dockSectionEl = h(
        'div',
        { class: 'aw-sh-section aw-sh-dock' },
        h('div', { class: 'aw-sh-row' }, dockPadNameEl, dockBadgeEl),
        dockReticleEl,
        h('div', { class: 'aw-sh-meta' }, dockAlignEl, dockFlareEl, dockDistEl),
      );

      raceTrackEl = h('span', { class: 'aw-sh-title' }, 'RING CANYON CIRCUIT');
      raceGateEl = h('span', { class: 'aw-sh-pad-name' }, 'GATE 0/12 · LAP 1/3');
      raceClockEl = h('span', { class: 'aw-sh-clock' }, '00:00.00');
      raceDeltaEl = h('span', { class: 'aw-sh-delta' }, 'GHOST --');
      raceSplitEl = h('span', { class: 'aw-sh-split' }, 'SPLIT 00:00.00');
      raceBestEl = h('span', { class: 'aw-sh-best' }, 'BEST --');
      raceSectionEl = h(
        'div',
        { class: 'aw-sh-section aw-sh-race' },
        h('div', { class: 'aw-sh-row' }, raceTrackEl, raceGateEl),
        h('div', { class: 'aw-sh-row' }, raceClockEl, raceDeltaEl),
        h('div', { class: 'aw-sh-meta' }, raceSplitEl, raceBestEl),
      );

      liveEl = h('span', {
        class: 'aw-sh-live',
        'aria-live': 'polite',
        'aria-atomic': 'true',
      });

      el.append(headEl, dockSectionEl, raceSectionEl, liveEl);
      el.addEventListener('keydown', onKeyDown);
    };

    const applySnapshot = (detail: NormalizedStarshipHudDetail): void => {
      if (destroyed) return;
      if (!detail.active) {
        dismissedByUser = false;
        lastActive = false;
        el.hidden = true;
        return;
      }
      if (!lastActive || detail.forceShow) {
        dismissedByUser = false;
      }
      lastActive = true;

      const hasContent = detail.docking.active || detail.race.active;
      if (!detail.visible || !hasContent || dismissedByUser) {
        el.hidden = true;
        return;
      }

      ensureDom();
      el.hidden = false;
      setAttr(el, 'data-reduced-motion', String(detail.reducedMotion));

      const dockLock = formatDockingLockBadge(detail.docking.phase, detail.docking.locked);
      setAttr(el, 'data-dock-tone', detail.docking.active ? dockLock.tone : 'none');

      if (dockSectionEl) {
        dockSectionEl.hidden = !detail.docking.active;
      }
      if (detail.docking.active) {
        const vec = formatDockingVectors(
          detail.docking.alignment01,
          detail.docking.lateralOffsetM,
          detail.docking.flareAltitudeM,
        );
        if (dockPadNameEl) setText(dockPadNameEl, detail.docking.padLabel);
        if (dockBadgeEl) {
          setText(dockBadgeEl, dockLock.label);
          setAttr(dockBadgeEl, 'data-tone', dockLock.tone);
        }
        if (dockReticleEl) {
          setAttr(dockReticleEl, 'aria-valuenow', String(vec.pct));
          setAttr(dockReticleEl, 'aria-valuetext', `${dockLock.label}, ${vec.alignLine}`);
        }
        if (dockPipEl) {
          setAttr(dockPipEl, 'data-tone', dockLock.tone);
          const normX = Math.max(-1, Math.min(1, detail.docking.lateralOffsetM / 40));
          const normY = Math.max(-1, Math.min(1, detail.docking.verticalSlopeErrorM / 25));
          const tx = Number((normX * 42).toFixed(2));
          const ty = Number((normY * 12).toFixed(2));
          const tf = `translate3d(${tx}px, ${ty}px, 0)`;
          if (tf !== lastPipTransform) {
            dockPipEl.style.transform = tf;
            lastPipTransform = tf;
          }
        }
        if (dockAlignEl) {
          setText(dockAlignEl, vec.alignLine);
          setAttr(dockAlignEl, 'data-tone', dockLock.tone);
        }
        if (dockFlareEl) setText(dockFlareEl, vec.flareLine);
        if (dockDistEl) setText(dockDistEl, formatDockingDistance(detail.docking.padDistanceM));
      }

      if (raceSectionEl) {
        raceSectionEl.hidden = !detail.race.active;
      }
      if (detail.race.active) {
        const delta = formatGhostDeltaMs(detail.race.ghostDeltaMs);
        if (raceTrackEl) setText(raceTrackEl, detail.race.trackLabel);
        if (raceGateEl) {
          setText(
            raceGateEl,
            `GATE ${detail.race.gate}/${detail.race.totalGates} · LAP ${detail.race.lap}/${detail.race.totalLaps}`,
          );
        }
        if (raceClockEl) setText(raceClockEl, formatRaceClockMs(detail.race.elapsedMs));
        if (raceDeltaEl) {
          setText(raceDeltaEl, delta.label);
          setAttr(raceDeltaEl, 'data-tone', delta.tone);
        }
        if (raceSplitEl)
          setText(raceSplitEl, `SPLIT ${formatRaceClockMs(detail.race.lastSplitMs)}`);
        if (raceBestEl) {
          setText(
            raceBestEl,
            detail.race.bestLapMs !== null
              ? `BEST ${formatRaceClockMs(detail.race.bestLapMs)}`
              : 'BEST --',
          );
        }
      }

      const announceKey = `${detail.docking.active ? detail.docking.phase : 'off'}:${detail.docking.locked ? 1 : 0}:${detail.race.active ? `${detail.race.lap}:${detail.race.gate}` : 'off'}`;
      if (liveEl && announceKey !== lastAnnounceKey) {
        lastAnnounceKey = announceKey;
        const parts: string[] = [];
        if (detail.docking.active) parts.push(`${detail.docking.padLabel}: ${dockLock.label}`);
        if (detail.race.active) {
          parts.push(
            `Lap ${detail.race.lap}, Gate ${detail.race.gate} of ${detail.race.totalGates}`,
          );
        }
        setText(liveEl, parts.join(', '));
      }
    };

    const onEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const custom = ev as CustomEvent<unknown>;
      const detail = normalizeStarshipHudDetail(custom.detail);
      if (!detail) return;
      applySnapshot(detail);
    };

    doc.addEventListener(STARSHIP_HUD_EVENT, onEvent);
    try {
      doc.dispatchEvent(new CustomEvent(STARSHIP_HUD_READY_EVENT));
    } catch {
      // Ignore isolated replay host failures.
    }

    return {
      render() {},
      destroy() {
        if (destroyed) return;
        destroyed = true;
        built = false;
        dismissedByUser = false;
        lastActive = false;
        lastPipTransform = '';
        lastAnnounceKey = '';
        doc.removeEventListener(STARSHIP_HUD_EVENT, onEvent);
        el.removeEventListener('keydown', onKeyDown);
        styleEl?.remove();
        el.replaceChildren();
        el.hidden = true;
        styleEl = null;
        dismissBtn = null;
        dockSectionEl = null;
        dockPadNameEl = null;
        dockBadgeEl = null;
        dockReticleEl = null;
        dockPipEl = null;
        dockAlignEl = null;
        dockFlareEl = null;
        dockDistEl = null;
        raceSectionEl = null;
        raceTrackEl = null;
        raceGateEl = null;
        raceClockEl = null;
        raceDeltaEl = null;
        raceSplitEl = null;
        raceBestEl = null;
        liveEl = null;
      },
    };
  },
};

export default panel;
