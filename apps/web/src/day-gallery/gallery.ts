// Accessible Ring of the Day Gallery modal (`web-day-gallery`, #4923, design 51).
// Shows counts, the "found so far" sector map, chronologically offered postcards (zero voting,
// zero ranking, zero player names), and a link to walk that day's ring.
// Pure DOM construction (zero innerHTML).
import { encodeSector, ringOfTheDay } from '@arcward/address';
import { parseSectorKey, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { formatDayLong, kindLabel, ringTitle } from '../ring-of-the-day/model.ts';
import { dayHref } from '../ring-of-the-day/route.ts';
import type { DayAtlasDocument, DayAtlasPostcardSummary } from './client.ts';
import { createFoundAtlasStrip, describeFoundSummary } from './found-layer.ts';

export interface OpenDayGalleryOptions {
  readonly doc: Document;
  readonly date: string;
  readonly today: string;
  readonly atlas: DayAtlasDocument | null;
  readonly isWalkingThisRing: boolean;
  readonly search: string;
  readonly locale?: string;
  readonly onOfferPending?: (() => Promise<boolean>) | undefined;
  readonly hasPendingPostcard?: boolean;
  readonly onClose?: () => void;
}

export interface DayGalleryModalHandle {
  readonly element: HTMLDialogElement;
  update(atlas: DayAtlasDocument | null): void;
  close(): void;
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

function sectorLabel(sectorId: string | null): string {
  if (!sectorId) return '';
  const parsed = parseSectorKey(sectorId);
  return parsed ? encodeSector(parsed.i, parsed.j) : '';
}

/**
 * Opens the Day Gallery `<dialog>` for `opts.date` (live today or frozen past day).
 * When `opts.atlas === null` (server unreachable), the shared "found so far" section stays hidden
 * while the deterministic ring name, kind, date, and "Walk this ring" link remain usable.
 */
export function openDayGallery(opts: OpenDayGalleryOptions): DayGalleryModalHandle {
  const { doc, date, today, locale } = opts;
  const daily = ringOfTheDay(date);
  let spec: RingSpec | undefined;
  try {
    spec = ringSpecFromName(daily.address.ring, daily.address.overrides).spec;
  } catch {
    spec = undefined;
  }

  let closed = false;
  const dialog = el(doc, 'dialog', 'aw-dg-dialog');
  dialog.setAttribute('aria-labelledby', 'aw-dg-title');
  dialog.dataset.date = date;

  // Header
  const head = el(doc, 'div', 'aw-dg-head');
  const headLeft = el(doc, 'div', '');
  const eyebrowRow = el(doc, 'div', 'aw-dg-eyebrow-row');
  const dateEl = el(
    doc,
    'span',
    'aw-dg-date',
    date === today ? `Today · ${formatDayLong(date, locale)}` : formatDayLong(date, locale),
  );
  const badge = el(doc, 'span', 'aw-dg-badge');
  eyebrowRow.append(dateEl, badge);

  const title = el(doc, 'h2', 'aw-dg-title', ringTitle(daily.ring));
  title.id = 'aw-dg-title';
  const subtitle = el(doc, 'p', 'aw-dg-subtitle', kindLabel(daily.kind));
  headLeft.append(eyebrowRow, title, subtitle);

  const closeBtn = el(doc, 'button', 'aw-dg-btn', 'Close');
  closeBtn.type = 'button';
  head.append(headLeft, closeBtn);

  // Shared "found so far" section (strictly hidden when server is unreachable)
  const foundSection = el(doc, 'div', 'aw-dg-found-section');
  const stats = el(doc, 'div', 'aw-dg-stats');
  const statExplorers = el(doc, 'div', 'aw-dg-stat');
  const statSectors = el(doc, 'div', 'aw-dg-stat');
  const statFinds = el(doc, 'div', 'aw-dg-stat');
  const statCards = el(doc, 'div', 'aw-dg-stat');
  stats.append(statExplorers, statSectors, statFinds, statCards);

  const strip = createFoundAtlasStrip(doc);

  const cardsHeading = el(doc, 'h3', 'aw-dg-section-h', 'Postcards');
  const cardsGrid = el(doc, 'div', 'aw-dg-cards');
  const cardsEmpty = el(doc, 'p', 'aw-dg-empty');

  const lightbox = el(doc, 'div', 'aw-dg-lightbox');
  lightbox.hidden = true;
  const lightboxImg = doc.createElement('img');
  lightboxImg.className = 'aw-dg-lightbox-img';
  const lightboxMeta = el(doc, 'p', 'aw-dg-foot-note');
  const lightboxClose = el(doc, 'button', 'aw-dg-btn aw-dg-btn-sm', 'Close preview');
  lightboxClose.type = 'button';
  lightboxClose.addEventListener('click', () => {
    lightbox.hidden = true;
    lightboxImg.removeAttribute('src');
  });
  lightbox.append(lightboxImg, lightboxMeta, lightboxClose);

  foundSection.append(stats, strip.element, cardsHeading, cardsGrid, cardsEmpty, lightbox);

  const shiftNote = el(
    doc,
    'p',
    'aw-dg-shift-note',
    'Frozen at midnight UTC. Terrain may shift after future generator updates; these postcards keep the day as it looked.',
  );
  shiftNote.hidden = true;

  // Footer with "Walk this ring" link and optional "Offer this postcard" action for live today
  const foot = el(doc, 'div', 'aw-dg-foot');
  const footNote = el(
    doc,
    'p',
    'aw-dg-foot-note',
    'Shared discoveries carry counts and postcards only — never player names.',
  );
  const footActions = el(doc, 'div', 'aw-dg-foot-actions');
  if (!opts.isWalkingThisRing) {
    const walkLink = el(doc, 'a', 'aw-dg-btn aw-dg-walk-link', 'Walk this ring');
    walkLink.href = dayHref(date, opts.search);
    walkLink.setAttribute('data-primary', '');
    footActions.append(walkLink);
  } else {
    footActions.append(el(doc, 'span', 'aw-dg-foot-note', 'You are walking this ring now.'));
  }

  let offerBtn: HTMLButtonElement | undefined;
  if (date === today && opts.hasPendingPostcard && opts.onOfferPending) {
    offerBtn = el(
      doc,
      'button',
      'aw-dg-btn aw-dg-offer-btn',
      "Offer this postcard to today's gallery",
    );
    offerBtn.type = 'button';
    offerBtn.setAttribute('data-primary', '');
    offerBtn.addEventListener('click', () => {
      if (!offerBtn) return;
      offerBtn.disabled = true;
      void opts
        .onOfferPending?.()
        .then((offered) => {
          if (closed || !offerBtn) return;
          if (offered) {
            offerBtn.hidden = true;
          } else {
            offerBtn.disabled = false;
          }
        })
        .catch(() => {
          if (!closed && offerBtn) offerBtn.disabled = false;
        });
    });
    footActions.append(offerBtn);
  }
  foot.append(footNote, footActions);

  dialog.append(head, foundSection, shiftNote, foot);

  const setStat = (box: HTMLElement, value: number, label: string): void => {
    const val = el(doc, 'div', 'aw-dg-stat-val', String(value));
    const lbl = el(doc, 'div', 'aw-dg-stat-lbl', label);
    box.replaceChildren(val, lbl);
  };

  const renderPostcardFigure = (card: DayAtlasPostcardSummary, index: number): HTMLElement => {
    const fig = el(doc, 'figure', 'aw-dg-card');
    const btn = el(doc, 'button', 'aw-dg-card-btn');
    btn.type = 'button';
    const secWord = sectorLabel(card.sectorId);
    const altText = secWord
      ? `${ringTitle(daily.ring)} postcard ${index + 1}, sector ${secWord}`
      : `${ringTitle(daily.ring)} postcard ${index + 1}`;
    btn.setAttribute('aria-label', `Inspect ${altText}`);

    const img = doc.createElement('img');
    img.className = 'aw-dg-card-img';
    img.src = card.url;
    img.width = card.width;
    img.height = card.height;
    img.loading = 'lazy';
    img.alt = altText;
    btn.append(img);

    btn.addEventListener('click', () => {
      lightboxImg.src = card.url;
      lightboxImg.alt = altText;
      lightboxMeta.textContent = secWord
        ? `${ringTitle(daily.ring)} · ${formatDayLong(date, locale)} · sector ${secWord}`
        : `${ringTitle(daily.ring)} · ${formatDayLong(date, locale)}`;
      lightbox.hidden = false;
    });

    const meta = el(doc, 'figcaption', 'aw-dg-card-meta');
    meta.append(
      el(doc, 'span', '', secWord ? `Sector ${secWord}` : `Postcard ${index + 1}`),
      el(doc, 'span', '', `${card.width}×${card.height}`),
    );
    fig.append(btn, meta);
    return fig;
  };

  const update = (atlas: DayAtlasDocument | null): void => {
    if (closed) return;
    const isPast = date < today;
    const isFrozen = atlas ? atlas.frozen : isPast;
    badge.dataset.state = isFrozen ? 'frozen' : 'live';
    badge.textContent = isFrozen ? 'Frozen archive' : 'Live today';
    shiftNote.hidden = !isFrozen;

    if (!atlas) {
      foundSection.hidden = true;
      strip.update(spec, null);
      cardsGrid.replaceChildren();
      cardsEmpty.textContent = '';
      subtitle.textContent = kindLabel(daily.kind);
      return;
    }

    foundSection.hidden = false;
    subtitle.textContent = `${kindLabel(daily.kind)} · ${describeFoundSummary(atlas)}`;
    setStat(statExplorers, atlas.surveyors, atlas.surveyors === 1 ? 'Explorer' : 'Explorers');
    setStat(statSectors, atlas.sectorsFound, atlas.sectorsFound === 1 ? 'Sector' : 'Sectors');
    setStat(statFinds, atlas.featuresFound, atlas.featuresFound === 1 ? 'Find' : 'Finds');
    setStat(
      statCards,
      atlas.postcards.length,
      atlas.postcards.length === 1 ? 'Postcard' : 'Postcards',
    );
    strip.update(spec, atlas);

    // Chronological offered order — no voting or ranking.
    const figs = atlas.postcards.map((card, i) => renderPostcardFigure(card, i));
    cardsGrid.replaceChildren(...figs);
    if (figs.length === 0) {
      cardsEmpty.hidden = false;
      cardsEmpty.textContent = isFrozen
        ? 'No postcards were offered on this day.'
        : 'No postcards offered yet today — press P to capture one and offer it here.';
    } else {
      cardsEmpty.hidden = true;
      cardsEmpty.textContent = '';
    }
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    strip.dispose();
    try {
      if (dialog.open) dialog.close();
    } catch {
      // Already closed.
    }
    dialog.remove();
    opts.onClose?.();
  };

  closeBtn.addEventListener('click', close);
  dialog.addEventListener('close', close);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') e.stopPropagation();
  });

  update(opts.atlas);
  doc.body.append(dialog);
  try {
    dialog.showModal();
  } catch {
    dialog.setAttribute('open', '');
  }

  return { element: dialog, update, close };
}
