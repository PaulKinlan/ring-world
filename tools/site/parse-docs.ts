// Zero-dependency Markdown parsers for Arcward's canonical docs/ sources.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type DecisionCategory =
  | 'rendering'
  | 'worldgen'
  | 'architecture'
  | 'performance'
  | 'experience'
  | 'process';

export interface DecisionRecord {
  readonly slug: string;
  readonly file: string;
  readonly title: string;
  readonly date: string;
  readonly status: 'accepted' | 'proposed' | 'superseded';
  readonly decidedBy: string;
  readonly summary: string;
  readonly category: DecisionCategory;
}

export interface DecisionsSummary {
  readonly accepted: readonly DecisionRecord[];
  readonly proposedCount: number;
  readonly supersededCount: number;
  readonly totalCount: number;
}

export interface DesignDocEntry {
  readonly number: string;
  readonly file: string;
  readonly topic: string;
}

export interface ChangelogEntry {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly tryUrl: string;
  readonly tryLabel: string;
  readonly highlights: readonly string[];
  readonly milestone?: string;
}

const SKIP_DECISION_FILES = new Set(['README.md', '0000-template.md']);
const SAFE_TRY_URL_RE =
  /^\/(?:\?(?:[A-Za-z0-9_=&.,%-]+))?$|^\/(?:r|w|day)(?:\/[A-Za-z0-9._,~+-]+)*(?:\?[A-Za-z0-9_=&.,%+-]+)?$|^\/bench\/phone\/?$/;

/** Validates a Design 69 relative playable route on arcward.app. */
export function isSafeTryUrl(url: string): boolean {
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('/\\') || url.includes('..')) {
    return false;
  }
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return SAFE_TRY_URL_RE.test(url);
}

/** Strips lightweight inline Markdown formatting for clean plain-text excerpts. */
export function stripMarkdownInline(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 40 ? sliced.slice(0, lastSpace) : sliced).trimEnd()}…`;
}

function extractHeadingTitle(text: string, fallbackSlug: string): string {
  const m = /^#\s+(.+)$/m.exec(text);
  if (!m?.[1]) return fallbackSlug.replace(/-/g, ' ');
  return stripMarkdownInline(m[1]).replace(/^\d{4}\.\s+/, '');
}

function extractSectionSummary(text: string, sectionName: string): string {
  const headingRe = new RegExp(`^##\\s+${sectionName}\\b`, 'i');
  const lines = text.split(/\r?\n/);
  let inSection = false;
  let inCodeFence = false;
  const paragraphs: string[] = [];
  let current: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!inSection) {
      if (headingRe.test(trimmed)) inSection = true;
      continue;
    }
    if (/^##\s+/.test(trimmed)) break;
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    if (inCodeFence) continue;
    if (
      !trimmed ||
      trimmed.startsWith('|') ||
      trimmed.startsWith('###') ||
      trimmed.startsWith('>')
    ) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    current.push(trimmed.replace(/^(?:[-*]|\d+\.)\s+/, ''));
  }
  if (current.length > 0) paragraphs.push(current.join(' '));
  const best = paragraphs.find((p) => p.length > 24) ?? paragraphs[0] ?? '';
  return truncateText(stripMarkdownInline(best), 210);
}

function classifyDecision(file: string, title: string): DecisionCategory {
  const hay = `${file} ${title}`.toLowerCase();
  if (
    /\b(webgpu|render|sky|cloud|shadow|water|hdr|froxel|taa|post|surface|texture|pbr|visual|look|light|glass-hud|html-in-canvas|m15|serene|virga)\b/.test(
      hay,
    )
  ) {
    return 'rendering';
  }
  if (
    /\b(ring|worldgen|terrain|cave|climate|ecology|creature|fauna|living|biome|oneill|cylinder|seed|digging|building|migration|season|walkable|province|star|day-night)\b/.test(
      hay,
    )
  ) {
    return 'worldgen';
  }
  if (
    /\b(wasm|wat|detmath|perf|benchmark|observability|telemetry|console|budget|ratchet|hill-climb|hardware|minimum-hardware|memory)\b/.test(
      hay,
    )
  ) {
    return 'performance';
  }
  if (
    /\b(worker|thread|transport|cloudflare|hosting|deploy|domain|url|address|sim-render|multiplayer|presence|durable|admin|security|r2|pages|changelog|offline|mcp|client)\b/.test(
      hay,
    )
  ) {
    return 'architecture';
  }
  if (
    /\b(hud|ui|audio|sound|quiet-wonder|discovery|lore|name|tone|onboarding|a11y|accessibility|input|control|photo|postcard|first-ring|vista|lap)\b/.test(
      hay,
    )
  ) {
    return 'experience';
  }
  return 'process';
}

