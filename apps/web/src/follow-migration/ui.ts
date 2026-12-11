// The follow-the-migration card and markers (#4948, design 58): a small card that offers the
// herds travelling this ring year, then the joined journey's stages with their windows in the
// reader's local time, then a last page. Two labels float over the world: one where the herd
// is, one at the next stage. Draws `FollowMigrationState` and nothing else; every colour is
// its own because this is HUD chrome, not the world.
import { deltaPosS, type RingPos } from '@arcward/core';
import { DEFAULT_FOV_Y_RAD, type ProjectedPoint } from '../scale-guide/math.ts';
import { bearingWords, formatHerdDistance, formatIn, formatLocalWindow } from './format.ts';
import { markerOnScreen } from './marker.ts';
import type { FollowMigrationState, StageView } from './model.ts';

export const FOLLOW_MIGRATION_HOST_CLASS = 'aw-fm-host';
export const FOLLOW_MIGRATION_MARKER_CLASS = 'aw-fm-marker';
export const FOLLOW_MIGRATION_STYLE_ID = 'aw-fm-style';

export const FOLLOW_MIGRATION_CSS = `
.${FOLLOW_MIGRATION_HOST_CLASS} {
  position: fixed;
  /* Top centre, under the compass and the hint pill. */
  left: 50%;
  top: max(168px, calc(env(safe-area-inset-top, 0px) + 168px));
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  width: 264px;
  max-height: calc(100vh - 290px);
  overflow-y: auto;
  box-sizing: border-box;
  padding: 12px 14px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(10, 13, 20, 0.72);
  backdrop-filter: blur(10px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  color: #eef1f6;
  font: 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
  pointer-events: auto;
}
/* The lap card has the same spot: sit beside it on a wide screen. */
body:has(.aw-fl-host:not([hidden])) .${FOLLOW_MIGRATION_HOST_CLASS} {
  transform: translateX(calc(-50% + 268px));
}
.${FOLLOW_MIGRATION_HOST_CLASS}[hidden],
.${FOLLOW_MIGRATION_MARKER_CLASS}[hidden] { display: none; }
html.aw-clean .${FOLLOW_MIGRATION_HOST_CLASS},
body.aw-clean .${FOLLOW_MIGRATION_HOST_CLASS},
body:has(.aw-ui.aw-clean) .${FOLLOW_MIGRATION_HOST_CLASS},
html.aw-clean .${FOLLOW_MIGRATION_MARKER_CLASS},
body.aw-clean .${FOLLOW_MIGRATION_MARKER_CLASS},
body:has(.aw-ui.aw-clean) .${FOLLOW_MIGRATION_MARKER_CLASS} { display: none; }
.${FOLLOW_MIGRATION_HOST_CLASS}[data-phase='idle'][data-offer='unknown'] {
  width: auto;
  padding: 6px;
  border-radius: 14px;
}
.aw-fm-title {
  margin: 0 0 2px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #9fe0b4;
}
.aw-fm-line { margin: 0; color: #c9d0dc; text-wrap: pretty; }
.aw-fm-line + .aw-fm-line { margin-top: 2px; }
.aw-fm-strong { color: #fff; font-size: 15px; font-weight: 600; }
.aw-fm-said { margin-top: 6px; color: #9fe0b4; }
.aw-fm-said:empty { display: none; }
.aw-fm-next { color: #fff; }
.aw-fm-next:empty { display: none; }
.aw-fm-all { margin-top: 8px; }
.aw-fm-all-summary { cursor: pointer; color: #c9d0dc; }
.aw-fm-all-summary:focus-visible { outline: 2px solid #9fe0b4; outline-offset: 2px; }
.aw-fm-list { list-style: none; margin: 8px 0 0; padding: 0; }
.aw-fm-offer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}
.aw-fm-offer > div { flex: 1 1 auto; min-width: 0; }
.aw-fm-stage {
  position: relative;
  padding: 6px 0 6px 20px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  color: #c9d0dc;
}
.aw-fm-stage::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 11px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.4);
}
.aw-fm-stage[data-witnessed='true']::before { background: #9fe0b4; border-color: #9fe0b4; }
.aw-fm-stage[data-when='past'][data-witnessed='false'] { opacity: 0.55; }
.aw-fm-stage[data-when='now'] .aw-fm-stage-name,
.aw-fm-stage[data-when='next'] .aw-fm-stage-name { color: #fff; font-weight: 600; }
.aw-fm-stage-name, .aw-fm-stage-when { display: block; }
.aw-fm-stage-when { font-size: 12px; font-variant-numeric: tabular-nums; }
.aw-fm-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.aw-fm-btn {
  flex: 1 1 auto;
  min-height: 32px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-fm-btn:hover { background: rgba(255, 255, 255, 0.16); }
.aw-fm-btn:focus-visible { outline: 2px solid #9fe0b4; outline-offset: 2px; }
.aw-fm-btn--primary { background: #9fe0b4; border-color: #9fe0b4; color: #0c1a11; }
.aw-fm-btn--primary:hover { background: #bcebc9; }
.aw-fm-btn--quiet { font-weight: 500; color: #c9d0dc; }
.aw-fm-btn--small { flex: none; min-height: 28px; padding: 4px 12px; }
.${FOLLOW_MIGRATION_MARKER_CLASS} {
  position: fixed;
  left: 0;
  top: 0;
  /* Under the HUD: a marker never covers a panel. */
  z-index: 14;
  margin: -34px 0 0 0;
  padding: 3px 8px;
  border-radius: 10px;
  background: rgba(10, 13, 20, 0.72);
  border: 1px solid #9fe0b4;
  color: #fff;
  font: 600 12px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif;
  white-space: nowrap;
  pointer-events: none;
  will-change: transform;
}
.${FOLLOW_MIGRATION_MARKER_CLASS}::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 100%;
  width: 1.5px;
  height: 12px;
  background: #9fe0b4;
}
.${FOLLOW_MIGRATION_MARKER_CLASS}[data-kind='stage'] { border-color: #ffc66b; font-weight: 500; }
.${FOLLOW_MIGRATION_MARKER_CLASS}[data-kind='stage']::after { background: #ffc66b; }
@media (max-width: 860px), (max-height: 560px) {
  .${FOLLOW_MIGRATION_HOST_CLASS} {
    top: max(120px, calc(env(safe-area-inset-top, 0px) + 120px));
    max-height: calc(100vh - 180px);
    width: 216px;
    padding: 10px 12px;
  }
  body:has(.aw-fl-host:not([hidden])) .${FOLLOW_MIGRATION_HOST_CLASS} {
    transform: translateX(-50%);
    top: max(280px, calc(env(safe-area-inset-top, 0px) + 280px));
  }
}
`;

