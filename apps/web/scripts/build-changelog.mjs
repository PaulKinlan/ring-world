// Zero-dependency static compiler turning `docs/changelog/*.md` into `/changelog`,
// `/changelog.xml` (RSS 2.0), and `/changelog.json` (`v: 1`) per Design 69 (#5626).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SITE_URL = 'https://arcward.app';
export const ALLOWED_CATEGORIES = [
  'world',
  'visuals',
  'audio',
  'performance',
  'multiplayer',
  'controls',
  'accessibility',
];

const CATEGORY_SET = new Set(ALLOWED_CATEGORIES);
const ALLOWED_FM_KEYS = new Set([
  'id',
  'date',
  'title',
  'summary',
  'category',
  'tryUrl',
  'tryLabel',
  'highlights',
  'milestone',
  'prs',
]);
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._,~+-]+$/;
const SAFE_QUERY_RE = /^[A-Za-z0-9_=&.,%+-]+$/;
const SAFE_IMAGE_URL = `${SITE_URL}/og.png`;

function hasControlChars(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c >= 0 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

export function escapeHtml(raw) {
  return String(raw)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeXml(raw) {
  return escapeHtml(raw);
}

/** Validates a same-origin allowlisted playable route for `tryUrl` (Design 69 §2.1). */
export function validateTryUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl || rawUrl.length > 256) {
    throw new Error('Invalid tryUrl: must be non-empty <= 256 chars');
  }
  if (
    hasControlChars(rawUrl) ||
    /\s/.test(rawUrl) ||
    !rawUrl.startsWith('/') ||
    rawUrl.startsWith('//') ||
    rawUrl.includes('\\') ||
    rawUrl.includes('..') ||
    rawUrl.includes('#')
  ) {
    throw new Error(`Unsafe tryUrl '${rawUrl}'`);
  }
  const qIdx = rawUrl.indexOf('?');
  const pathPart = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const queryPart = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';
  if (qIdx >= 0 && (!queryPart || !SAFE_QUERY_RE.test(queryPart))) {
    throw new Error(`Unsafe query in tryUrl '${rawUrl}'`);
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    throw new Error(`Malformed percent-encoding in tryUrl '${rawUrl}'`);
  }
  if (decodedPath.includes('..') || decodedPath.includes('\\') || hasControlChars(decodedPath)) {
    throw new Error(`Traversal in decoded tryUrl '${rawUrl}'`);
  }
  if (pathPart === '/') {
    if (queryPart) {
      for (const k of new URLSearchParams(queryPart).keys()) {
        if (k !== 'flags' && k !== 'q') {
          throw new Error(`Disallowed root query key '${k}' in tryUrl '${rawUrl}'`);
        }
      }
    }
    return rawUrl;
  }
  if (pathPart === '/bench/phone' || pathPart === '/bench/phone/') return rawUrl;
  const segs = pathPart.slice(1).split('/');
  if (segs[0] !== 'r' && segs[0] !== 'w' && segs[0] !== 'day') {
    throw new Error(`Route not in tryUrl allowlist: '${rawUrl}'`);
  }
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
      throw new Error(`Invalid path segment in tryUrl '${rawUrl}'`);
    }
  }
  for (const seg of decodedPath.slice(1).split('/').slice(1)) {
    if (seg === '.' || seg === '..') throw new Error(`Decoded traversal in tryUrl '${rawUrl}'`);
  }
  return rawUrl;
}

function isSafeBodyHref(href) {
  if (typeof href !== 'string' || !href || hasControlChars(href) || /\s/.test(href)) return false;
  const target = href.startsWith(`${SITE_URL}/`) ? href.slice(SITE_URL.length) : href;
  try {
    validateTryUrl(target);
    return true;
  } catch {
    return false;
  }
}

