// Quiet, optional Naturalist Species Dossier & SVG Plate renderer (`?flags=field-guide`, #5987).
// Strictly ZERO `innerHTML`: uses `createElement` / `createElementNS` and `textContent`.
// Touch-friendly, keyboard-navigable, WCAG AA (>= 4.5:1), forced-colors clean, and no pop-ups.
import type { Rgb } from '@arcward/core';
import {
  makeSpeciesEntryId,
  type NaturalistSpeciesProfile,
  type SpeciesEvidenceEntry,
  type SpeciesEvidenceState,
  selectPrimaryNaturalistSpecies,
} from './species-evidence.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const FIELD_GUIDE_SPECIES_CSS = `
.aw-fg-species-cue {
  border: 1px solid rgba(147, 213, 255, 0.34);
  border-radius: 9px;
  background: rgba(14, 30, 50, 0.72);
  padding: 8px 10px;
  margin-bottom: 10px;
  font-size: 12px;
  color: #e2f1ff;
}
.aw-fg-species-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.aw-fg-sp-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.36);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: #f0f6ff;
  font: inherit;
  font-size: 12px;
  min-height: 36px;
  padding: 6px 12px;
  cursor: pointer;
}
@media (max-width: 600px), (pointer: coarse) {
  .aw-fg-sp-btn {
    min-height: 44px;
  }
}
.aw-fg-sp-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 600;
}
.aw-fg-sp-btn:focus-visible {
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-dossier {
  border: 1px solid rgba(176, 222, 255, 0.3);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  padding: 12px;
  display: grid;
  gap: 10px;
}
.aw-fg-plate-wrap {
  display: grid;
  grid-template-columns: 148px 1fr;
  gap: 12px;
  align-items: center;
}
@media (max-width: 520px) {
  .aw-fg-plate-wrap {
    grid-template-columns: 1fr;
  }
}
.aw-fg-plate-svg {
  width: 100%;
  max-width: 160px;
  height: auto;
  border-radius: 8px;
  border: 1px solid rgba(176, 222, 255, 0.28);
  background: #0b1726;
}
.aw-fg-stage-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
@media (max-width: 520px) {
  .aw-fg-stage-grid {
    grid-template-columns: 1fr;
  }
}
.aw-fg-stage {
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 8px;
  padding: 6px 8px;
  background: rgba(255, 255, 255, 0.03);
  font-size: 12px;
}
.aw-fg-stage[data-done="true"] {
  border-color: rgba(110, 231, 183, 0.52);
  background: rgba(16, 185, 129, 0.14);
}
.aw-fg-meta-list {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  color: #dbeafe;
  display: grid;
  gap: 4px;
}
@media (forced-colors: active) {
  .aw-fg-sp-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-fg-sp-btn[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-fg-sp-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-fg-stage,
  .aw-fg-dossier,
  .aw-fg-species-cue {
    border: 1px solid CanvasText;
  }
}
`;

function rgbToHex(rgb: Rgb): string {
  const ch = (x: number): string => {
    const lin = Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0.3;
    const srgb = lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(255, srgb * 255)))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

function createSvgNode(
  doc: Document,
  tag: string,
  attrs: Record<string, string>,
): SVGElement | null {
  if (typeof doc.createElementNS !== 'function') return null;
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

/** Builds a clean procedural naturalist SVG illustration from real `@arcward/worldgen` morphology. */
function renderSpeciesIllustrationSvg(
  doc: Document,
  profile: NaturalistSpeciesProfile,
  entry: SpeciesEvidenceEntry | null,
): Element | null {
  const svg = createSvgNode(doc, 'svg', {
    viewBox: '0 0 160 110',
    class: 'aw-fg-plate-svg',
    role: 'img',
    'aria-label': `${profile.name} naturalist plate: ${profile.distinguishingFeatures}`,
  });
  if (!svg) return null;

  const baseHex = rgbToHex(profile.baseRgb);
  const accentHex = rgbToHex(profile.accentRgb);

  const bg = createSvgNode(doc, 'rect', {
    x: '0',
    y: '0',
    width: '160',
    height: '110',
    rx: '6',
    fill: '#0c1a2a',
  });
  const horizon = createSvgNode(doc, 'rect', {
    x: '0',
    y: '80',
    width: '160',
    height: '30',
    fill: profile.preferredMoisture >= 0.55 ? '#123244' : '#1b2b22',
  });
  if (bg) svg.appendChild(bg);
  if (horizon) svg.appendChild(horizon);

  if (profile.preferredMoisture >= 0.55) {
    for (const rx of [16, 22, 134, 141]) {
      const reed = createSvgNode(doc, 'path', {
        d: `M ${rx} 92 Q ${rx + 2} 66 ${rx - 1} 52`,
        stroke: '#5da678',
        'stroke-width': '2',
        fill: 'none',
      });
      if (reed) svg.appendChild(reed);
    }
  }

  if (profile.bodyPlan === 'glider') {
    const wing = createSvgNode(doc, 'path', {
      d: 'M 28 52 Q 80 20 132 48 Q 92 60 80 56 Q 68 60 28 52 Z',
      fill: baseHex,
      stroke: accentHex,
      'stroke-width': '2',
    });
    const body = createSvgNode(doc, 'ellipse', {
      cx: '80',
      cy: '56',
      rx: '22',
      ry: '7',
      fill: accentHex,
    });
    if (wing) svg.appendChild(wing);
    if (body) svg.appendChild(body);
  } else if (profile.bodyPlan === 'shoaler') {
    const hull = createSvgNode(doc, 'path', {
      d: 'M 32 58 Q 76 34 126 56 Q 82 78 32 58 Z',
      fill: baseHex,
      stroke: accentHex,
      'stroke-width': '2',
    });
    const tail = createSvgNode(doc, 'polygon', {
      points: '34,58 18,46 18,70',
      fill: accentHex,
    });
    if (hull) svg.appendChild(hull);
    if (tail) svg.appendChild(tail);
  } else {
    // Grounded quadruped/multi-limbed silhouette driven by limbCount, head crest & grazing posture.
    const legXs =
      profile.limbCount >= 6
        ? [52, 68, 86, 102]
        : profile.limbCount === 2
          ? [70, 88]
          : [56, 66, 94, 104];
    for (const lx of legXs) {
      const leg = createSvgNode(doc, 'line', {
        x1: String(lx),
        y1: '64',
        x2: String(lx - 2),
        y2: '84',
        stroke: accentHex,
        'stroke-width': '4',
        'stroke-linecap': 'round',
      });
      if (leg) svg.appendChild(leg);
    }
    const tail = createSvgNode(doc, 'path', {
      d: 'M 48 56 Q 30 50 24 62',
      stroke: accentHex,
      'stroke-width': '3',
      fill: 'none',
    });
    const torso = createSvgNode(doc, 'ellipse', {
      cx: '78',
      cy: '56',
      rx: '30',
      ry: '14',
      fill: baseHex,
      stroke: accentHex,
      'stroke-width': '1.5',
    });
    const headY = entry?.stages.observedFeeding ? '68' : '42';
    const neck = createSvgNode(doc, 'path', {
      d: `M 102 52 Q 114 ${headY} 122 ${headY}`,
      stroke: baseHex,
      'stroke-width': '8',
      'stroke-linecap': 'round',
      fill: 'none',
    });
    const head = createSvgNode(doc, 'circle', {
      cx: '124',
      cy: headY,
      r: '8',
      fill: baseHex,
      stroke: accentHex,
      'stroke-width': '1.5',
    });
    if (tail) svg.appendChild(tail);
    if (torso) svg.appendChild(torso);
    if (neck) svg.appendChild(neck);
    if (head) svg.appendChild(head);
    if (profile.crestKind !== 'none') {
      const crest = createSvgNode(doc, 'path', {
        d: `M 121 ${Number(headY) - 6} L 128 ${Number(headY) - 16} L 131 ${Number(headY) - 5}`,
        fill: accentHex,
      });
      if (crest) svg.appendChild(crest);
    }
    for (const sx of [66, 78, 90]) {
      const mark = createSvgNode(doc, 'circle', {
        cx: String(sx),
        cy: '54',
        r: profile.patternKind === 'spotted' || profile.patternKind === 'dappled' ? '3' : '2',
        fill: accentHex,
        opacity: '0.85',
      });
      if (mark) svg.appendChild(mark);
    }
  }

  const eye = createSvgNode(doc, 'circle', {
    cx: profile.bodyPlan === 'glider' ? '96' : profile.bodyPlan === 'shoaler' ? '110' : '126',
    cy:
      entry?.stages.observedFeeding && profile.bodyPlan === 'grazer'
        ? '67'
        : profile.bodyPlan === 'glider'
          ? '55'
          : profile.bodyPlan === 'shoaler'
            ? '55'
            : '41',
    r: '1.8',
    fill: '#f8fafc',
  });
  if (eye) svg.appendChild(eye);
  return svg;
}

interface SpeciesPanelRenderOptions {
  readonly doc: Document;
  readonly container: HTMLElement;
  readonly state: SpeciesEvidenceState;
  readonly onSelectSpecies: (speciesKey: string) => void;
}

/** Renders the optional Naturalist Species Evidence tab cleanly with zero pop-ups. */
export function renderSpeciesEvidencePanel(opts: SpeciesPanelRenderOptions): void {
  const { doc, container, state, onSelectSpecies } = opts;
  while (container.firstChild) container.removeChild(container.firstChild);

  const cueBox = doc.createElement('div');
  cueBox.className = 'aw-fg-species-cue';
  cueBox.setAttribute('role', 'status');
  cueBox.setAttribute('aria-live', 'polite');
  cueBox.setAttribute('data-fg-call-caption', '1');
  if (state.unresolvedCallLead) {
    cueBox.textContent = `Acoustic Cue (Unattributed Lead): ${state.unresolvedCallLead.caption}`;
  } else {
    const selectedProfile =
      state.profiles.find((p) => p.speciesKey === state.selectedSpeciesKey) ??
      selectPrimaryNaturalistSpecies(state.profiles);
    const activeEntry =
      selectedProfile && state.ringIdentity
        ? (state.store.entriesById[
            makeSpeciesEntryId(state.ringIdentity.ringKey, selectedProfile.speciesKey)
          ] ?? null)
        : null;
    cueBox.textContent = activeEntry?.lastCallCue
      ? `Acoustic Cue: ${activeEntry.lastCallCue.caption}`
      : 'Acoustic & Visual Captions Ready — calls open leads quietly without pop-ups (works with audio muted).';
  }
  container.appendChild(cueBox);

  if (state.profiles.length === 0 || !state.ringIdentity) {
    const empty = doc.createElement('p');
    empty.className = 'aw-fg-empty';
    empty.textContent = 'No native fauna catalog exists on this ring.';
    container.appendChild(empty);
    return;
  }

  const primary = selectPrimaryNaturalistSpecies(state.profiles);
  const selectedKey =
    state.selectedSpeciesKey ?? primary?.speciesKey ?? state.profiles[0]?.speciesKey ?? '';
  const selected = state.profiles.find((p) => p.speciesKey === selectedKey) ?? state.profiles[0];
  if (!selected) return;

  const picker = doc.createElement('div');
  picker.className = 'aw-fg-species-picker';
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', 'Observed and cataloged ring species');
  const shownProfiles = state.profiles.slice(0, 8);
  for (let i = 0; i < shownProfiles.length; i++) {
    const sp = shownProfiles[i];
    if (!sp) continue;
    const entry =
      state.store.entriesById[makeSpeciesEntryId(state.ringIdentity.ringKey, sp.speciesKey)] ??
      null;
    const stageCount = entry
      ? [
          entry.stages.heard,
          entry.stages.seen,
          entry.stages.observedFeeding,
          entry.stages.seasonalReturn,
        ].filter(Boolean).length
      : 0;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-fg-sp-btn';
    btn.setAttribute('data-fg-species-key', sp.speciesKey);
    btn.setAttribute('aria-pressed', String(sp.speciesKey === selected.speciesKey));
    btn.textContent = stageCount > 0 ? `${sp.name} (${stageCount}/4)` : sp.name;
    btn.addEventListener('click', () => onSelectSpecies(sp.speciesKey));
    btn.addEventListener('keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.code !== 'ArrowRight' && ke.code !== 'ArrowLeft') return;
      ke.preventDefault();
      const delta = ke.code === 'ArrowRight' ? 1 : -1;
      const next = shownProfiles[(i + delta + shownProfiles.length) % shownProfiles.length];
      if (next) onSelectSpecies(next.speciesKey);
    });
    picker.appendChild(btn);
  }
  container.appendChild(picker);

  const entryId = makeSpeciesEntryId(state.ringIdentity.ringKey, selected.speciesKey);
  const entry = state.store.entriesById[entryId] ?? null;

  const dossier = doc.createElement('section');
  dossier.className = 'aw-fg-dossier';
  dossier.setAttribute('data-fg-species-dossier', selected.speciesKey);

  const plateWrap = doc.createElement('div');
  plateWrap.className = 'aw-fg-plate-wrap';
  const svg = renderSpeciesIllustrationSvg(doc, selected, entry);
  if (svg) {
    plateWrap.appendChild(svg);
  } else {
    const fallbackBox = doc.createElement('div');
    fallbackBox.className = 'aw-fg-kv';
    fallbackBox.textContent = `Plate: ${selected.name} (${selected.bodyPlan})`;
    plateWrap.appendChild(fallbackBox);
  }

  const summary = doc.createElement('div');
  const titleEl = doc.createElement('h3');
  titleEl.className = 'aw-fg-sec-title';
  titleEl.textContent = `${selected.name} · ${selected.bodyPlan} (${selected.diet})`;
  const traitsEl = doc.createElement('p');
  traitsEl.className = 'aw-fg-body';
  traitsEl.textContent = `Distinguishing features: ${selected.distinguishingFeatures}. Call: ${selected.callSignature}.`;
  const locEl = doc.createElement('p');
  locEl.className = 'aw-fg-sub';
  const locText = entry?.locations.length ? entry.locations.join(', ') : selected.habitatHint;
  const seasonText = entry?.observedSeasons.length
    ? entry.observedSeasons.join(' -> ')
    : (state.currentSeasonQuarter ?? 'season unrecorded');
  locEl.textContent = `Ring: ${state.ringIdentity.ringName} (${state.ringIdentity.generatorId}) · Location: ${locText} · Seasons: ${seasonText}`;
  summary.appendChild(titleEl);
  summary.appendChild(traitsEl);
  summary.appendChild(locEl);
  plateWrap.appendChild(summary);
  dossier.appendChild(plateWrap);

  const stageGrid = doc.createElement('div');
  stageGrid.className = 'aw-fg-stage-grid';
  const stageRows: readonly [string, boolean, string][] = [
    [
      'Heard nearby',
      entry?.stages.heard ?? false,
      entry?.lastCallCue ? entry.lastCallCue.caption : 'Awaiting call or audio caption lead',
    ],
    [
      'Seen',
      entry?.stages.seen ?? false,
      entry?.stages.seen
        ? `${entry.seenCount} visual sighting(s); ${entry.photos.length} framed photo(s)`
        : 'Not yet confirmed visually in frame',
    ],
    [
      'Observed feeding',
      entry?.stages.observedFeeding ?? false,
      entry?.feedingEvidence
        ? `Confirmed sim graze at ${entry.feedingEvidence.location}`
        : selected.supportsGrazingObservation
          ? 'Awaiting real sim grazing behaviour (never inferred from water)'
          : `Primary ${selected.bodyPlan} behaviours tracked (${entry?.observedBehaviors.join(', ') || 'none yet'})`,
    ],
    [
      'Seasonal return',
      entry?.stages.seasonalReturn ?? false,
      entry?.seasonalReturn
        ? `${entry.seasonalReturn.firstSeason} -> ${entry.seasonalReturn.returnSeason}: ${entry.seasonalReturn.addedNote}`
        : (entry?.returnWindow.label ?? 'Seasonal forecast unavailable until ecology phase loads'),
    ],
  ];
  for (const [label, done, detail] of stageRows) {
    const box = doc.createElement('div');
    box.className = 'aw-fg-stage';
    box.dataset.done = String(done);
    const t = doc.createElement('strong');
    t.textContent = `${done ? '✓' : '○'} ${label}: `;
    const d = doc.createElement('span');
    d.textContent = detail;
    box.appendChild(t);
    box.appendChild(d);
    stageGrid.appendChild(box);
  }
  dossier.appendChild(stageGrid);

  const suggestion = doc.createElement('p');
  suggestion.className = 'aw-fg-note';
  suggestion.setAttribute('data-fg-species-suggestion', '1');
  suggestion.textContent = `Field suggestion: ${entry?.gentleSuggestion ?? `Observe quietly near ${selected.habitatHint.toLowerCase()} for calls, framed photos, and grazing.`}`;
  dossier.appendChild(suggestion);

  if (entry && entry.photos.length > 0) {
    const photoTitle = doc.createElement('h4');
    photoTitle.className = 'aw-fg-sec-title';
    photoTitle.textContent = `Verified In-Frame Photos (${entry.photos.length}/4)`;
    dossier.appendChild(photoTitle);
    const photoList = doc.createElement('ul');
    photoList.className = 'aw-fg-meta-list';
    for (const ph of entry.photos) {
      const li = doc.createElement('li');
      li.textContent = `${ph.caption}${ph.thumbnailUrl ? ' [thumbnail attached]' : ' [metadata only — image absent]'}`;
      photoList.appendChild(li);
    }
    dossier.appendChild(photoList);
  }

  const notesList = doc.createElement('ul');
  notesList.className = 'aw-fg-meta-list';
  for (const line of entry?.notes ?? []) {
    const li = doc.createElement('li');
    li.textContent = line;
    notesList.appendChild(li);
  }
  const deferNote = doc.createElement('li');
  deferNote.textContent =
    'Physical tracks are deferred until the simulation supports surface tracks.';
  notesList.appendChild(deferNote);
  dossier.appendChild(notesList);

  container.appendChild(dossier);
}
