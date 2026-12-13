// Page renderers for the Decisions Archive (`docs/decisions/index.html`)
// and Player Changelog (`docs/changelog/index.html`).
import type {
  ChangelogEntry,
  DecisionCategory,
  DecisionRecord,
  DecisionsSummary,
} from './parse-docs.ts';
import {
  APP_ORIGIN,
  escapeAttr,
  escapeHtml,
  REPO_URL,
  renderChapterHero,
  renderLayout,
} from './templates.ts';

const CATEGORY_META: ReadonlyArray<{
  readonly key: DecisionCategory;
  readonly label: string;
}> = [
  { key: 'rendering', label: 'Rendering & Visual Direction' },
  { key: 'worldgen', label: 'Worldgen, Physics & Living Ring' },
  { key: 'performance', label: 'Performance, Determinism & WASM' },
  { key: 'architecture', label: 'Architecture, Workers & Edge' },
  { key: 'experience', label: 'Discovery, Audio & Accessibility' },
  { key: 'process', label: 'Parallel Development & Governance' },
];

const SPOTLIGHT_SLUGS = new Set([
  '0002-webgpu',
  '2026-12-12-quiet-wonder-discovery-loop',
  '2026-12-12-observability-hardening-no-console-patch',
  '2026-12-13-full-game-benchmark-coverage-and-wasm-lifecycle',
  '2026-12-13-public-changelog-and-benchmarks',
  '2026-12-13-github-pages-static-homepage',
]);

function renderDecisionCard(d: DecisionRecord): string {
  const ghUrl = `${REPO_URL}/blob/main/docs/decisions/${d.file}`;
  return `
              <article class="decision-card">
                <div class="card-meta">
                  <time class="num" datetime="${escapeAttr(d.date)}">${escapeHtml(d.date)}</time>
                  <span class="tag tag-keep">accepted</span>
                </div>
                <h3>${escapeHtml(d.title)}</h3>
                <p>${escapeHtml(d.summary)}</p>
                <a class="decision-link mono" href="${escapeAttr(ghUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(d.file)} &rarr;</a>
              </article>`;
}

/** Renders `docs/decisions/index.html` straight from `docs/decisions/*.md`. */
export function renderDecisionsPage(summary: DecisionsSummary): string {
  const spotlights = summary.accepted.filter((d) => SPOTLIGHT_SLUGS.has(d.slug));
  const byCategory = new Map<DecisionCategory, DecisionRecord[]>();
  for (const meta of CATEGORY_META) byCategory.set(meta.key, []);
  for (const d of summary.accepted) {
    byCategory.get(d.category)?.push(d);
  }

  const anchorPills = CATEGORY_META.map((meta) => {
    const count = byCategory.get(meta.key)?.length ?? 0;
    return `<a class="anchor-pill" href="#cat-${escapeAttr(meta.key)}"><span>${escapeHtml(meta.label)}</span><span class="num">(${escapeHtml(String(count))})</span></a>`;
  }).join('\n            ');

  const groupsHtml = CATEGORY_META.map((meta, idx) => {
    const list = byCategory.get(meta.key) ?? [];
    const openAttr = idx < 2 ? ' open' : '';
    return `
          <details id="cat-${escapeAttr(meta.key)}" class="decision-group"${openAttr}>
            <summary>
              <span>${escapeHtml(meta.label)}</span>
              <span class="num">${escapeHtml(String(list.length))} records</span>
            </summary>
            <div class="decision-list">${list.map(renderDecisionCard).join('')}
            </div>
          </details>`;
  }).join('');

  const bodyHtml = `${renderChapterHero({
    eyebrow: '03 / Architectural Decision Archive',
    title: `${summary.accepted.length} accepted decisions — written in the repo`,
    lead: 'Nothing important in Arcward lives only in a chat thread. Every constraint accepted by Paul is committed under docs/decisions/ and compiled directly into this browsable archive with zero JavaScript.',
    actionsHtml: `<a class="btn btn-secondary" href="${escapeAttr(`${REPO_URL}/tree/main/docs/decisions`)}" target="_blank" rel="noopener noreferrer">Browse docs/decisions/ on GitHub &rarr;</a>
              <a class="btn btn-ghost" href="../changelog/">View Player Changelog &rarr;</a>`,
  })}

      <section class="section">
        <div class="container">
          <div class="grid-4">
            <article class="kpi-card">
              <span class="kpi-label">Accepted Decisions</span>
              <span class="kpi-value">${escapeHtml(String(summary.accepted.length))}</span>
              <span class="kpi-note">Paul-approved constraints live in code</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Proposed Records</span>
              <span class="kpi-value">${escapeHtml(String(summary.proposedCount))}</span>
              <span class="kpi-note">Reversible explorations awaiting review</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Superseded</span>
              <span class="kpi-value">${escapeHtml(String(summary.supersededCount))}</span>
              <span class="kpi-note">Preserved in history, never silently edited</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Total Logged</span>
              <span class="kpi-value">${escapeHtml(String(summary.totalCount))}</span>
              <span class="kpi-note">Enforced by tools/check/src/decisions.ts</span>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Foundational Highlights</p>
              <h2>Choices that define Arcward</h2>
            </div>
          </div>
          <div class="grid-3">${spotlights.map(renderDecisionCard).join('')}
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Complete Accepted Index</p>
              <h2>Browse by engineering domain</h2>
              <p class="lead">
                Jump directly to a domain below. Expand any section to inspect titles, dates, summaries, and direct GitHub source links.
              </p>
              <nav class="anchor-pills" aria-label="Decision categories">
            ${anchorPills}
              </nav>
            </div>
          </div>${groupsHtml}
        </div>
      </section>`;

  return renderLayout({
    title: 'Design Decisions — Arcward',
    description: `Browsable archive of Arcward's ${summary.accepted.length} accepted architectural decisions compiled directly from docs/decisions/*.md.`,
    activeNav: 'decisions',
    depth: 1,
    canonicalSubpath: 'decisions/',
    ogImageFile: 'hero-ringworld.jpg',
    bodyHtml,
  });
}

