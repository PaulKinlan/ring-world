import { runInNewContext, Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  adminPage,
  buildActivityAgentCliJoinCommand,
  buildActivityVisitUrl,
  buildCrashTagFilterHref,
  buildCrashTagRows,
  buildLogsActivityCommand,
  buildVisitWorldUrl,
  filterActivityRecords,
  filterWorldRecords,
  isValidCrashTagKey,
} from './admin-page.ts';

describe('adminPage Shared Worlds & AI Agents dashboard section', () => {
  it('renders valid XSS-safe HTML with Shared worlds tab, search filter, Visit World link, and rollback form (zero innerHTML)', () => {
    const html = adminPage('paul@example.com<script>alert(1)</script>', 'prod"quoted');

    // Escapes identity and env values safely
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
    expect(html).toContain('prod&#34;quoted');
    expect(html).toContain('<meta name="robots" content="noindex">');

    // Exposes Shared worlds tab, health summary endpoint, live search filter, Visit World links, and rollback
    expect(html).toContain("['worlds', 'Shared worlds']");
    expect(html).toContain("api('/world/summary')");
    expect(html).toContain('/world/rollback-edits');
    expect(html).toContain('/world/rollback');
    expect(html).toContain('Top Active Shared Worlds');
    expect(html).toContain('Top Active AI Agents');
    expect(html).toContain('1-Click Author Rollback');
    expect(html).toContain('Filter worlds & agents');
    expect(html).toContain('Visit World');
    expect(html).toContain('?flags=living-explore,live-presence,shared-edits');
    expect(html).toContain('noopener noreferrer');

    // Exposes Activity Observatory tab (/admin#activity), actor filter bar, v2 breakdowns,
    // Agent/MCP summary, live search, 1-click Copy CLI command, and Visit World deep links
    expect(html).toContain("['activity', 'Activity']");
    expect(html).toContain("api('/activity'");
    expect(html).toContain("'AI Agents'");
    expect(html).toContain("'Humans'");
    expect(html).toContain('Filter Live Multiplayer & AI-Agent Activity');
    expect(html).toContain('M3–M6 Feature Activity Breakdown');
    expect(html).toContain('data-activity-milestones');
    expect(html).toContain('Copy AI Agent CLI Join');
    expect(html).toContain('data-activity-copy-cli-join');
    expect(html).toContain('Agent & MCP Explorer Activity Summary');
    expect(html).toContain('Habitat Breakdown');
    expect(html).toContain('World Generator Breakdown');
    expect(html).toContain('Copy pnpm logs activity');
    expect(html).toContain('data-activity-copy-cmd');
    expect(html).toContain('activitySearch');
    expect(html).toContain('Recent Shared Activity Feed');
    expect(html).toContain("'/w/' + encodeURIComponent(k) + '?flags=shared-edits'");
    expect(html).toContain('@media (forced-colors: active)');
    expect(html).toContain(
      'nav a[aria-current], nav a[aria-current]:hover, nav a[aria-current]:focus-visible',
    );
    expect(html).toContain('.card-form button.danger:disabled');
    expect(html).toContain('.filter-group button[aria-pressed="true"]:focus-visible');
    expect(html).toContain('ButtonFace');
    expect(html).toContain('outline: 2px solid Highlight');

    // Exposes window.crashReport tags breakdown (?tag= filter links), crashReportsWithTags,
    // and LoAF summary (styleDuration/forcedStyleDuration/topScripts) + Perf attribution
    expect(html).toContain('window.crashReport tags');
    expect(html).toContain('tagged crash reports');
    expect(html).toContain('s.crashReportsWithTags');
    expect(html).toContain('s.crashTags');
    expect(html).toContain('s.loafSummary');
    expect(html).toContain('avgStyleDuration');
    expect(html).toContain('maxForcedStyleDuration');
    expect(html).toContain('Top LoAF scripts');
    expect(html).toContain('data-reports-tag-filter');
    expect(html).toContain('?tag=');
    expect(html).toContain('Style / Forced');
    expect(html).toContain('Script / Invoker');
    expect(html).toContain(
      'a, a:hover, a:focus-visible, .tag-chip, .tag-chip:hover, .tag-chip:focus-visible { color: LinkText; }',
    );

    // Strictly zero innerHTML / outerHTML / insertAdjacentHTML / document.write
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

    // Inline module script parses cleanly as valid JavaScript (catches template escaping bugs)
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    expect(match?.[1]).toBeTruthy();
    expect(() => new Script(match?.[1] ?? '')).not.toThrow();
  });

  it('builds safe Visit World URLs and rejects invalid ring keys', () => {
    expect(buildVisitWorldUrl('amber-hollow')).toBe(
      'https://arcward.app/w/amber-hollow?flags=living-explore,live-presence,shared-edits',
    );
    expect(buildVisitWorldUrl('island-three-banded')).toBe(
      'https://arcward.app/w/island-three-banded?flags=living-explore,live-presence,shared-edits',
    );
    expect(buildVisitWorldUrl('javascript:alert(1)')).toBeNull();
    expect(buildVisitWorldUrl('../etc/passwd')).toBeNull();
    expect(buildVisitWorldUrl('ring..escape')).toBeNull();
    expect(buildVisitWorldUrl('ring:colon')).toBeNull();
    expect(buildVisitWorldUrl('')).toBeNull();
  });

  it('builds safe Activity Visit World deep links and rejects invalid ring keys', () => {
    expect(buildActivityVisitUrl('amber-hollow')).toBe('/w/amber-hollow?flags=shared-edits');
    expect(buildActivityVisitUrl('island-three-banded')).toBe(
      '/w/island-three-banded?flags=shared-edits',
    );
    expect(buildActivityVisitUrl('javascript:alert(1)')).toBeNull();
    expect(buildActivityVisitUrl('../etc/passwd')).toBeNull();
    expect(buildActivityVisitUrl('ring..escape')).toBeNull();
    expect(buildActivityVisitUrl('ring:colon')).toBeNull();
    expect(buildActivityVisitUrl('')).toBeNull();
    expect(buildLogsActivityCommand({ ring: 'ring..escape' })).toBe('pnpm logs activity --remote');
    expect(buildLogsActivityCommand({ ring: 'ring:colon' })).toBe('pnpm logs activity --remote');
    expect(
      buildActivityAgentCliJoinCommand({
        ringKey: 'island-three-banded',
        generator: 'oneill-banded-v1',
        habitatType: 'oneill-option-b',
      }),
    ).toContain('--ring island-three-banded');
    expect(buildActivityAgentCliJoinCommand({ ringKey: 'ring..escape' })).toBeNull();
    expect(buildActivityAgentCliJoinCommand({ ringKey: 'ring:colon' })).toBeNull();
  });

  it('filters active shared worlds and AI agents case-insensitively by ringKey, generator, or agentId', () => {
    const rings = [
      {
        ringKey: 'island-three-banded',
        generator: 'oneill-banded-v1',
        ends: 'caps',
        hasAgentActivity: true,
      },
      { ringKey: 'amber-hollow', generator: 'ring-v1', ends: 'rim', hasAgentActivity: false },
    ];
    const agents = [{ authorId: 'agent:claude:scout-1' }, { authorId: 'agent:gemini:builder-2' }];

    expect(filterWorldRecords(rings, agents, '').rings).toHaveLength(2);
    expect(filterWorldRecords(rings, agents, 'oneill').rings.map((r) => r.ringKey)).toEqual([
      'island-three-banded',
    ]);
    expect(filterWorldRecords(rings, agents, 'claude').agents.map((a) => a.authorId)).toEqual([
      'agent:claude:scout-1',
    ]);
    expect(filterWorldRecords(rings, agents, 'AMBER').rings.map((r) => r.ringKey)).toEqual([
      'amber-hollow',
    ]);
  });

  it('builds safe copyable pnpm logs activity CLI commands and strips invalid ring keys', () => {
    expect(buildLogsActivityCommand()).toBe('pnpm logs activity --remote');
    expect(
      buildLogsActivityCommand({
        db: 'preview',
        ring: 'island-three-banded',
        author: 'agent',
        limit: 25,
      }),
    ).toBe(
      'pnpm logs activity --remote --preview --ring island-three-banded --author agent --limit 25',
    );
    // Rejects shell metacharacters in ring key cleanly
    expect(
      buildLogsActivityCommand({
        ring: 'amber; rm -rf /',
        author: 'human',
        limit: 50,
      }),
    ).toBe('pnpm logs activity --remote --author human');
  });

  it('filters /admin#activity worlds and entries case-insensitively by slug, generator, habitat, or author', () => {
    const worlds = [
      {
        ringKey: 'island-three-banded',
        generator: 'oneill-banded-v1',
        habitatType: 'oneill-option-b',
        habitatLabel: "O'Neill Option B",
      },
      {
        ringKey: 'caldera-ridge',
        generator: 'volcanic-caldera-v1',
        habitatType: 'open',
        habitatLabel: 'Open Ring',
      },
    ];
    const entries = [
      {
        ringKey: 'island-three-banded',
        authorId: 'agent:mcp-explorer:scout-1',
        authorType: 'agent',
        summary: 'build place (beacon-mount)',
        source: 'shared_edit',
      },
      {
        ringKey: 'caldera-ridge',
        authorId: 'explorer:paul',
        authorType: 'human',
        summary: 'cairn place (overlook)',
        source: 'world_op',
      },
    ];

    expect(filterActivityRecords(worlds, entries, '').worlds).toHaveLength(2);
    expect(filterActivityRecords(worlds, entries, 'option b').worlds.map((w) => w.ringKey)).toEqual(
      ['island-three-banded'],
    );
    expect(filterActivityRecords(worlds, entries, 'volcanic').worlds.map((w) => w.ringKey)).toEqual(
      ['caldera-ridge'],
    );
    expect(
      filterActivityRecords(worlds, entries, 'mcp-explorer').entries.map((e) => e.authorId),
    ).toEqual(['agent:mcp-explorer:scout-1']);
  });

  it('validates crashReport tag keys, builds safe ?tag= hash URLs, and sorts crashTags cleanly', () => {
    expect(isValidCrashTagKey('webgpu_vendor')).toBe(true);
    expect(isValidCrashTagKey('ring.id-1')).toBe(true);
    expect(isValidCrashTagKey('__proto__')).toBe(false);
    expect(isValidCrashTagKey('constructor')).toBe(false);
    expect(isValidCrashTagKey('prototype')).toBe(false);
    expect(isValidCrashTagKey('1bad')).toBe(false);
    expect(isValidCrashTagKey('bad:key')).toBe(false);
    expect(isValidCrashTagKey('a'.repeat(65))).toBe(false);

    expect(buildCrashTagFilterHref('webgpu_vendor', 'apple')).toBe(
      '#reports?tag=webgpu_vendor%3Aapple',
    );
    expect(buildCrashTagFilterHref('build_tier', undefined, { db: 'preview', since: '7d' })).toBe(
      '#reports?db=preview&since=7d&tag=build_tier',
    );
    expect(buildCrashTagFilterHref('__proto__', 'pollute')).toBeNull();
    expect(buildCrashTagFilterHref('vendor', 'x'.repeat(129))).toBeNull();

    const unsafeInput = JSON.parse(
      '{"__proto__":{"bad":99},"1invalid":{"ok":5},"vendor":{"apple":5,"mesa":2,"zero":0,"neg":-1},"world":{"amber-hollow":5}}',
    ) as Record<string, Record<string, number>>;
    expect(buildCrashTagRows(unsafeInput)).toEqual([
      { key: 'vendor', value: 'apple', count: 5, tagFilter: 'vendor:apple' },
      { key: 'world', value: 'amber-hollow', count: 5, tagFilter: 'world:amber-hollow' },
      { key: 'vendor', value: 'mesa', count: 2, tagFilter: 'vendor:mesa' },
    ]);
    expect(buildCrashTagRows(null)).toEqual([]);
  });

  it('executes inline admin module script cleanly for crashTags, ?tag= reports, and LoAF perf views', async () => {
    const html = adminPage('paul@example.com', 'dev');
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    expect(match?.[1]).toBeTruthy();

    class FakeNode {
      readonly tagName: string;
      readonly attributes = new Map<string, string>();
      readonly children: FakeNode[] = [];
      textContent = '';
      value = '';
      checked = false;
      open = false;
      id = '';
      className = '';
      onclick: ((ev: unknown) => unknown) | null = null;
      onchange: ((ev: unknown) => unknown) | null = null;
      onsubmit: ((ev: unknown) => unknown) | null = null;

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'value') this.value = String(v);
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null;
      }
      append(...nodes: (FakeNode | string)[]) {
        for (const n of nodes) {
          if (typeof n === 'string') {
            this.textContent += n;
            const txt = new FakeNode('#text');
            txt.textContent = n;
            this.children.push(txt);
          } else {
            this.children.push(n);
          }
        }
      }
      replaceChildren(...nodes: (FakeNode | string)[]) {
        this.children.length = 0;
        this.textContent = '';
        this.append(...nodes);
      }
      querySelector(sel: string): FakeNode | null {
        const matchCls = sel.startsWith('.') ? sel.slice(1) : null;
        const queue = [...this.children];
        while (queue.length) {
          const cur = queue.shift();
          if (!cur) continue;
          if (matchCls && cur.className.split(/\s+/).includes(matchCls)) return cur;
          if (!matchCls && cur.tagName.toLowerCase() === sel.toLowerCase()) return cur;
          queue.push(...cur.children);
        }
        return null;
      }
      allText(): string {
        return this.tagName === '#TEXT'
          ? this.textContent
          : this.children.map((c) => c.allText()).join(' ');
      }
      findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
        const out: FakeNode[] = [];
        if (pred(this)) out.push(this);
        for (const c of this.children) out.push(...c.findAll(pred));
        return out;
      }
    }

    const elementsById = new Map<string, FakeNode>();
    const makeControl = (id: string, value = '') => {
      const n = new FakeNode('input');
      n.id = id;
      n.value = value;
      elementsById.set(id, n);
      return n;
    };
    const mainEl = makeControl('main');
    makeControl('tabs');
    makeControl('db', 'prod');
    makeControl('since', '24h');
    makeControl('q', '');
    makeControl('auto');
    makeControl('refresh');

    const apiCalls: string[] = [];
    let rawHash = '#summary';
    const locationObj = {
      get hash() {
        return rawHash;
      },
      set hash(v: string) {
        const s = String(v);
        rawHash = s.startsWith('#') ? s : `#${s}`;
      },
    };
    const listeners = new Map<string, (() => unknown)[]>();
    const ctx = {
      Node: FakeNode,
      URLSearchParams,
      location: locationObj,
      document: {
        getElementById: (id: string) => elementsById.get(id) ?? null,
        createElement: (tag: string) => new FakeNode(tag),
      },
      addEventListener: (type: string, fn: () => unknown) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      setInterval: () => 1,
      clearInterval: () => {},
      fetch: async (url: string) => {
        apiCalls.push(url);
        const parsed = new URL(`https://example.test${url}`);
        let data: unknown = {};
        if (parsed.pathname === '/admin/api/errors') {
          data = {
            rows: [
              {
                id: 'err-ctx-1',
                last_seen: 1_700_000_000_000,
                first_seen: 1_700_000_000_000,
                count: 2,
                message: 'Mesh boom',
                stack: 'Error: Mesh boom',
                resolved_stack: null,
                data_json: JSON.stringify({
                  phase: 'sim',
                  note: '<img src=x onerror=alert(1)>',
                  breadcrumbs: [{ t: 10, msg: 'step-ok' }],
                }),
                data: {
                  phase: 'sim',
                  note: '<img src=x onerror=alert(1)>',
                  breadcrumbs: [{ t: 10, msg: 'step-ok' }],
                },
                thread: 'sim',
                build: 'dev',
                gpu: 'apple',
                address: '/r/amber-hollow',
                session: 'sess-ctx',
              },
            ],
            nextBefore: null,
          };
        } else if (parsed.pathname === '/admin/api/sessions/sess-ctx') {
          data = {
            session: {
              id: 'sess-ctx',
              started_at: 1_700_000_000_000,
              last_seen: 1_700_000_005_000,
              build: 'dev',
              address: '/r/amber-hollow',
              gpu: 'apple',
              ua_class: 'desktop',
            },
            errors: [
              {
                id: 'err-ctx-1',
                last_seen: 1_700_000_000_000,
                message: 'Mesh boom',
                stack: 'Error: Mesh boom',
                resolved_stack: null,
                data: {
                  phase: 'sim',
                  note: '<img src=x onerror=alert(1)>',
                  breadcrumbs: [{ t: 10, msg: 'step-ok' }],
                },
                thread: 'sim',
              },
            ],
            reports: [],
            events: [],
            spans: [],
            hists: [],
          };
        } else if (parsed.pathname === '/admin/api/summary') {
          data = {
            analyticsEngine: false,
            totals: {
              sessions: 4,
              errors: 1,
              errorHits: 2,
              reports: 3,
              events: 8,
              spans: 5,
              hists: 2,
            },
            reportsByType: [{ type: 'crash', n: 2 }],
            crashReportsWithTags: 2,
            crashTags: {
              vendor: { 'apple<script>alert(1)</script>': 2 },
              __proto__: { evil: 9 },
            },
            loafSummary: {
              count: 4,
              maxMs: 92.5,
              avgStyleDuration: 14.5,
              maxStyleDuration: 28,
              avgForcedStyleDuration: 4.25,
              maxForcedStyleDuration: 9.5,
              histograms: {
                'main.loaf.style': {
                  windows: 1,
                  samples: 4,
                  p50: 12,
                  p95: 25,
                  p99: 28,
                  max: 28,
                },
              },
              topScripts: [
                {
                  src: '/assets/sim-abc.js',
                  invoker: 'WID:window.postMessage',
                  count: 3,
                  totalMs: 120.5,
                  maxMs: 55,
                },
              ],
            },
            topErrors: [],
            builds: [],
            capabilities: {
              storagePersist: {
                attempts: 4,
                granted: 3,
                denied: 1,
                alreadyGranted: 1,
                unsupported: 0,
                error: 0,
                eventsTotal: 5,
                grantRatePct: 75,
                effectivePersistedPct: 80,
                byOutcome: [],
                byTrigger: [],
                byReason: [],
              },
              cpuPerformance: {
                samples: 4,
                supportedCount: 3,
                unsupportedCount: 1,
                supportRatePct: 75,
                byTier: [
                  { tier: 3, label: 'high', count: 2, sharePct: 50 },
                  { tier: 1, label: 'low', count: 1, sharePct: 25 },
                ],
                hardwareConcurrency: { samples: 3, min: 4, max: 16, avg: 8, distribution: [] },
              },
              computePressure: {
                sessions: 2,
                startEvents: 2,
                changeEvents: 1,
                transitionsMetric: 1,
                stateSamples: 10,
                avgLevel: 0.7,
                maxLevel: 2,
                byState: [
                  { state: 'nominal', level: 0, gaugeSamples: 6, eventReadings: 1, sharePct: 60 },
                  { state: 'serious', level: 2, gaugeSamples: 4, eventReadings: 1, sharePct: 40 },
                ],
                transitions: [{ from: 'nominal', to: 'serious', count: 1 }],
                bySource: [{ source: 'cpu', count: 3 }],
              },
              webgpuCompat: {
                probes: 3,
                compatOnlyCount: 2,
                coreSupportedCount: 0,
                noneFoundCount: 1,
                renderFatalTotal: 5,
                renderFatalEligible: 4,
                rescuableSharePct: 50,
                byCategory: [],
                byVendor: [],
                adapters: [],
              },
            },
          };
        } else if (parsed.pathname === '/admin/api/capabilities') {
          data = {
            db: 'prod',
            since: 1_700_000_000_000,
            countsSource: 'd1',
            sampledEventRows: 6,
            totalEventRows: 6,
            truncated: false,
            storagePersist: {
              attempts: 4,
              granted: 3,
              denied: 1,
              alreadyGranted: 1,
              unsupported: 0,
              error: 0,
              eventsTotal: 5,
              grantRatePct: 75,
              effectivePersistedPct: 80,
              byOutcome: [{ outcome: 'granted', count: 3, sharePct: 60 }],
              byTrigger: [
                {
                  trigger: 'auto',
                  attempts: 4,
                  granted: 3,
                  denied: 1,
                  alreadyGranted: 1,
                  unsupported: 0,
                  error: 0,
                  grantRatePct: 75,
                },
              ],
              byReason: [{ reason: 'world-saved', count: 3 }],
            },
            cpuPerformance: {
              samples: 4,
              supportedCount: 3,
              unsupportedCount: 1,
              supportRatePct: 75,
              byTier: [{ tier: 3, label: 'high', count: 2, sharePct: 50 }],
              hardwareConcurrency: {
                samples: 3,
                min: 4,
                max: 16,
                avg: 8,
                distribution: [{ cores: 8, count: 2 }],
              },
            },
            computePressure: {
              sessions: 2,
              startEvents: 2,
              changeEvents: 1,
              transitionsMetric: 1,
              stateSamples: 10,
              avgLevel: 0.7,
              maxLevel: 2,
              byState: [
                { state: 'nominal', level: 0, gaugeSamples: 6, eventReadings: 1, sharePct: 60 },
                { state: 'serious', level: 2, gaugeSamples: 4, eventReadings: 1, sharePct: 40 },
              ],
              transitions: [{ from: 'nominal', to: 'serious', count: 1 }],
              bySource: [{ source: 'cpu', count: 3 }],
            },
            webgpuCompat: {
              probes: 3,
              compatOnlyCount: 2,
              coreSupportedCount: 0,
              noneFoundCount: 1,
              renderFatalTotal: 5,
              renderFatalEligible: 4,
              rescuableSharePct: 50,
              byCategory: [{ category: 'no-adapter', renderFatal: 4, probes: 3, compatOnly: 2 }],
              byVendor: [{ vendor: 'intel', probes: 2, compatOnly: 2, coreSupported: 0 }],
              adapters: [
                {
                  vendor: 'intel<img src=x onerror=alert(1)>',
                  architecture: 'gen-12',
                  device: 'iris-xe',
                  description: 'Intel Iris Xe GLES',
                  probes: 2,
                  compatOnly: 2,
                  coreSupported: 0,
                },
              ],
            },
            recentEvents: [
              {
                received_at: 1_700_000_000_000,
                session: 'sess-1234',
                build: 'b1',
                name: 'web.gpu.compat',
                data: { compatOnly: true },
              },
            ],
          };
        } else if (parsed.pathname === '/admin/api/events') {
          data = { rows: [], next: null };
        } else if (parsed.pathname === '/admin/api/reports') {
          data = {
            rows: [
              {
                received_at: 1_700_000_000_000,
                type: 'crash',
                url: '/r/amber-hollow',
                user_agent_class: 'Chrome',
                body: { reason: 'unresponsive' },
                crashReport: { vendor: 'apple<script>alert(1)</script>', ring: 'amber-hollow' },
                build: 'b1',
                session: 'sess-1234',
              },
            ],
            next: null,
          };
        } else if (parsed.pathname === '/admin/api/spans') {
          data = { rows: [], next: null };
        } else if (parsed.pathname === '/admin/api/frames') {
          data = { budget: 16.6, source: 'd1', rows: [] };
        } else if (parsed.pathname === '/admin/api/slow') {
          data = {
            frames: [
              {
                t0: 1_700_000_000_000,
                kind: 'loaf',
                thread: 'main',
                name: 'loaf',
                ms: 82,
                styleDuration: 14.5,
                forcedStyleDuration: 4.25,
                scriptSource: '/assets/render.js',
                invoker: 'RAF',
                scripts: [{ src: '/assets/render.js', invoker: 'RAF', ms: 60 }],
                spans: [],
                session: 'sess-1234',
              },
            ],
          };
        }
        return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify(data) };
      },
      console,
    };

    runInNewContext(match?.[1] ?? '', ctx);
    await new Promise((r) => setTimeout(r, 20));

    // Summary rendered crashTags (?tag= link), crashReportsWithTags, loafSummary, and Chrome capabilities overview without XSS tags
    const summaryText = mainEl.allText();
    expect(summaryText).toContain('2 tagged reports');
    expect(summaryText).toContain('apple<script>alert(1)</script>');
    expect(summaryText).not.toContain('evil');
    expect(summaryText).toContain('14.50');
    expect(summaryText).toContain('9.50');
    expect(summaryText).toContain('main.loaf.style');
    expect(summaryText).toContain('/assets/sim-abc.js');
    expect(summaryText).toContain('WID:window.postMessage');
    expect(summaryText).toContain('Chrome capabilities');
    expect(summaryText).toContain('75.0%');
    expect(summaryText).toContain('2 (50.0%)');
    expect(mainEl.findAll((n) => n.tagName === 'SCRIPT')).toHaveLength(0);
    expect(
      mainEl.findAll((n) => n.getAttribute('data-capabilities-summary') !== null),
    ).toHaveLength(1);

    // Navigating to #capabilities fetches /admin/api/capabilities and renders all 4 sections safely
    const capLink = mainEl.findAll((n) => n.getAttribute('data-capabilities-link') !== null)[0];
    capLink?.onclick?.({ preventDefault: () => {} });
    expect(locationObj.hash).toContain('capabilities');
    for (const fn of listeners.get('hashchange') ?? []) await fn();
    await new Promise((r) => setTimeout(r, 20));
    expect(apiCalls.some((u) => u.includes('/admin/api/capabilities?'))).toBe(true);
    const capText = mainEl.allText();
    expect(capText).toContain('1. storage.persist() grant rates');
    expect(capText).toContain('2. navigator.cpuPerformance tiers');
    expect(capText).toContain('3. Compute Pressure states');
    expect(capText).toContain('4. WebGPU compatibility-mode probes');
    expect(capText).toContain('nominal -> serious');
    expect(capText).toContain('Intel Iris Xe GLES');
    expect(capText).toContain('intel<img src=x onerror=alert(1)>');
    expect(mainEl.findAll((n) => n.tagName === 'IMG')).toHaveLength(0);

    // Clicking a capability raw-event shortcut sets #events?q=... cleanly
    const compatEventsLink = mainEl.findAll(
      (n) => n.getAttribute('data-cap-event-link') === 'web.gpu.compat',
    )[0];
    compatEventsLink?.onclick?.({ preventDefault: () => {} });
    expect(locationObj.hash).toContain('events?');
    expect(locationObj.hash).toContain('q=web.gpu.compat');
    for (const fn of listeners.get('hashchange') ?? []) await fn();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      apiCalls.some((u) => u.includes('/admin/api/events?') && u.includes('name=web.gpu.compat')),
    ).toBe(true);

    // Return to #summary so the existing tag-link flow below runs cleanly
    locationObj.hash = '#summary?since=24h';
    for (const fn of listeners.get('hashchange') ?? []) await fn();
    await new Promise((r) => setTimeout(r, 20));

    const tagLinks = mainEl.findAll((n) => n.getAttribute('data-tag-filter') !== null);
    const exactFilterLink = tagLinks.find((n) =>
      (n.getAttribute('data-tag-filter') ?? '').startsWith('vendor:'),
    );
    expect(exactFilterLink?.getAttribute('href')).toContain('#reports?');
    expect(exactFilterLink?.getAttribute('href')).toContain('tag=vendor%3A');

    // Clicking the tag link navigates to #reports?tag=... and queries /admin/api/reports?tag=...
    let prevented = false;
    exactFilterLink?.onclick?.({
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(locationObj.hash).toContain('reports?');
    expect(locationObj.hash).toContain('tag=vendor%3A');
    for (const fn of listeners.get('hashchange') ?? []) await fn();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      apiCalls.some((u) => u.includes('/admin/api/reports?') && u.includes('tag=vendor%3A')),
    ).toBe(true);
    expect(mainEl.allText()).toContain('ring=amber-hollow');
    expect(mainEl.allText()).toContain('Clear tag');
    expect(mainEl.findAll((n) => n.getAttribute('data-reports-tag-filter') !== null)).toHaveLength(
      1,
    );

    // Perf view surfaces LoAF Style / Forced and Script / Invoker attribution
    locationObj.hash = '#perf?since=24h';
    for (const fn of listeners.get('hashchange') ?? []) await fn();
    await new Promise((r) => setTimeout(r, 20));
    const perfText = mainEl.allText();
    expect(perfText).toContain('style 14.50 ms / forced 4.25 ms');
    expect(perfText).toContain('/assets/render.js [RAF]');

    // Errors and session tabs surface collapsible scrubbed data_json context safely (#5509)
    for (const hash of ['#errors?since=24h', '#session/sess-ctx?db=prod']) {
      locationObj.hash = hash;
      for (const fn of listeners.get('hashchange') ?? []) await fn();
      await new Promise((r) => setTimeout(r, 20));
      const ctxDetails = mainEl.findAll((n) => n.getAttribute('data-error-context') !== null);
      expect(ctxDetails).toHaveLength(1);
      const tabText = mainEl.allText();
      expect(tabText).toContain('1 breadcrumb');
      expect(tabText).toContain('step-ok');
      expect(tabText).toContain('<img src=x onerror=alert(1)>');
      expect(mainEl.findAll((n) => n.tagName === 'IMG')).toHaveLength(0);
    }
  });
});