function inferDate(file: string, headerDate: string): string {
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(headerDate) ?? /^(\d{4}-\d{2}-\d{2})-/.exec(file);
  return iso?.[1] ?? '2026-12-07';
}

/** Parses every decision Markdown file in `docs/decisions/*.md`. */
export function parseDecisionsDir(repoRoot: string): DecisionsSummary {
  const dir = join(repoRoot, 'docs', 'decisions');
  if (!existsSync(dir)) {
    return { accepted: [], proposedCount: 0, supersededCount: 0, totalCount: 0 };
  }

  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !SKIP_DECISION_FILES.has(f))
    .sort();

  const accepted: DecisionRecord[] = [];
  let proposedCount = 0;
  let supersededCount = 0;

  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    const headLines = text.split(/\r?\n/).slice(0, 40);
    let rawStatus = '';
    let rawDate = '';
    let rawDecidedBy = '';
    for (const line of headLines) {
      if (!rawStatus) {
        const m = /^\s*(?:[-*]\s*)?(?:\*\*)?Status(?:\*\*)?\s*:\s*(.*)$/i.exec(line);
        if (m?.[1]) rawStatus = m[1].trim();
      }
      if (!rawDate) {
        const m = /^\s*(?:[-*]\s*)?(?:\*\*)?Date(?:\*\*)?\s*:\s*(.*)$/i.exec(line);
        if (m?.[1]) rawDate = m[1].trim();
      }
      if (!rawDecidedBy) {
        const m = /^\s*(?:[-*]\s*)?(?:\*\*)?Decided\s+by(?:\*\*)?\s*:\s*(.*)$/i.exec(line);
        if (m?.[1]) rawDecidedBy = m[1].trim();
      }
    }

    const lower = rawStatus.toLowerCase();
    if (lower.startsWith('proposed')) {
      proposedCount++;
      continue;
    }
    if (lower.startsWith('superseded')) {
      supersededCount++;
      continue;
    }
    if (!lower.startsWith('accepted')) continue;

    const slug = file.replace(/\.md$/, '');
    const title = extractHeadingTitle(text, slug);
    const summary =
      extractSectionSummary(text, 'Decision') ||
      extractSectionSummary(text, 'Context') ||
      'Accepted architectural decision recorded in the Arcward repository.';
    accepted.push({
      slug,
      file,
      title,
      date: inferDate(file, rawDate),
      status: 'accepted',
      decidedBy: stripMarkdownInline(rawDecidedBy || 'Paul'),
      summary,
      category: classifyDecision(file, title),
    });
  }

  accepted.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.file.localeCompare(a.file);
  });

  return {
    accepted,
    proposedCount,
    supersededCount,
    totalCount: accepted.length + proposedCount + supersededCount,
  };
}

/** Parses the canonical design-doc index table from `docs/design/README.md`. */
export function parseDesignIndex(repoRoot: string): readonly DesignDocEntry[] {
  const readmePath = join(repoRoot, 'docs', 'design', 'README.md');
  if (!existsSync(readmePath)) return [];
  const text = readFileSync(readmePath, 'utf8');
  const entries: DesignDocEntry[] = [];
  const rowRe = /^\|\s*\[(\d{2})-[^\]]+\]\(([^)]+\.md)\)\s*\|\s*(.+?)\s*\|$/gm;
  for (const m of text.matchAll(rowRe)) {
    const number = m[1];
    const file = m[2];
    const topic = m[3];
    if (!number || !file || !topic) continue;
    entries.push({
      number,
      file,
      topic: stripMarkdownInline(topic),
    });
  }
  return entries;
}

