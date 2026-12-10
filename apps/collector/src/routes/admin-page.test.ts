import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  adminPage,
  buildActivityAgentCliJoinCommand,
  buildActivityVisitUrl,
  buildLogsActivityCommand,
  buildVisitWorldUrl,
  filterActivityRecords,
  filterWorldRecords,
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
});