/** Renders `docs/changelog/index.html` from `docs/changelog/*.md` (Wave 37 ready) or milestones. */
export function renderChangelogPage(
  entries: readonly ChangelogEntry[],
  source: 'docs/changelog' | 'milestones',
): string {
  const cardsHtml = entries
    .map((entry) => {
      const bullets =
        entry.highlights.length > 0
          ? `<ul class="release-bullets">${entry.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>`
          : '';
      const milestoneBadge = entry.milestone
        ? `<span class="tag tag-wasm">${escapeHtml(entry.milestone)}</span>`
        : '';
      const tryHref = `${APP_ORIGIN}${entry.tryUrl}`;
      return `
            <div class="release-wrap">
              <article id="${escapeAttr(entry.id)}" class="release-card">
                <div>
                  <div class="card-meta">
                    <time class="num" datetime="${escapeAttr(entry.date)}">${escapeHtml(entry.date)}</time>
                    <div>
                      <span class="tag tag-ts">${escapeHtml(entry.category)}</span>
                      ${milestoneBadge}
                    </div>
                  </div>
                  <h2>${escapeHtml(entry.title)}</h2>
                  <p class="lead">${escapeHtml(entry.summary)}</p>
                  ${bullets}
                </div>
                <div>
                  <a class="btn btn-primary" href="${escapeAttr(tryHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.tryLabel)} &rarr;</a>
                </div>
              </article>
            </div>`;
    })
    .join('');

  const sourceNote =
    source === 'docs/changelog'
      ? 'Compiled directly from canonical one-file-per-entry release notes in docs/changelog/.'
      : 'Curated plain-English milestones grounded in shipped releases (automatically ingests docs/changelog/*.md as Wave 37 entries land).';

  const bodyHtml = `${renderChapterHero({
    eyebrow: '04 / Player Changelog',
    title: 'What changed on the ring',
    lead: 'Plain-English highlights for explorers visiting arcward.app — every milestone pairs what you can see or hear with a direct link to experience it live in WebGPU.',
    actionsHtml: `<a class="btn btn-primary" href="${escapeAttr(APP_ORIGIN)}/" target="_blank" rel="noopener noreferrer">Launch latest build &rarr;</a>
              <a class="btn btn-secondary" href="../decisions/">Browse Technical Decisions &rarr;</a>`,
  })}

      <section class="section">
        <div class="container">
          <div class="release-stack">${cardsHtml}
          </div>
          <p class="source-note">
            ${escapeHtml(sourceNote)}
          </p>
        </div>
      </section>`;

  return renderLayout({
    title: 'Player Changelog — Arcward',
    description:
      'Human-readable milestones and release highlights for Arcward with clickable deep links to experience new skies, seasons, O’Neill cylinders, and shared rings on arcward.app.',
    activeNav: 'changelog',
    depth: 1,
    canonicalSubpath: 'changelog/',
    ogImageFile: 'hero-ringworld.jpg',
    bodyHtml,
  });
}