const FALLBACK_CHANGELOG: readonly ChangelogEntry[] = [
  {
    id: '2026-12-13-living-uniqueness-and-metal3-speedups',
    date: '2026-12-13',
    title: 'Modular fauna, alien canopies, diegetic horizon cues & Metal 3 pass budgets',
    summary:
      'Every ring now evolves its own Spore-style articulated fauna, 5 procedural alien canopy archetypes with PBR frond cards, 8 ring-native micro-ecologies governed by a Serenity Director, and horizon exploration cues — alongside major 1440p WebGPU, v128 SIMD, and cold-boot speedups.',
    category: 'world',
    tryUrl: '/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38',
    tryLabel: 'Explore the updated ring',
    highlights: [
      'Modular fauna anatomy & Nano Banana 3 UV skins + 6 alien surfaces and 4 frond cards',
      'Serenity Director & Options Life Density cap ambient micro-ecologies at <= 2 per vista (0.206 ms Metal 3)',
      '1440p Metal 3 coalescing (-97.5% hero landmarks to 0.064 ms, -63.6% cave lighting to 0.263 ms) & -79.6% cold-load JS URLs',
    ],
    milestone: 'Waves 38–41 / M3',
  },
  {
    id: '2026-12-12-serene-skies-and-lighter-graphics',
    date: '2026-12-12',
    title: 'Calmer skies and automatic lighter graphics',
    summary:
      'Default views now frame the orbital arch, shifting clouds, and coastline cleanly while keeping extra optical sky effects one click away and smoothly stepping down quality on laptops.',
    category: 'visuals',
    tryUrl: '/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38',
    tryLabel: 'Stand on the lake overlook',
    highlights: [
      'Uncluttered default sky framing the overhead orbital arch',
      '55 fewer optional render passes loaded on initial boot',
      'Four tuned quality tiers (Low / Medium / High / Ultra) hold 60 fps on laptops',
    ],
    milestone: 'M2 / M3',
  },
  {
    id: '2026-12-12-living-ring-seasons-and-wildlife',
    date: '2026-12-12',
    title: 'Living ring seasons, migrating wildlife, and spatial chorus',
    summary:
      'Ring provinces now shift colour through the year while migrating sky flocks, instanced ground fauna, and procedural AudioWorklet ambience respond to biome, altitude, and weather.',
    category: 'world',
    tryUrl: '/?flags=ecology,fauna',
    tryLabel: 'Explore living wildlife & seasons',
    highlights: [
      'Whole-ring seasonal tinting shared across terrain, trees, groundcover, and water',
      'Deterministic fauna herds and soaring flocks running at 60 Hz in WebAssembly',
      'GC-free procedural AudioWorklet footsteps, wind, surf, and biome ambience',
    ],
    milestone: 'M3',
  },
  {
    id: '2026-12-11-ring-of-the-day-and-shared-worlds',
    date: '2026-12-11',
    title: 'Ring of the Day and live shared habitats',
    summary:
      'Every day opens a fresh shared orbital habitat at /day/today with collaborative atlas surveys and postcards, alongside persistent /w/ shared worlds with cairns, echo-stones, and live presence.',
    category: 'multiplayer',
    tryUrl: '/day/today',
    tryLabel: "Visit today's Ring of the Day",
    highlights: [
      'Daily shared ring with collaborative survey discovery and archived galleries',
      'Hibernating Cloudflare Durable Objects keep idle shared worlds at $0 cost',
      'Solo rings (/ and /r/*) remain 100% client-side with zero server calls',
    ],
    milestone: 'M4',
  },
  {
    id: '2026-12-10-oneill-cylinders-and-closed-habitats',
    date: '2026-12-10',
    title: "Closed O'Neill cylinders and instant ring-class switching",
    summary:
      "Step inside closed spinning O'Neill cylinders with alternating land and mirrored window strips, distant end-cap mountain walls, and instant ring-class hopping without reloading the engine.",
    category: 'world',
    tryUrl: '/?flags=oneill-cylinder',
    tryLabel: "Enter an O'Neill cylinder",
    highlights: [
      'Parametric closed habitats with configurable land/window bands and mirrored sunbeams',
      'Four orbital scale presets from 1,000 km Bishop rings to 153M km great rings',
      'In-place client SPA ring hops complete in under 50 ms',
    ],
    milestone: 'M2',
  },
  {
    id: '2026-12-09-flycycles-gliders-and-digging',
    date: '2026-12-09',
    title: 'Gliders, flycycles, terrain digging, and modular shelters',
    summary:
      'Ride rising thermal columns across river valleys, skim oceans on high-speed craft, carve caves and terraced overlooks into the ring crust, and share portable world saves.',
    category: 'controls',
    tryUrl: '/?flags=craft,digging',
    tryLabel: 'Fly and sculpt the terrain',
    highlights: [
      'Thermal gliding, fast-travel transit tubes, and Coriolis-aware high-altitude flight',
      'Editable terrain volume and modular building parts saved locally or synced to /w/',
      'Device-aware keyboard labels, touch controls, and gamepad support',
    ],
    milestone: 'M2',
  },
  {
    id: '2026-12-08-stand-on-the-ring-in-webgpu',
    date: '2026-12-08',
    title: 'Stand on the ring in raw WebGPU',
    summary:
      'Initial launch of Arcward: physically based atmospheric scattering, a curved planetary arch overhead drawn from the same world function as the terrain beneath your boots, and shareable world URLs.',
    category: 'visuals',
    tryUrl: '/',
    tryLabel: 'Launch on arcward.app',
    highlights: [
      'Raw WebGPU renderer running in a dedicated worker with OffscreenCanvas',
      'Deterministic 0-ULP math shared across V8, SpiderMonkey, and JavaScriptCore',
      'Shareable coordinates and time-of-day encoded directly in the URL',
    ],
    milestone: 'M1 / M1.5',
  },
];

