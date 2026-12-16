// Landmarks, Featured Worlds, Header Badges, and Personal Bookmarks renderers (`#6926`).
import type { RingSpec } from '@arcward/core';
import { localizeShortcutLabel } from '../../keyboard-guards.ts';
import type { AtlasJourneyController } from '../journey-ui.ts';
import {
  type AtlasLandmarkEntry,
  type AtlasLandmarkFilter,
  buildAtlasLandmarks,
  buildBookmarkShareUrl,
  buildFeaturedWorlds,
  filterAtlasLandmarks,
  type RingAtlasBookmark,
  resolveAtlasGeneratorId,
  resolveAtlasHabitatBadge,
} from '../types.ts';
import type { AtlasDomRefs, AtlasTargetCoord } from './types.ts';
import { addChildren, mkBtn } from './utils.ts';

/** Updates the header generator and habitat badges for the active RingSpec. */
export function renderAtlasHeaderBadges(
  spec: RingSpec | undefined,
  refs: Pick<AtlasDomRefs, 'genBadgeEl' | 'habitatBadgeEl'>,
): void {
  if (refs.genBadgeEl) {
    refs.genBadgeEl.textContent = `Gen: ${resolveAtlasGeneratorId(spec)}`;
  }
  if (refs.habitatBadgeEl) {
    refs.habitatBadgeEl.textContent = resolveAtlasHabitatBadge(spec);
  }
}

interface RenderLandmarksParams {
  readonly doc: Document | null;
  readonly spec: RingSpec | undefined;
  readonly landmarkFilter: AtlasLandmarkFilter;
  readonly landmarkQuery: string;
  readonly refs: Pick<AtlasDomRefs, 'landmarkFilterBtns' | 'landmarkCountEl' | 'landmarkListEl'>;
  readonly onWarpLandmark: (lm: AtlasLandmarkEntry) => void;
  readonly onCopyPinLink: (lm: AtlasLandmarkEntry) => void;
  readonly onPlanLandmark: (lm: AtlasLandmarkEntry) => void;
}

/** Updates filter chip pressed states, landmark count readout, and landmark list cards. */
export function renderAtlasLandmarks(params: RenderLandmarksParams): void {
  const {
    doc,
    spec,
    landmarkFilter,
    landmarkQuery,
    refs,
    onWarpLandmark,
    onCopyPinLink,
    onPlanLandmark,
  } = params;
  for (const [id, btn] of refs.landmarkFilterBtns) {
    btn.setAttribute('aria-pressed', id === landmarkFilter ? 'true' : 'false');
  }
  const filtered = filterAtlasLandmarks(buildAtlasLandmarks(spec), landmarkFilter, landmarkQuery);
  if (refs.landmarkCountEl) {
    refs.landmarkCountEl.textContent = `${filtered.length} landmark${filtered.length === 1 ? '' : 's'}`;
  }
  if (!doc || !refs.landmarkListEl) return;
  refs.landmarkListEl.replaceChildren();
  if (filtered.length === 0) {
    const empty = doc.createElement('div');
    empty.className = 'aw-atlas-item-meta';
    empty.textContent = 'No landmarks match this filter or search query.';
    refs.landmarkListEl.appendChild(empty);
    return;
  }

  for (const lm of filtered) {
    const row = doc.createElement('div');
    row.className = 'aw-atlas-landmark-item';
    row.setAttribute('data-landmark-id', lm.id);
    row.setAttribute('data-landmark-category', lm.category);

    const info = doc.createElement('div');
    const headLine = doc.createElement('div');
    headLine.className = 'aw-atlas-row';
    const title = doc.createElement('span');
    title.className = 'aw-atlas-card-title';
    title.textContent = lm.title;
    const badge = doc.createElement('span');
    badge.className = 'aw-atlas-badge';
    badge.textContent = lm.badge;
    headLine.appendChild(title);
    headLine.appendChild(badge);

    const meta = doc.createElement('div');
    meta.className = 'aw-atlas-item-meta';
    meta.textContent = `${lm.summary} (s ${Math.round(lm.s)} m · u ${Math.round(lm.u)} m)`;
    info.appendChild(headLine);
    info.appendChild(meta);

    const btns = doc.createElement('div');
    btns.className = 'aw-atlas-row';
    addChildren(
      btns,
      mkBtn(
        doc,
        'Warp',
        'aw-atlas-btn aw-atlas-btn-primary',
        () => onWarpLandmark(lm),
        'warp-landmark',
      ),
      mkBtn(doc, 'Copy Pin Link', 'aw-atlas-btn', () => onCopyPinLink(lm), 'copy-pin-link'),
      mkBtn(doc, 'Plan Route', 'aw-atlas-btn', () => onPlanLandmark(lm), 'plan-landmark'),
    );
    addChildren(row, info, btns);
    refs.landmarkListEl.appendChild(row);
  }
}

interface RenderFeaturedParams {
  readonly doc: Document | null;
  readonly ringKey: string;
  readonly refs: Pick<AtlasDomRefs, 'featuredGridEl'>;
  readonly navigate: (url: string) => void;
  readonly resolveOrigin: () => string;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly setNotice: (msg: string) => void;
}

