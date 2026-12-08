// Survey readout: shows the sector, surface material, distance, and (under
// `?flags=ui-atlas-and-waypoints`) snapped notable feature name, "New" badge, and Mark
// waypoint action (M / pad X) of the last survey pointer hit (design 20).
//
// Stays empty (hidden via `.aw-panel:empty { display: none }`) until a survey arrives or
// after the user clears it, so `mountUi` keeps calling `render` on future `survey` updates.
import { emptyViewState, type RingPos } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  type AtlasEntry,
  featureRefKey,
  isEditableTarget,
  isExploreEnabled,
  type SetWaypointInput,
  type SurveyResultWithFeature,
  watchGamepadButton,
} from '../atlas/contract-mirror.ts';
import { estimateSurveyHitPos } from '../waypoints/project.ts';
import { formatSurveyReadout } from './format.ts';

/** Standard gamepad mapping index for X (Mark action per task `ui-atlas-and-waypoints`). */
const PAD_X_BUTTON = 2;

const CSS = `
.aw-p-survey-readout .aw-survey-feature {
  display: flex;
  flex-direction: column;
  gap: 0.2em;
  margin-bottom: 0.4em;
  padding-bottom: 0.4em;
  border-bottom: 1px solid var(--aw-line);
}
.aw-p-survey-readout .aw-survey-feature[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-feature-meta {
  display: flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-p-survey-readout .aw-survey-feature-kind {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-p-survey-readout .aw-survey-new {
  display: inline-block;
  padding: 0.08em 0.45em;
  border-radius: 999px;
  background: var(--aw-accent);
  color: #0a0d14;
  font-size: 0.72em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  line-height: 1.35;
}
.aw-p-survey-readout .aw-survey-new[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-feature-name {
  font-size: 1.15em;
  font-weight: 650;
  color: var(--aw-text);
  overflow-wrap: anywhere;
}
.aw-p-survey-readout .aw-mark-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35em;
  min-height: max(26px, 2em);
}
.aw-p-survey-readout .aw-mark-btn[hidden] { display: none; }
@media (forced-colors: active) {
  .aw-p-survey-readout .aw-survey-new {
    background: Highlight;
    color: HighlightText;
    border: 1px solid HighlightText;
  }
}
`;