function parseSimpleYamlFrontmatter(text: string): Record<string, string | string[]> | null {
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) return null;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return null;
  const block = text.slice(4, end);
  const out: Record<string, string | string[]> = {};
  let currentListKey: string | null = null;
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '');
    if (!line.trim()) continue;
    const listMatch = /^\s+-\s+(.*)$/.exec(line);
    if (listMatch?.[1] && currentListKey) {
      const existing = out[currentListKey];
      const val = listMatch[1].trim().replace(/^["']|["']$/g, '');
      if (Array.isArray(existing)) existing.push(val);
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv?.[1]) continue;
    const key = kv[1];
    const val = (kv[2] ?? '').trim();
    if (!val) {
      out[key] = [];
      currentListKey = key;
    } else {
      currentListKey = null;
      out[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

/** Parses `docs/changelog/*.md` if present (Wave 37 ready), falling back to curated milestones. */
export function parseChangelogEntries(repoRoot: string): {
  readonly entries: readonly ChangelogEntry[];
  readonly source: 'docs/changelog' | 'milestones';
} {
  const dir = join(repoRoot, 'docs', 'changelog');
  if (!existsSync(dir)) {
    return { entries: FALLBACK_CHANGELOG, source: 'milestones' };
  }
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .reverse();
  if (files.length === 0) {
    return { entries: FALLBACK_CHANGELOG, source: 'milestones' };
  }

  const parsed: ChangelogEntry[] = [];
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    const fm = parseSimpleYamlFrontmatter(text);
    if (!fm) continue;
    const id = typeof fm.id === 'string' ? fm.id : file.replace(/\.md$/, '');
    const date = typeof fm.date === 'string' ? fm.date : inferDate(file, '');
    const title = typeof fm.title === 'string' ? fm.title : id;
    const summary = typeof fm.summary === 'string' ? fm.summary : '';
    const category = typeof fm.category === 'string' ? fm.category : 'world';
    const rawTryUrl = typeof fm.tryUrl === 'string' ? fm.tryUrl : '/';
    if (!isSafeTryUrl(rawTryUrl)) {
      throw new Error(`docs/changelog/${file}: unsafe tryUrl '${rawTryUrl}'`);
    }
    const tryLabel = typeof fm.tryLabel === 'string' ? fm.tryLabel : 'Try it on arcward.app';
    const highlights = Array.isArray(fm.highlights) ? fm.highlights : [];
    const milestone = typeof fm.milestone === 'string' ? fm.milestone : undefined;
    parsed.push({
      id,
      date,
      title,
      summary,
      category,
      tryUrl: rawTryUrl,
      tryLabel,
      highlights,
      ...(milestone ? { milestone } : {}),
    });
  }

  if (parsed.length === 0) {
    return { entries: FALLBACK_CHANGELOG, source: 'milestones' };
  }
  return { entries: parsed, source: 'docs/changelog' };
}
