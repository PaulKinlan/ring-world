// Survey readout: a placeholder slot. Task `survey-pointer` owns this folder and fills it
// from `state.survey`.
import type { Panel } from '../../types.ts';

const panel: Panel = {
  id: 'survey-readout',
  area: 'top-right',
  order: 10,
  mount() {
    return {};
  },
};

export default panel;
