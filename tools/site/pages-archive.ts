// Page renderer for the Player Changelog (`docs/changelog/index.html`).
import type { ChangelogEntry } from './parse-docs.ts';
import {
  APP_ORIGIN,
  escapeAttr,
  escapeHtml,
  renderChapterHero,
  renderLayout,
} from './templates.ts';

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
    eyebrow: '03 / Player Changelog',
    title: 'What changed on the ring',
    lead: 'Plain-English highlights for explorers visiting arcward.app — every milestone pairs what you can see or hear with a direct link to experience it live in WebGPU.',
    actionsHtml: `<a class="btn btn-primary" href="${escapeAttr(APP_ORIGIN)}/" target="_blank" rel="noopener noreferrer">Launch latest build &rarr;</a>
              <a class="btn btn-secondary" href="../architecture/">Explore Architecture &rarr;</a>`,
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
