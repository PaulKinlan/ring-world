// Survey readout: shows the sector, surface material and distance of the last survey
// pointer hit (ground, arch or open sky; design 20, task `survey-pointer`).
//
// Stays empty (hidden via `.aw-panel:empty { display: none }`) until a survey arrives or
// after the user clears it, so `mountUi` keeps calling `render` on future `survey` updates.
import type { SurveyResult } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import { formatSurveyReadout } from './format.ts';

const panel: Panel = {
  id: 'survey-readout',
  area: 'top-right',
  order: 10,
  mount({ state, el, set }) {
    const heading = h('h2', {}, 'Survey');
    heading.style.margin = '0';
    const clearBtn = h('button', { type: 'button', 'aria-label': 'Clear survey readout' }, 'Clear');
    clearBtn.addEventListener('click', () => set({ survey: null }));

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
    const live = h('span', { class: 'aw-sr-only', role: 'status', 'aria-live': 'polite' });
    const body = h(
      'div',
      { class: 'aw-body' },
      h('div', { class: 'aw-row' }, heading, h('span', { class: 'aw-grow' }), clearBtn),
      title,
      facts,
      live,
    );

    let lastSurvey: SurveyResult | null | undefined;

    return {
      render(changed) {
        if (changed.size > 0 && !changed.has('survey')) return;
        const survey = state.survey;
        if (survey === lastSurvey) return;
        lastSurvey = survey;

        if (!survey) {
          body.remove();
          return;
        }
        if (!body.isConnected) el.append(body);

        const f = formatSurveyReadout(survey);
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
    };
  },
};

export default panel;
