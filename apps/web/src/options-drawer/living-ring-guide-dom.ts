// DOM builders for Living Ring cost guidance badges, forced-control explanations,
// and the 7-area Living Ring Visuals & GPU Cost Guide (`#5982`).
import {
  LIVING_RING_CAVE_LAPTOP_TIP,
  LIVING_RING_CONTROL_MAP,
  type OptionControlState,
  type OptionVisualGuidance,
} from './living-ring-guidance.ts';

/** Appends accessible non-hover consequence, cost badge, forced reason, and evidence notes to an option row. */
export function appendOptionGuidanceMarkup(
  doc: Document,
  copyEl: HTMLElement,
  flag: string,
  controlState: OptionControlState,
  guidance: OptionVisualGuidance | undefined,
): string {
  const describedByIds: string[] = [];

  if (guidance) {
    const consEl = doc.createElement('span');
    consEl.id = `aw-opt-cons-${flag}`;
    consEl.className = 'aw-opt-item-consequence';
    consEl.textContent = guidance.visibleChange;
    copyEl.appendChild(consEl);
    describedByIds.push(consEl.id);
  }

  if (guidance || controlState.source !== 'auto') {
    const metaRow = doc.createElement('div');
    metaRow.className = 'aw-opt-item-meta';

    if (guidance) {
      const costBadge = doc.createElement('span');
      costBadge.className = 'aw-opt-cost-badge';
      costBadge.dataset.costRank = guidance.costRank;
      costBadge.textContent = guidance.costLabel;
      metaRow.appendChild(costBadge);
    }

    const sourceBadge = doc.createElement('span');
    sourceBadge.className = 'aw-opt-source-badge';
    sourceBadge.dataset.controlSource = controlState.source;
    sourceBadge.textContent = controlState.sourceBadge;
    metaRow.appendChild(sourceBadge);

    copyEl.appendChild(metaRow);
  }

  if (controlState.forcedReason) {
    const forcedEl = doc.createElement('span');
    forcedEl.id = `aw-opt-forced-${flag}`;
    forcedEl.className = 'aw-opt-forced-note';
    forcedEl.dataset.optionForced = flag;
    forcedEl.textContent = controlState.forcedReason;
    copyEl.appendChild(forcedEl);
    describedByIds.push(forcedEl.id);
  }

  if (guidance) {
    const details = doc.createElement('details');
    details.className = 'aw-opt-details';
    const summary = doc.createElement('summary');
    summary.className = 'aw-opt-details-summary';
    summary.textContent = guidance.needsHardwareCheck
      ? 'Evidence & caveats (GPU check pending)'
      : 'Measured evidence & caveats';
    const body = doc.createElement('p');
    body.className = 'aw-opt-details-body';
    body.textContent = `${guidance.evidenceNote} Single pass timings cannot predict overall FPS across GPUs.`;
    details.appendChild(summary);
    details.appendChild(body);
    copyEl.appendChild(details);
  }

  return describedByIds.join(' ');
}

/** Mounts the collapsible 7-area Living Ring Visuals & GPU Cost Guide inside World & Visuals. */
export function renderLivingRingGuideSection(doc: Document, host: HTMLElement): HTMLElement {
  const details = doc.createElement('details');
  details.className = 'aw-opt-guide';
  details.dataset.role = 'living-ring-cost-guide';

  const summary = doc.createElement('summary');
  summary.className = 'aw-opt-guide-summary';
  summary.textContent = 'Living Ring Visuals & GPU Cost Guide (7 Areas)';
  details.appendChild(summary);

  const tip = doc.createElement('p');
  tip.className = 'aw-opt-guide-tip';
  tip.textContent = LIVING_RING_CAVE_LAPTOP_TIP;
  details.appendChild(tip);

  const grid = doc.createElement('div');
  grid.className = 'aw-opt-guide-grid';
  for (const area of LIVING_RING_CONTROL_MAP) {
    const card = doc.createElement('article');
    card.className = 'aw-opt-guide-card';
    card.dataset.guideArea = area.id;

    const head = doc.createElement('div');
    head.className = 'aw-opt-guide-card-head';
    const title = doc.createElement('strong');
    title.className = 'aw-opt-guide-card-title';
    title.textContent = area.label;
    const badge = doc.createElement('span');
    badge.className = 'aw-opt-cost-badge';
    badge.dataset.costRank = area.costRank;
    badge.textContent = area.costLabel;
    head.appendChild(title);
    head.appendChild(badge);
    card.appendChild(head);

    const ctrlLine = doc.createElement('p');
    ctrlLine.className = 'aw-opt-guide-card-line';
    ctrlLine.textContent = `Controls: ${area.controls.join(', ')} — ${area.applyBehavior}`;
    card.appendChild(ctrlLine);

    const visLine = doc.createElement('p');
    visLine.className = 'aw-opt-guide-card-line';
    visLine.textContent = `Visible change: ${area.visibleChange}`;
    card.appendChild(visLine);

    const evLine = doc.createElement('p');
    evLine.className = 'aw-opt-guide-card-meta';
    const hwTag = area.needsHardwareCheck ? ' [Hardware validation pending]' : '';
    const followUp = area.followUpNote ? ` ${area.followUpNote}` : '';
    evLine.textContent = `Evidence: ${area.evidenceNote}${hwTag}${followUp}`;
    card.appendChild(evLine);

    grid.appendChild(card);
  }

  details.appendChild(grid);
  host.appendChild(details);
  return details;
}