export interface FollowMigrationPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

export interface FollowMigrationUiHandlers {
  /** "Follow a migration" was pressed: find the herds. */
  onAsk(): void;
  onJoin(id: string): void;
  /** Leave the herd, or close the last page. */
  onLeave(): void;
  /** Absent when no postcard feature is on the page. */
  onPostcard?: (() => void) | undefined;
  /** Real time (ms since 1970) of a ring time. Absent: windows are shown as "in 2 h" only. */
  ringTimeToMs?: ((ringS: number) => number) | undefined;
  /** Where the player is and looks, for "ahead" and "behind you". */
  readView?: (() => FollowMigrationPose | null) | undefined;
  /** For tests; the browser's own zone and clock otherwise. */
  timeZone?: string | undefined;
  nowMs?: (() => number) | undefined;
}

export interface FollowMigrationUi {
  readonly host: HTMLElement;
  readonly herdMarker: HTMLElement;
  readonly stageMarker: HTMLElement;
  render(state: FollowMigrationState): void;
  /** One line said aloud and shown on the card, such as "You were there for the crossing". */
  announce(text: string): void;
  /** Call once a frame while following: moves the two markers. `null` hides them. */
  placeMarkers(
    pose: FollowMigrationPose | null,
    radiusM: number,
    widthPx: number,
    heightPx: number,
    fovYRad?: number,
  ): void;
  remove(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(doc: Document, label: string, variant: string, onClick: () => void) {
  const b = el(doc, 'button', `aw-fm-btn${variant ? ` aw-fm-btn--${variant}` : ''}`, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** The herd and the next stage share one marker when they are this close, metres. */
const SAME_PLACE_M = 250;

function groundDistance(a: RingPos, b: RingPos, circumferenceM: number): number {
  return Math.hypot(deltaPosS(a, b, circumferenceM), b.u - a.u);
}

export function mountFollowMigrationUi(
  doc: Document,
  handlers: FollowMigrationUiHandlers,
): FollowMigrationUi {
  if (!doc.getElementById(FOLLOW_MIGRATION_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = FOLLOW_MIGRATION_STYLE_ID;
    style.textContent = FOLLOW_MIGRATION_CSS;
    doc.head.appendChild(style);
  }
  const host = el(doc, 'section', FOLLOW_MIGRATION_HOST_CLASS);
  host.setAttribute('aria-label', 'Follow the migration');
  host.dataset.phase = 'unavailable';
  host.hidden = true;
  const herdMarker = el(doc, 'div', FOLLOW_MIGRATION_MARKER_CLASS);
  herdMarker.dataset.kind = 'herd';
  herdMarker.hidden = true;
  herdMarker.setAttribute('aria-hidden', 'true');
  const stageMarker = el(doc, 'div', FOLLOW_MIGRATION_MARKER_CLASS);
  stageMarker.dataset.kind = 'stage';
  stageMarker.hidden = true;
  stageMarker.setAttribute('aria-hidden', 'true');
  doc.body.append(host, herdMarker, stageMarker);

  // Following-phase nodes are built once per journey and updated in place.
  const herdLine = el(doc, 'p', 'aw-fm-line aw-fm-herd');
  const nextLine = el(doc, 'p', 'aw-fm-line aw-fm-next');
  const allSummary = el(doc, 'summary', 'aw-fm-all-summary');
  const said = el(doc, 'p', 'aw-fm-line aw-fm-said');
  said.setAttribute('role', 'status');
  let stageRows: { row: HTMLElement; when: HTMLElement }[] = [];
  let drawnKey = '';
  let current: FollowMigrationState = { phase: 'unavailable' };
  const projected: ProjectedPoint = { x: 0, y: 0, visible: false };
  let herdText = '';
  let stageText = '';

  const whenText = (stage: StageView, nowS: number, realTime: boolean): string => {
    const parts: string[] = [];
    if (realTime && handlers.ringTimeToMs) {
      const opts = {
        ...(handlers.timeZone ? { timeZone: handlers.timeZone } : {}),
        ...(handlers.nowMs ? { nowMs: handlers.nowMs() } : {}),
      };
      const window = formatLocalWindow(
        handlers.ringTimeToMs(stage.startS),
        handlers.ringTimeToMs(stage.endS),
        opts,
      );
      if (window) parts.push(window);
    }
    if (stage.when === 'now')
      parts.push(stage.witnessed ? 'you were there' : 'the herd is here now');
    else if (stage.when === 'past') parts.push(stage.witnessed ? 'you were there' : 'missed');
    else if (Number.isFinite(nowS)) parts.push(formatIn(stage.startS - nowS));
    return parts.filter(Boolean).join(', ');
  };

  const rebuild = (state: FollowMigrationState): void => {
    host.replaceChildren();
    host.dataset.phase = state.phase;
    delete host.dataset.offer;
    stageRows = [];
    host.hidden = state.phase === 'unavailable';
    if (state.phase === 'unavailable') return;
    if (state.phase === 'idle') {
      host.dataset.offer = state.offer;
      if (state.offer === 'unknown') {
        host.append(button(doc, 'Follow a migration', '', handlers.onAsk));
        return;
      }
      host.append(el(doc, 'h2', 'aw-fm-title', 'Follow a migration'));
      if (state.offer === 'loading') {
        const line = el(doc, 'p', 'aw-fm-line', 'Looking for herds near you…');
        line.setAttribute('role', 'status');
        host.append(line);
        return;
      }
      if (state.offer === 'none') {
        host.append(
          el(doc, 'p', 'aw-fm-line', 'No herds are travelling near here this year.'),
          el(doc, 'p', 'aw-fm-line', 'Try again from somewhere with more land.'),
        );
        return;
      }
      host.append(
        el(
          doc,
          'p',
          'aw-fm-line',
          'Travel with a herd for a ring year. Be with it at each stage and the stage goes in your journal.',
        ),
      );
      const list = el(doc, 'ul', 'aw-fm-list');
      for (const j of state.journeys) {
        const item = el(doc, 'li', 'aw-fm-offer');
        const text = el(doc, 'div', '');
        text.append(el(doc, 'p', 'aw-fm-line aw-fm-strong', j.title));
        const far = formatHerdDistance(j.herdDistanceM);
        const left = `${j.stagesLeft} of ${j.stageCount} stages to come`;
        text.append(el(doc, 'p', 'aw-fm-line', far ? `${far} away, ${left}.` : `${left}.`));
        if (j.nextStage) {
          const when = whenText(j.nextStage, state.nowS, state.realTime);
          text.append(
            el(doc, 'p', 'aw-fm-line', `${j.nextStage.label}${when ? `: ${when}` : ''}.`),
          );
        }
        const join = button(doc, 'Join', 'primary', () => handlers.onJoin(j.id));
        join.classList.add('aw-fm-btn--small');
        join.setAttribute('aria-label', `Join the herd: ${j.title}`);
        item.append(text, join);
        list.append(item);
      }
      host.append(list);
      return;
    }
    if (state.phase === 'following') {
      const list = el(doc, 'ol', 'aw-fm-list');
      for (const stage of state.stages) {
        const row = el(doc, 'li', 'aw-fm-stage');
        const when = el(doc, 'span', 'aw-fm-stage-when');
        row.append(el(doc, 'span', 'aw-fm-stage-name', stage.label), when);
        list.append(row);
        stageRows.push({ row, when });
      }
      const actions = el(doc, 'div', 'aw-fm-actions');
      actions.append(button(doc, 'Leave the herd', 'quiet', handlers.onLeave));
      // The card stays small over the view: the full list is one press away.
      const all = el(doc, 'details', 'aw-fm-all');
      all.append(allSummary, list, actions);
      host.append(
        el(doc, 'h2', 'aw-fm-title', 'Following the herd'),
        el(doc, 'p', 'aw-fm-line aw-fm-strong', state.journey.title),
        herdLine,
        nextLine,
        said,
        all,
      );
      return;
    }
    host.append(
      el(doc, 'h2', 'aw-fm-title', state.completed ? 'Journey complete' : 'The journey is over'),
      el(doc, 'p', 'aw-fm-line aw-fm-strong', state.journey.title),
      el(
        doc,
        'p',
        'aw-fm-line',
        state.witnessedCount === 0
          ? 'The herd finished its year without you this time.'
          : `You were there for ${state.witnessedCount} of ${state.stageCount} stages${state.completed ? ', the whole way' : ''}.`,
      ),
    );
    if (state.witnessedCount > 0) {
      host.append(el(doc, 'p', 'aw-fm-line', 'Each one is a pinned page in your journal.'));
    }
    const actions = el(doc, 'div', 'aw-fm-actions');
    if (handlers.onPostcard && state.witnessedCount > 0) {
      actions.append(button(doc, 'Save a postcard', 'primary', handlers.onPostcard));
      actions.append(button(doc, 'Done', 'quiet', handlers.onLeave));
    } else {
      actions.append(button(doc, 'Done', 'primary', handlers.onLeave));
    }
    host.append(actions);
  };

  const keyOf = (state: FollowMigrationState): string => {
    if (state.phase === 'idle') {
      // The offer's times move on: redraw it each minute of ring time.
      const minute = Number.isFinite(state.nowS) ? Math.floor(state.nowS / 60) : 0;
      return `idle|${state.offer}|${state.realTime}|${state.journeys
        .map((j) => `${j.id}:${j.stagesLeft}:${Math.round(j.herdDistanceM / 100)}`)
        .join(',')}|${state.offer === 'ready' ? minute : 0}`;
    }
    if (state.phase === 'following') return `following|${state.journey.id}`;
    if (state.phase === 'finished') return `finished|${state.journey.id}|${state.witnessedCount}`;
    return 'unavailable';
  };

  return {
    host,
    herdMarker,
    stageMarker,
    render(state) {
      current = state;
      const key = keyOf(state);
      if (key !== drawnKey) {
        if (state.phase !== 'following') said.textContent = '';
        drawnKey = key;
        rebuild(state);
      }
      if (state.phase !== 'following') {
        herdMarker.hidden = true;
        stageMarker.hidden = true;
        return;
      }
      const far = formatHerdDistance(state.herdDistanceM);
      if (state.withHerd) {
        herdLine.textContent = 'You are with the herd.';
      } else if (far && state.herd) {
        const view = handlers.readView?.() ?? null;
        const way = view
          ? bearingWords(
              deltaPosS(view.pos, state.herd.pos, state.journey.circumferenceM),
              state.herd.pos.u - view.pos.u,
              view.look[0],
            )
          : '';
        herdLine.textContent = `The herd is ${far} ${way || 'away'}.`;
      } else {
        herdLine.textContent = 'Finding the herd…';
      }
      const next = state.stages[state.nextStageIndex];
      let nextText = '';
      if (next) {
        const when = whenText(next, state.nowS, state.realTime);
        nextText = `${next.when === 'now' ? 'Now' : 'Next'}: ${next.label}${when ? `, ${when}` : ''}.`;
      }
      if (nextLine.textContent !== nextText) nextLine.textContent = nextText;
      const seen = state.stages.filter((stage) => stage.witnessed).length;
      const summary = `All ${state.stages.length} stages, ${seen} seen`;
      if (allSummary.textContent !== summary) allSummary.textContent = summary;
      state.stages.forEach((stage, i) => {
        const nodes = stageRows[i];
        if (!nodes) return;
        nodes.row.dataset.when = stage.when;
        nodes.row.dataset.witnessed = String(stage.witnessed);
        const text = whenText(stage, state.nowS, state.realTime);
        if (nodes.when.textContent !== text) nodes.when.textContent = text;
      });
    },
    announce(text) {
      said.textContent = text;
    },
    placeMarkers(pose, radiusM, widthPx, heightPx, fovYRad = DEFAULT_FOV_Y_RAD) {
      const state = current;
      if (!pose || state.phase !== 'following' || !state.herd) {
        herdMarker.hidden = true;
        stageMarker.hidden = true;
        return;
      }
      const C = state.journey.circumferenceM;
      const place = (node: HTMLElement, target: RingPos, label: string, was: string): string => {
        // The label floats a little above the ground at the place.
        const lifted = { ts0: target.ts0, s: target.s, u: target.u, h: target.h + 3 };
        markerOnScreen(
          radiusM,
          C,
          pose.pos,
          pose.look,
          lifted,
          widthPx,
          heightPx,
          projected,
          fovYRad,
        );
        const on =
          projected.visible &&
          projected.x >= 0 &&
          projected.x <= widthPx &&
          projected.y >= 0 &&
          projected.y <= heightPx;
        node.hidden = !on;
        if (!on) return was;
        const text = `${label} · ${formatHerdDistance(groundDistance(pose.pos, target, C))}`;
        if (text !== was) node.textContent = text;
        node.style.transform = `translate(${Math.round(projected.x)}px, ${Math.round(projected.y)}px) translateX(-50%)`;
        return text;
      };
      herdText = place(herdMarker, state.herd.pos, 'Herd', herdText);
      const next = state.stages[state.nextStageIndex];
      // While the herd is at the stage, or all but there, one marker is enough.
      if (
        next &&
        state.herd.stageIndex !== next.index &&
        groundDistance(state.herd.pos, next.pos, C) > SAME_PLACE_M
      ) {
        stageText = place(stageMarker, next.pos, `Next: ${next.label}`, stageText);
      } else {
        stageMarker.hidden = true;
      }
    },
    remove() {
      host.remove();
      herdMarker.remove();
      stageMarker.remove();
      if (!doc.querySelector(`.${FOLLOW_MIGRATION_HOST_CLASS}`)) {
        doc.getElementById(FOLLOW_MIGRATION_STYLE_ID)?.remove();
      }
    },
  };
}