function applyEmphasis(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function formatPlainTextInline(escaped) {
  let out = '';
  let pos = 0;
  for (const m of escaped.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
    const idx = m.index ?? 0;
    if (idx > pos) out += applyEmphasis(escaped.slice(pos, idx));
    const label = applyEmphasis(m[1] ?? '');
    const href = (m[2] ?? '')
      .replaceAll('&amp;', '&')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'");
    out += isSafeBodyHref(href) ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
    pos = idx + m[0].length;
  }
  return pos < escaped.length ? out + applyEmphasis(escaped.slice(pos)) : out;
}

function renderInline(rawText) {
  const parts = String(rawText).split('`');
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? '';
    out +=
      i % 2 === 1 && i < parts.length - 1
        ? `<code>${escapeHtml(part)}</code>`
        : formatPlainTextInline(escapeHtml(part));
  }
  return out;
}

/** Renders safe Markdown subset (headings, paragraphs, lists, emphasis, inline code, safe links). */
export function renderSafeMarkdown(markdown) {
  const blocks = [];
  let para = [];
  let listType = null;
  let listItems = [];
  const flushPara = () => {
    if (para.length) blocks.push(`<p>${renderInline(para.join(' '))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (listItems.length && listType) {
      blocks.push(
        `<${listType}>${listItems.map((it) => `<li>${renderInline(it)}</li>`).join('')}</${listType}>`,
      );
    }
    listType = null;
    listItems = [];
  };
  for (const rawLine of String(markdown ?? '')
    .replaceAll('\r\n', '\n')
    .split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }
    const hMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (hMatch?.[2]) {
      flushPara();
      flushList();
      const lvl = Math.min(4, Math.max(3, (hMatch[1]?.length ?? 1) + 1));
      blocks.push(`<h${lvl}>${renderInline(hMatch[2])}</h${lvl}>`);
      continue;
    }
    const ulMatch = /^[-*]\s+(.*)$/.exec(trimmed);
    const olMatch = ulMatch ? null : /^\d+\.\s+(.*)$/.exec(trimmed);
    if (ulMatch?.[1] || olMatch?.[1]) {
      flushPara();
      const nextType = ulMatch ? 'ul' : 'ol';
      if (listType && listType !== nextType) flushList();
      listType = nextType;
      listItems.push((ulMatch?.[1] ?? olMatch?.[1]) || '');
      continue;
    }
    flushList();
    para.push(trimmed);
  }
  flushPara();
  flushList();
  return blocks.join('\n');
}

function unquoteScalar(raw) {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replaceAll("''", "'");
  }
  return s.replace(/\s+#.*$/, '').trim();
}

function parseFrontmatterBlock(block, ctx) {
  const out = Object.create(null);
  let activeListKey = null;
  for (const rawLine of block.split('\n')) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const listMatch = /^\s+-\s+(.*)$/.exec(rawLine);
    if (listMatch) {
      if (!activeListKey || !Array.isArray(out[activeListKey])) {
        throw new Error(`${ctx}: unexpected list item '${rawLine.trim()}'`);
      }
      out[activeListKey].push(unquoteScalar(listMatch[1] ?? ''));
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rawLine);
    if (!kv?.[1]) throw new Error(`${ctx}: malformed frontmatter line '${rawLine}'`);
    const key = kv[1];
    if (BLOCKED_KEYS.has(key) || !ALLOWED_FM_KEYS.has(key)) {
      throw new Error(`${ctx}: disallowed frontmatter key '${key}'`);
    }
    if (Object.hasOwn(out, key)) throw new Error(`${ctx}: duplicate frontmatter key '${key}'`);
    const val = (kv[2] ?? '').trim();
    if (!val) {
      if (key !== 'highlights' && key !== 'prs') {
        throw new Error(`${ctx}: key '${key}' requires a scalar value`);
      }
      out[key] = [];
      activeListKey = key;
    } else if (val.startsWith('[') && val.endsWith(']')) {
      activeListKey = null;
      const inner = val.slice(1, -1).trim();
      out[key] = inner ? inner.split(',').map((item) => unquoteScalar(item)) : [];
    } else {
      activeListKey = null;
      out[key] = unquoteScalar(val);
    }
  }
  return out;
}

function isValidIsoDate(date) {
  const m = ISO_DATE_RE.exec(date);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function readSingleLine(val, field, maxLen, ctx) {
  if (typeof val !== 'string' || !val.trim() || hasControlChars(val) || val.length > maxLen) {
    throw new Error(`${ctx}: invalid '${field}' (must be non-empty single-line <= ${maxLen})`);
  }
  return val.trim();
}

/** Parses and validates one `docs/changelog/*.md` entry cleanly. */
export function parseChangelogEntry(rawMarkdown, fileName = '') {
  const ctx = fileName || 'changelog-entry';
  const normalized = String(rawMarkdown ?? '').replaceAll('\r\n', '\n');
  if (!normalized.startsWith('---\n')) throw new Error(`${ctx}: missing opening '---'`);
  const endIdx = normalized.indexOf('\n---', 3);
  if (endIdx < 0) throw new Error(`${ctx}: missing closing '---'`);
  const fm = parseFrontmatterBlock(normalized.slice(4, endIdx), ctx);
  const bodyRaw = normalized.slice(endIdx + 4).replace(/^\n+/, '');

  const id = readSingleLine(fm.id, 'id', 96, ctx);
  if (!ID_RE.test(id)) throw new Error(`${ctx}: id '${id}' must be lowercase kebab-case`);
  if (fileName && id !== basename(fileName, '.md')) {
    throw new Error(`${ctx}: id '${id}' must match filename '${basename(fileName, '.md')}'`);
  }
  const date = readSingleLine(fm.date, 'date', 10, ctx);
  if (!isValidIsoDate(date)) throw new Error(`${ctx}: invalid ISO date '${date}'`);
  if (!id.startsWith(`${date}-`)) throw new Error(`${ctx}: id '${id}' must start with '${date}-'`);

  const title = readSingleLine(fm.title, 'title', 90, ctx);
  const summary = readSingleLine(fm.summary, 'summary', 220, ctx);
  const category = readSingleLine(fm.category, 'category', 32, ctx);
  if (!CATEGORY_SET.has(category)) throw new Error(`${ctx}: unsupported category '${category}'`);

  const tryUrl = fm.tryUrl !== undefined ? validateTryUrl(String(fm.tryUrl)) : undefined;
  let tryLabel;
  if (fm.tryLabel !== undefined) {
    if (!tryUrl) throw new Error(`${ctx}: tryLabel requires tryUrl`);
    tryLabel = readSingleLine(fm.tryLabel, 'tryLabel', 80, ctx);
  } else if (tryUrl) {
    tryLabel = 'Try it in Arcward';
  }

  const highlights = [];
  if (fm.highlights !== undefined) {
    if (!Array.isArray(fm.highlights) || fm.highlights.length < 1 || fm.highlights.length > 4) {
      throw new Error(`${ctx}: highlights must contain 1..4 items`);
    }
    fm.highlights.forEach((item, i) => {
      highlights.push(readSingleLine(item, `highlights[${i}]`, 120, ctx));
    });
  }
  const milestone =
    fm.milestone !== undefined ? readSingleLine(fm.milestone, 'milestone', 32, ctx) : undefined;
  let prs;
  if (fm.prs !== undefined) {
    if (!Array.isArray(fm.prs) || fm.prs.length > 20) {
      throw new Error(`${ctx}: prs must have <= 20 integers`);
    }
    prs = fm.prs.map((raw) => {
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) throw new Error(`${ctx}: invalid PR '${raw}'`);
      return n;
    });
  }

  return {
    id,
    date,
    title,
    summary,
    category,
    ...(tryUrl ? { tryUrl } : {}),
    ...(tryLabel ? { tryLabel } : {}),
    highlights,
    ...(milestone ? { milestone } : {}),
    ...(prs ? { prs } : {}),
    bodyHtml: renderSafeMarkdown(bodyRaw),
  };
}

const CHANGELOG_CSS = `:root{--aw-bg:#0a0d14;--aw-bg-strong:#0c111b;--aw-surface-hi:rgb(255 255 255/.06);--aw-line:rgb(255 255 255/.18);--aw-control-line:rgb(255 255 255/.28);--aw-control-bg:rgb(255 255 255/.09);--aw-control-hover:rgb(255 255 255/.18);--aw-text:#f3f6fb;--aw-dim:#c3ccdc;--aw-accent:#ffc872;--aw-accent-bg:rgb(255 200 114/.24);--aw-radius:12px}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:radial-gradient(ellipse at 50% -10%,rgb(255 200 114/.12),transparent 55%),var(--aw-bg);color:var(--aw-text);color-scheme:dark;font:400 16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
.skip-link{position:absolute;left:-999px;top:8px;background:var(--aw-bg-strong);color:var(--aw-text);padding:10px 14px;border:2px solid var(--aw-accent);border-radius:8px;z-index:20}
.skip-link:focus{left:12px}
a{color:var(--aw-accent);text-underline-offset:3px}
a:focus-visible,button:focus-visible{outline:2px solid var(--aw-accent);outline-offset:2px}
.wrap{max-width:860px;margin:0 auto;padding:20px 16px 56px}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding-bottom:18px;border-bottom:1px solid var(--aw-line)}
.brand{font-weight:700;letter-spacing:.08em;text-decoration:none;color:var(--aw-text)}
.nav{display:flex;flex-wrap:wrap;gap:8px}
.nav a,.btn-try{display:inline-flex;align-items:center;min-height:44px;border-radius:999px;color:var(--aw-text);text-decoration:none}
.nav a{padding:0 12px;border:1px solid var(--aw-control-line);background:var(--aw-control-bg);font-size:.9rem}
.nav a:hover,.btn-try:hover{background:var(--aw-control-hover)}
.hero{padding:26px 0 18px}
.hero h1{margin:0 0 8px;font-size:clamp(1.7rem,4vw,2.35rem);line-height:1.15}
.hero p{margin:0;color:var(--aw-dim);max-width:64ch}
.list{display:flex;flex-direction:column;gap:18px}
.entry-card{background:linear-gradient(180deg,var(--aw-surface-hi),transparent 55%),var(--aw-bg-strong);border:1px solid var(--aw-line);border-radius:var(--aw-radius);padding:20px}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:.85rem;color:var(--aw-dim);font-variant-numeric:tabular-nums;margin-bottom:8px}
.badge{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;border:1px solid var(--aw-control-line);font-size:.78rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--aw-text)}
.cat-world{border-style:solid;background:rgb(134 224 162/.14)}
.cat-visuals{border-style:dashed;background:rgb(255 200 114/.14)}
.cat-audio{border-style:solid;border-width:2px;background:rgb(196 181 253/.14)}
.cat-performance{border-style:dashed;border-width:2px;background:rgb(134 224 162/.14)}
.cat-multiplayer{border-style:dotted;background:rgb(160 198 255/.16)}
.cat-controls{border-style:double;border-width:2px;background:rgb(255 184 102/.14)}
.cat-accessibility{border-style:dotted;border-width:2px;background:rgb(255 200 114/.18)}
.badge-m{border-style:solid;border-color:var(--aw-accent);color:var(--aw-accent)}
.entry-card h2{margin:4px 0 8px;font-size:1.3rem;line-height:1.25}
.summary{margin:0 0 12px}
.highlights{margin:0 0 12px;padding-left:20px;color:var(--aw-dim)}
.highlights li+li{margin-top:4px}
.body{color:var(--aw-dim);font-size:.96rem}
.body p{margin:0 0 10px}
.body code{padding:1px 5px;border-radius:4px;background:var(--aw-control-bg);color:var(--aw-text);font-size:.9em}
.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:14px}
.btn-try{padding:0 16px;border:1px solid var(--aw-accent);background:var(--aw-accent-bg);font-weight:600}
.prs{font-size:.85rem;color:var(--aw-dim);font-variant-numeric:tabular-nums}
.foot{margin-top:32px;padding-top:16px;border-top:1px solid var(--aw-line);display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;color:var(--aw-dim);font-size:.9rem}
@media (prefers-contrast:more){:root{--aw-text:#fff;--aw-dim:#e4eaf5;--aw-line:rgb(255 255 255/.65);--aw-control-line:rgb(255 255 255/.85)}}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto;transition:none}}
@media (prefers-reduced-transparency:reduce){.entry-card{background:var(--aw-bg-strong)}}
@media (pointer:coarse){.nav a,.btn-try,.prs a{min-height:44px}}
@media (forced-colors:active){html,body,.entry-card{background:Canvas;color:CanvasText;border-color:CanvasText}.nav a,.btn-try{background:ButtonFace;color:ButtonText;border:1px solid ButtonText}.nav a:hover,.btn-try:hover{border-color:Highlight}a:focus-visible{outline:2px solid Highlight}}`;

function renderHtmlPage(entries) {
  const cards = entries
    .map((e) => {
      const ms = e.milestone ? `<span class="badge badge-m">${escapeHtml(e.milestone)}</span>` : '';
      const hl = e.highlights.length
        ? `<ul class="highlights">${e.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>`
        : '';
      const cta = e.tryUrl
        ? `<a class="btn-try" href="${escapeHtml(e.tryUrl)}">${escapeHtml(e.tryLabel ?? 'Try it in Arcward')} &rarr;</a>`
        : '';
      const prs = e.prs?.length
        ? `<span class="prs">PRs: ${e.prs.map((n) => `<a href="https://github.com/PaulKinlan/ring-world/pull/${n}">#${n}</a>`).join(', ')}</span>`
        : '';
      return `<article id="${escapeHtml(e.id)}" class="entry-card">
  <div class="meta"><time datetime="${escapeHtml(e.date)}">${escapeHtml(e.date)}</time><span class="badge cat-${escapeHtml(e.category)}">${escapeHtml(e.category)}</span>${ms}</div>
  <h2>${escapeHtml(e.title)}</h2>
  <p class="summary">${escapeHtml(e.summary)}</p>
  ${hl}${e.bodyHtml ? `<div class="body">${e.bodyHtml}</div>` : ''}${cta || prs ? `<div class="actions">${cta}${prs}</div>` : ''}
</article>`;
    })
    .join('\n');
  const desc =
    'Plain-English release notes for Arcward with direct links to explore skies, habitats, wildlife, and flight in WebGPU.';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark">
<title>Changelog — Arcward</title>
<meta name="description" content="${escapeHtml(desc)}">
<link rel="canonical" href="${SITE_URL}/changelog">
<link rel="alternate" type="application/rss+xml" title="Arcward Changelog RSS" href="/changelog.xml">
<link rel="alternate" type="application/json" title="Arcward Changelog JSON" href="/changelog.json">
<meta property="og:title" content="Arcward Changelog"><meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:type" content="website"><meta property="og:url" content="${SITE_URL}/changelog">
<meta property="og:image" content="${SAFE_IMAGE_URL}"><meta name="twitter:card" content="summary_large_image">
<style>${CHANGELOG_CSS}</style>
</head>
<body>
<a class="skip-link" href="#main">Skip to changelog entries</a>
<div class="wrap">
  <header class="top"><a class="brand" href="/">ARCWARD</a><nav class="nav" aria-label="Public pages"><a href="/">Play Arcward</a><a href="/benchmarks">Benchmarks</a><a href="/changelog.xml">RSS</a><a href="/changelog.json">JSON</a></nav></header>
  <section class="hero"><h1>What changed on the ring</h1><p>Curated player release notes compiled from docs/changelog/. Pick any update to jump straight into a ring vista.</p></section>
  <main id="main" class="list">\n${cards}\n  </main>
  <footer class="foot"><span>Arcward Ringworld Engine</span><span><a href="/">Play Arcward</a> &middot; <a href="/benchmarks">Benchmarks</a> &middot; <a href="/changelog.xml">RSS 2.0</a> &middot; <a href="/changelog.json">JSON v1</a></span></footer>
</div>
</body>
</html>\n`;
}

function renderRssXml(entries) {
  const newestDate = entries[0]?.date ?? '2026-12-08';
  const lastBuildDate = new Date(`${newestDate}T00:00:00Z`).toUTCString();
  const items = entries
    .map((e) => {
      const link = `${SITE_URL}/changelog#${e.id}`;
      const pubDate = new Date(`${e.date}T00:00:00Z`).toUTCString();
      const extraTry = e.tryUrl ? ` Try it: ${SITE_URL}${e.tryUrl}` : '';
      const hl = e.highlights.length ? ` — ${e.highlights.join('; ')}` : '';
      return `    <item><title>${escapeXml(e.title)}</title><link>${escapeXml(link)}</link><guid isPermaLink="true">${escapeXml(link)}</guid><pubDate>${escapeXml(pubDate)}</pubDate><category>${escapeXml(e.category)}</category><description>${escapeXml(`${e.summary}${hl}${extraTry}`)}</description></item>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Arcward Changelog</title>
    <link>${SITE_URL}/changelog</link>
    <description>Plain-English release notes and live WebGPU ringworld links for Arcward.</description>
    <language>en</language>
    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>
    <atom:link href="${SITE_URL}/changelog.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>\n`;
}

function renderJsonFeed(entries) {
  return `${JSON.stringify(
    {
      v: 1,
      siteUrl: SITE_URL,
      feedUrl: `${SITE_URL}/changelog.json`,
      rssUrl: `${SITE_URL}/changelog.xml`,
      entries: entries.map((e) => ({
        id: e.id,
        date: e.date,
        title: e.title,
        summary: e.summary,
        category: e.category,
        url: `${SITE_URL}/changelog#${e.id}`,
        ...(e.tryUrl ? { tryUrl: e.tryUrl } : {}),
        ...(e.tryLabel ? { tryLabel: e.tryLabel } : {}),
        highlights: e.highlights,
        ...(e.milestone ? { milestone: e.milestone } : {}),
        bodyHtml: e.bodyHtml,
        ...(e.prs ? { prs: e.prs } : {}),
      })),
    },
    null,
    2,
  )}\n`;
}

/** Reads `docs/changelog/*.md`, validates every entry, and returns static HTML/RSS/JSON outputs. */
export function buildChangelogArtifacts(repoRoot) {
  const dir = join(repoRoot, 'docs', 'changelog');
  const entries = [];
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .sort()) {
      entries.push(parseChangelogEntry(readFileSync(join(dir, file), 'utf8'), file));
    }
  }
  entries.sort((a, b) =>
    a.date !== b.date ? b.date.localeCompare(a.date) : b.id.localeCompare(a.id),
  );
  return {
    entries,
    html: renderHtmlPage(entries),
    xml: renderRssXml(entries),
    json: renderJsonFeed(entries),
  };
}

/** Writes `changelog/index.html`, `changelog.xml`, and `changelog.json` into `distDir`. */
export function writeChangelogDist(repoRoot, distDir) {
  const { entries, html, xml, json } = buildChangelogArtifacts(repoRoot);
  const changelogDir = join(distDir, 'changelog');
  mkdirSync(changelogDir, { recursive: true });
  writeFileSync(join(changelogDir, 'index.html'), html, 'utf8');
  writeFileSync(join(distDir, 'changelog.xml'), xml, 'utf8');
  writeFileSync(join(distDir, 'changelog.json'), json, 'utf8');
  return {
    count: entries.length,
    htmlBytes: Buffer.byteLength(html, 'utf8'),
    xmlBytes: Buffer.byteLength(xml, 'utf8'),
    jsonBytes: Buffer.byteLength(json, 'utf8'),
  };
}

if (
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const webRoot = resolve(import.meta.dirname, '..');
  const res = writeChangelogDist(resolve(webRoot, '../..'), join(webRoot, 'dist'));
  process.stdout.write(
    `[changelog] wrote ${res.count} entries (${res.htmlBytes} B HTML, ${res.xmlBytes} B XML, ${res.jsonBytes} B JSON)\n`,
  );
}
