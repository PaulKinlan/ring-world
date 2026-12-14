// DOM row & card builders for Exploration History (#5983). Zero innerHTML.
import { formatHistoryTimestamp } from './public-format.ts';
import type { HistoryTravelTarget, UnifiedHistoryItem, UnifiedRingRecord } from './types.ts';

export function buildEmptyHistoryWelcome(doc: Document): HTMLElement {
  const welcome = doc.createElement('div');
  welcome.className = 'aw-eh-banner';
  const heading = doc.createElement('div');
  heading.style.fontWeight = '700';
  heading.textContent = 'Start your personal exploration record';
  const hint = doc.createElement('div');
  hint.className = 'aw-eh-meta';
  hint.textContent =
    'Explore the ring ahead, bookmark a landmark, decode an inscription, or snap a postcard. Your visited rings, vehicles, discoveries, and open leads will gather here across seeds.';
  welcome.append(heading, hint);
  return welcome;
}

export function buildRingListCard(
  doc: Document,
  ring: UnifiedRingRecord,
  onSelect: () => void,
): HTMLButtonElement {
  const card = doc.createElement('button');
  card.type = 'button';
  card.className = 'aw-eh-card';
  card.dataset.ringId = ring.ringIdentityId;

  const cardTitle = doc.createElement('div');
  cardTitle.style.fontWeight = '700';
  cardTitle.textContent = ring.displayName;

  const cardDisambig = doc.createElement('div');
  cardDisambig.className = 'aw-eh-meta';
  cardDisambig.textContent = `${ring.disambiguator} · Last visit: ${formatHistoryTimestamp(ring.lastVisitedAtMs)}`;

  const stats = doc.createElement('div');
  stats.className = 'aw-eh-meta';
  const vehBit = ring.vehicle
    ? ` · ${ring.vehicle.label} (${ring.vehicle.status === 'current' ? 'current' : 'last seen'})`
    : '';
  stats.textContent = `${ring.counts.sites} sites · ${ring.counts.species} species · ${ring.counts.photos} photos · ${ring.counts.openLeads} open leads${vehBit}`;

  card.append(cardTitle, cardDisambig, stats);
  card.addEventListener('click', onSelect);
  return card;
}

export function buildRingOverviewBanner(
  doc: Document,
  ring: UnifiedRingRecord,
  onRequestTravel: (target: HistoryTravelTarget) => void,
): HTMLElement {
  const overview = doc.createElement('div');
  overview.className = 'aw-eh-banner';

  const meta = doc.createElement('div');
  meta.className = 'aw-eh-meta';
  meta.textContent = `${ring.disambiguator} · Last visit: ${formatHistoryTimestamp(ring.lastVisitedAtMs)} · ${ring.lastVisitSummary}`;
  overview.appendChild(meta);

  if (ring.generatorFallbackNote) {
    const genWarn = doc.createElement('div');
    genWarn.className = 'aw-eh-warning';
    genWarn.style.marginTop = '8px';
    genWarn.textContent = ring.generatorFallbackNote;
    overview.appendChild(genWarn);
  }

  if (ring.vehicle) {
    const veh = doc.createElement('div');
    veh.className = 'aw-eh-meta';
    veh.style.marginTop = '6px';
    const statusLabel =
      ring.vehicle.status === 'current'
        ? 'Current craft (active now)'
        : `Last seen (${formatHistoryTimestamp(ring.vehicle.observedAtMs)})`;
    const where = ring.vehicle.sectorCode ? ` in sector ${ring.vehicle.sectorCode}` : '';
    veh.textContent = `Vehicle: ${ring.vehicle.label} — ${statusLabel}${where}`;
    overview.appendChild(veh);
  }

  const retRow = doc.createElement('div');
  retRow.className = 'aw-eh-actions-row';
  retRow.style.marginTop = '8px';
  const retBtn = doc.createElement('button');
  retBtn.type = 'button';
  retBtn.className = 'aw-eh-btn aw-eh-btn-primary';
  retBtn.textContent = ring.returnTarget.label;
  retBtn.addEventListener('click', () => onRequestTravel(ring.returnTarget));
  retRow.appendChild(retBtn);
  overview.appendChild(retRow);
  return overview;
}

export function buildHistoryItemCard(
  doc: Document,
  item: UnifiedHistoryItem,
  onRequestTravel: (target: HistoryTravelTarget) => void,
  onMountPhoto?: (item: UnifiedHistoryItem, slot: HTMLElement) => void,
): HTMLElement {
  const row = doc.createElement('div');
  row.className = 'aw-eh-card';

  const rowTitle = doc.createElement('div');
  rowTitle.style.fontWeight = '700';
  rowTitle.textContent = item.title;

  const rowMeta = doc.createElement('div');
  rowMeta.className = 'aw-eh-meta';
  rowMeta.textContent = `${item.category} · ${item.summary} · Author: ${item.author} · ${formatHistoryTimestamp(item.recordedAtMs)}`;

  const rowLink = doc.createElement('div');
  rowLink.className = 'aw-eh-meta';
  rowLink.textContent = `Link: ${item.canonicalUrl}`;

  const actionRow = doc.createElement('div');
  actionRow.className = 'aw-eh-actions-row';
  actionRow.style.marginTop = '6px';
  const travelBtn = doc.createElement('button');
  travelBtn.type = 'button';
  travelBtn.className = 'aw-eh-btn';
  travelBtn.textContent = 'Preview return';
  travelBtn.addEventListener('click', () => onRequestTravel(item.travelTarget));
  actionRow.appendChild(travelBtn);

  row.append(rowTitle, rowMeta, rowLink);
  if (item.photo && onMountPhoto) {
    const thumbSlot = doc.createElement('div');
    row.appendChild(thumbSlot);
    onMountPhoto(item, thumbSlot);
  }
  row.appendChild(actionRow);
  return row;
}