/** Rebuilds the Featured Worlds card grid inside the Atlas dialog. */
export function renderAtlasFeatured(params: RenderFeaturedParams): void {
  const { doc, ringKey, refs, navigate, resolveOrigin, copyText, setNotice } = params;
  if (!doc || !refs.featuredGridEl) return;
  refs.featuredGridEl.replaceChildren();
  for (const w of buildFeaturedWorlds(ringKey)) {
    const card = doc.createElement('div');
    card.className = 'aw-atlas-card';
    const head = doc.createElement('div');
    head.className = 'aw-atlas-card-head';
    const name = doc.createElement('span');
    name.className = 'aw-atlas-card-title';
    name.textContent = w.title;
    const badge = doc.createElement('span');
    badge.className = 'aw-atlas-badge';
    badge.textContent = w.badge;
    addChildren(head, name, badge);
    const desc = doc.createElement('p');
    desc.className = 'aw-atlas-desc';
    desc.textContent = w.description;
    const actions = doc.createElement('div');
    actions.className = 'aw-atlas-row';
    addChildren(
      actions,
      mkBtn(doc, 'Launch', 'aw-atlas-btn aw-atlas-btn-primary', () => navigate(w.url)),
      mkBtn(doc, 'Copy Link', 'aw-atlas-btn', () => {
        const origin = resolveOrigin();
        const full = origin ? `${origin}${w.url}` : w.url;
        void copyText(full).then((ok) => setNotice(ok ? `Copied link for ${w.title}.` : full));
      }),
    );
    addChildren(card, head, desc, actions);
    refs.featuredGridEl.appendChild(card);
  }
}

interface RenderBookmarksParams {
  readonly doc: Document | null;
  readonly win: Window | null;
  readonly bookmarks: readonly RingAtlasBookmark[];
  readonly refs: Pick<AtlasDomRefs, 'triggerBtn' | 'bookmarkListEl'>;
  readonly journeyCtrl: AtlasJourneyController | null;
  readonly navigate: (url: string) => void;
  readonly resolveOrigin: () => string;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly setNotice: (msg: string) => void;
  readonly onPlanBookmark: (target: AtlasTargetCoord, bookmarkId: string) => void;
  readonly onDeleteBookmark: (bookmarkId: string) => void;
}

/** Updates trigger count label, journey route candidates, and saved bookmark cards. */
export function renderAtlasBookmarks(params: RenderBookmarksParams): void {
  const {
    doc,
    win,
    bookmarks,
    refs,
    journeyCtrl,
    navigate,
    resolveOrigin,
    copyText,
    setNotice,
    onPlanBookmark,
    onDeleteBookmark,
  } = params;
  if (refs.triggerBtn) {
    refs.triggerBtn.textContent = `Atlas · ${bookmarks.length} (${localizeShortcutLabel('Alt+Shift+Z', win?.navigator)})`;
  }
  journeyCtrl?.refreshCandidates();
  if (!doc || !refs.bookmarkListEl) return;
  refs.bookmarkListEl.replaceChildren();
  if (bookmarks.length === 0) {
    const empty = doc.createElement('div');
    empty.className = 'aw-atlas-item-meta';
    empty.textContent = 'No personal bookmarks yet. Save your current ring view above.';
    refs.bookmarkListEl.appendChild(empty);
    return;
  }

  for (const bm of bookmarks) {
    const row = doc.createElement('div');
    row.className = 'aw-atlas-item';
    const info = doc.createElement('div');
    const title = doc.createElement('div');
    title.className = 'aw-atlas-card-title';
    title.textContent = bm.label;
    const meta = doc.createElement('div');
    meta.className = 'aw-atlas-item-meta';
    meta.textContent = `${bm.pathKind}/${bm.ringKey} · s ${Math.round(bm.s)}m · u ${Math.round(bm.u)}m · h ${Math.round(bm.h)}m`;
    addChildren(info, title, meta);
    const btns = doc.createElement('div');
    btns.className = 'aw-atlas-row';
    addChildren(
      btns,
      mkBtn(doc, 'Warp', 'aw-atlas-btn aw-atlas-btn-primary', () =>
        navigate(buildBookmarkShareUrl(bm)),
      ),
      mkBtn(doc, 'Copy URL', 'aw-atlas-btn', () => {
        const shareUrl = buildBookmarkShareUrl(bm, resolveOrigin());
        void copyText(shareUrl).then((ok) =>
          setNotice(ok ? `Copied share URL for "${bm.label}".` : shareUrl),
        );
      }),
      mkBtn(
        doc,
        'Plan Route',
        'aw-atlas-btn',
        () => onPlanBookmark({ s: bm.s, u: bm.u, h: bm.h, label: bm.label }, bm.id),
        'plan-bookmark',
      ),
      mkBtn(doc, 'Delete', 'aw-atlas-btn', () => onDeleteBookmark(bm.id)),
    );
    addChildren(row, info, btns);
    refs.bookmarkListEl.appendChild(row);
  }
}
