// Shared HTML5 escaping and page layout templates for Arcward's static GitHub Pages site.
import { brandMarkSvg } from './diagrams.ts';

type NavKey = 'home' | 'architecture' | 'research' | 'decisions' | 'changelog';

interface PageLayoutOptions {
  readonly title: string;
  readonly description: string;
  readonly activeNav: NavKey;
  readonly depth: 0 | 1;
  readonly canonicalSubpath: string;
  readonly ogImageFile?: string;
  readonly bodyHtml: string;
}

const SITE_ORIGIN = 'https://paulkinlan.github.io/ring-world';
export const APP_ORIGIN = 'https://arcward.app';
export const REPO_URL = 'https://github.com/PaulKinlan/ring-world';

/** Escapes arbitrary text for safe insertion into HTML body nodes. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escapes attribute values cleanly. */
export function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/** Returns `./` at site root (`depth=0`) or `../` inside section folders (`depth=1`). */
function relPrefix(depth: 0 | 1): string {
  return depth === 0 ? './' : '../';
}

/** Renders a complete semantic HTML5 page with zero inline scripts and relative subpath URLs. */
export function renderLayout(opts: PageLayoutOptions): string {
  const prefix = relPrefix(opts.depth);
  const canonical = `${SITE_ORIGIN}/${opts.canonicalSubpath}`;
  const ogImage = `${SITE_ORIGIN}/site-assets/${opts.ogImageFile ?? 'hero-ringworld.jpg'}`;

  const navItems: ReadonlyArray<{
    readonly key: NavKey | 'goals';
    readonly label: string;
    readonly href: string;
  }> = [
    { key: 'goals', label: 'Goals', href: `${prefix}#goals` },
    { key: 'architecture', label: 'Architecture', href: `${prefix}architecture/` },
    { key: 'research', label: 'Benchmarks', href: `${prefix}research/` },
    { key: 'decisions', label: 'Decisions', href: `${prefix}decisions/` },
    { key: 'changelog', label: 'Changelog', href: `${prefix}changelog/` },
  ];

  const navLinks = navItems
    .map((item) => {
      const current = item.key === opts.activeNav ? ' aria-current="page"' : '';
      return `<a class="nav-link" href="${escapeAttr(item.href)}"${current}>${escapeHtml(item.label)}</a>`;
    })
    .join('\n          ');

  const homeHref = opts.depth === 0 ? './' : '../';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#070b14" />
    <title>${escapeHtml(opts.title)}</title>
    <meta name="description" content="${escapeAttr(opts.description)}" />
    <link rel="canonical" href="${escapeAttr(canonical)}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Arcward" />
    <meta property="og:title" content="${escapeAttr(opts.title)}" />
    <meta property="og:description" content="${escapeAttr(opts.description)}" />
    <meta property="og:url" content="${escapeAttr(canonical)}" />
    <meta property="og:image" content="${escapeAttr(ogImage)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeAttr(opts.title)}" />
    <meta name="twitter:description" content="${escapeAttr(opts.description)}" />
    <meta name="twitter:image" content="${escapeAttr(ogImage)}" />
    <link rel="stylesheet" href="${escapeAttr(`${prefix}site.css`)}" />
  </head>
  <body>
    <a class="skip-link" href="#main">Skip to main content</a>
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="${escapeAttr(homeHref)}"${opts.activeNav === 'home' ? ' aria-current="page"' : ''}>
          ${brandMarkSvg()}
          <span class="brand-name">Arcward</span>
        </a>
        <nav class="site-nav" aria-label="Primary">
          ${navLinks}
          <a class="nav-link nav-ext" href="${escapeAttr(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub</a>
        </nav>
      </div>
    </header>
    <main id="main">
${opts.bodyHtml}
    </main>
    <footer class="site-footer">
      <div class="footer-inner">
        <div class="footer-brand">
          <div class="footer-title">
            ${brandMarkSvg()}
            <span>Arcward</span>
          </div>
          <p class="footer-copy">
            Procedural orbital rings and closed spinning habitats rendered in raw WebGPU.
            Client-first, deterministic, and open source.
          </p>
        </div>
        <div class="footer-cols">
          <div class="footer-col">
            <h2>Explore</h2>
            <ul>
              <li><a href="${escapeAttr(APP_ORIGIN)}/" target="_blank" rel="noopener noreferrer">Launch on arcward.app</a></li>
              <li><a href="${escapeAttr(APP_ORIGIN)}/day/today" target="_blank" rel="noopener noreferrer">Ring of the Day</a></li>
              <li><a href="${escapeAttr(APP_ORIGIN)}/bench/phone/" target="_blank" rel="noopener noreferrer">Device Benchmark</a></li>
            </ul>
          </div>
          <div class="footer-col">
            <h2>Engineering</h2>
            <ul>
              <li><a href="${escapeAttr(`${prefix}architecture/`)}">Technical Architecture</a></li>
              <li><a href="${escapeAttr(`${prefix}research/`)}">Benchmarks &amp; LLM-WASM</a></li>
              <li><a href="${escapeAttr(`${prefix}decisions/`)}">Design Decisions</a></li>
              <li><a href="${escapeAttr(`${prefix}changelog/`)}">Player Changelog</a></li>
            </ul>
          </div>
          <div class="footer-col">
            <h2>Repository</h2>
            <ul>
              <li><a href="${escapeAttr(REPO_URL)}" target="_blank" rel="noopener noreferrer">PaulKinlan/ring-world</a></li>
              <li><a href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/README.md`)}" target="_blank" rel="noopener noreferrer">Living Design Docs</a></li>
              <li><a href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/64-perf-dashboard-and-hill-climbing.md`)}" target="_blank" rel="noopener noreferrer">Design 64 Perf Engine</a></li>
            </ul>
          </div>
        </div>
      </div>
      <div class="footer-bar">
        <span>Static GitHub Pages build from canonical repository docs &middot; 0 B client JavaScript</span>
        <a href="${escapeAttr(`${REPO_URL}/blob/main/docs/site-assets/README.md`)}" target="_blank" rel="noopener noreferrer">Editorial Visual Provenance</a>
      </div>
    </footer>
  </body>
</html>
`;
}

/** Renders a reusable chapter hero banner for inner pages (architecture, research, etc.). */
export function renderChapterHero(opts: {
  readonly eyebrow: string;
  readonly title: string;
  readonly lead: string;
  readonly imageSrc?: string;
  readonly imageAlt?: string;
  readonly actionsHtml?: string;
}): string {
  const media = opts.imageSrc
    ? `
      <figure class="chapter-plate">
        <img
          src="${escapeAttr(opts.imageSrc)}"
          alt="${escapeAttr(opts.imageAlt ?? '')}"
          width="1344"
          height="756"
          fetchpriority="high"
          decoding="async"
        />
      </figure>`
    : '';
  const actions = opts.actionsHtml ? `<div class="hero-actions">${opts.actionsHtml}</div>` : '';
  return `
      <section class="chapter-hero">
        <div class="container">
          <div class="chapter-head">
            <p class="eyebrow">${escapeHtml(opts.eyebrow)}</p>
            <h1>${escapeHtml(opts.title)}</h1>
            <p class="chapter-lead">${escapeHtml(opts.lead)}</p>
            ${actions}
          </div>${media}
        </div>
      </section>`;
}