const panel: Panel = {
  id: 'survey-readout',
  area: 'top-right',
  order: 10,
  mount({ api, state, el, set, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();

    const styleEl = h('style', {}, CSS);
    const heading = h('h2', {}, 'Survey');
    heading.style.margin = '0';
    const markKbd = h('kbd', { 'aria-hidden': 'true' }, 'M');
    const markBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-mark-btn',
        'aria-keyshortcuts': 'm',
        title: 'Set waypoint on surveyed spot (M, pad X)',
        hidden: true,
      },
      'Mark',
      markKbd,
    );
    const clearBtn = h('button', { type: 'button', 'aria-label': 'Clear survey readout' }, 'Clear');
    clearBtn.addEventListener('click', () => set({ survey: null }));

    const featKind = h('span', { class: 'aw-survey-feature-kind' });
    const featNew = h('span', { class: 'aw-survey-new', hidden: true }, 'New');
    const featName = h('div', { class: 'aw-survey-feature-name' });
    const featBlock = h(
      'div',
      { class: 'aw-survey-feature', hidden: true },
      h('div', { class: 'aw-survey-feature-meta' }, featKind, featNew),
      featName,
    );

    const title = h('div', { class: 'aw-title' });
    const kindVal = h('dd');
    const matLabel = h('dt', {}, 'Surface');
    const matVal = h('dd');
    const depthLabel = h('dt', {}, 'Depth');
    const depthVal = h('dd');
    const distLabel = h('dt', {}, 'Distance');
    const distVal = h('dd');
    const facts = h(
      'dl',
      { class: 'aw-facts' },
      h('dt', {}, 'Target'),
      kindVal,
      matLabel,
      matVal,
      depthLabel,
      depthVal,
      distLabel,
      distVal,
    );
    const headerRow = h(
      'div',
      { class: 'aw-row' },
      heading,
      h('span', { class: 'aw-grow' }),
      clearBtn,
    );
    const live = h('span', { class: 'aw-sr-only', role: 'status', 'aria-live': 'polite' });
    const body = h('div', { class: 'aw-body' }, styleEl, headerRow, featBlock, title, facts, live);

    let lastSurvey: SurveyResultWithFeature | null | undefined;
    let lastExplore = false;
    let lastInAtlas = false;
    let cachedEntriesRef: readonly AtlasEntry[] | undefined;
    let cachedAtlasByKey: Map<string, AtlasEntry> | null = null;
    let capturedHitPos: RingPos | null = null;
    let currentLabel = '';

    const lookupAtlasEntry = (key: string): AtlasEntry | undefined => {
      const entries = state.atlas?.entries;
      if (!entries || entries.length === 0) return undefined;
      if (entries !== cachedEntriesRef) {
        cachedEntriesRef = entries;
        const map = new Map<string, AtlasEntry>();
        for (const entry of entries) {
          map.set(featureRefKey(entry.ref), entry);
        }
        cachedAtlasByKey = map;
      }
      return cachedAtlasByKey?.get(key);
    };

    const resolveMarkInput = (): SetWaypointInput | null => {
      if (!isExploreEnabled(api.explore, state.address.flags)) return null;
      const survey = state.survey;
      if (!api.setWaypoint || !survey || survey.kind === 'sky') return null;
      const fromFeature = survey.feature
        ? lookupAtlasEntry(featureRefKey(survey.feature.ref))?.pos
        : undefined;
      const pos = fromFeature ?? api.getSurveyHitPos?.(survey) ?? capturedHitPos;
      if (!pos) return null;
      const label = currentLabel || survey.sector || survey.kind;
      return survey.feature ? { pos, label, feature: survey.feature.ref } : { pos, label };
    };

    const triggerMark = (): boolean => {
      const req = resolveMarkInput();
      if (!req || !api.setWaypoint) return false;
      api.setWaypoint(req);
      toast(`Marked ${req.label}`);
      return true;
    };

    markBtn.addEventListener('click', () => {
      markBtn.blur();
      triggerMark();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isEditableTarget(e.target)) return;
      if (!triggerMark()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    doc.addEventListener('keydown', onKeyDown, true);

    const padWatch = win
      ? watchGamepadButton(
          win,
          PAD_X_BUTTON,
          () => resolveMarkInput() !== null,
          () => {
            triggerMark();
          },
        )
      : null;

    return {
      render(changed) {
        if (
          changed.size > 0 &&
          !changed.has('survey') &&
          !changed.has('atlas') &&
          !changed.has('address') &&
          !changed.has('ring')
        ) {
          return;
        }
        const survey = state.survey;
        const explore = isExploreEnabled(api.explore, state.address.flags);
        const surveyChanged = survey !== lastSurvey;

        if (!survey) {
          lastSurvey = survey;
          lastExplore = explore;
          lastInAtlas = false;
          capturedHitPos = null;
          currentLabel = '';
          body.remove();
          padWatch?.sync();
          return;
        }

        const inAtlas =
          explore && survey.feature !== undefined
            ? lookupAtlasEntry(featureRefKey(survey.feature.ref)) !== undefined
            : false;

        if (!surveyChanged && explore === lastExplore && inAtlas === lastInAtlas) return;
        lastSurvey = survey;
        lastExplore = explore;
        lastInAtlas = inAtlas;

        if (surveyChanged) {
          capturedHitPos =
            explore &&
            survey.kind !== 'sky' &&
            survey.distanceM !== undefined &&
            api.readViewSnapshot?.(viewScratch)
              ? estimateSurveyHitPos(
                  {
                    pos: {
                      ts0: viewScratch.ts0,
                      s: viewScratch.s,
                      u: viewScratch.u,
                      h: viewScratch.h,
                    },
                    yaw: viewScratch.yaw,
                    pitch: viewScratch.pitch,
                  },
                  survey.distanceM,
                  state.ring.radiusM,
                  state.ring.circumferenceM,
                )
              : null;
        }

        if (!body.isConnected) el.append(body);

        const f = formatSurveyReadout(explore ? survey : { ...survey, feature: undefined });
        const hasFeature = explore && f.feature !== undefined;
        featBlock.hidden = !hasFeature;
        if (hasFeature && f.feature) {
          setText(featKind, f.feature.kindLabel);
          setText(featName, f.feature.name);
          featNew.hidden = !f.feature.isNew;
          currentLabel = f.feature.name;
        } else {
          featNew.hidden = true;
          currentLabel = f.title;
        }

        const canMark = resolveMarkInput() !== null;
        markBtn.hidden = !canMark;
        if (canMark && !markBtn.isConnected) headerRow.insertBefore(markBtn, clearBtn);
        else if (!canMark && markBtn.isConnected) markBtn.remove();
        padWatch?.sync();

        setText(title, f.title);
        setText(kindVal, f.kindLabel);

        const hasMat = f.material !== null;
        matLabel.hidden = !hasMat;
        matVal.hidden = !hasMat;
        if (f.material !== null) setText(matVal, f.material);

        const hasDepth = f.depth !== null;
        depthLabel.hidden = !hasDepth;
        depthVal.hidden = !hasDepth;
        if (f.depth !== null) setText(depthVal, f.depth);

        const hasDist = f.distance !== null;
        distLabel.hidden = !hasDist;
        distVal.hidden = !hasDist;
        if (f.distance !== null) setText(distVal, f.distance);

        setText(live, f.announcement);
      },
      destroy() {
        doc.removeEventListener('keydown', onKeyDown, true);
        padWatch?.destroy();
      },
    };
  },
};

export default panel;
