import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  adminPage,
  buildActivityVisitUrl,
  buildVisitWorldUrl,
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

    // Exposes Activity Observatory tab (/admin#activity), actor filter bar, and Visit World deep links
    expect(html).toContain("['activity', 'Activity']");
    expect(html).toContain("api('/activity'");
    expect(html).toContain("'AI Agents'");
    expect(html).toContain("'Humans'");
    expect(html).toContain('Filter Live Multiplayer & AI-Agent Activity');
    expect(html).toContain('Recent Shared Activity Feed');
    expect(html).toContain("'/w/' + encodeURIComponent(k) + '?flags=shared-edits'");
    expect(html).toContain('@media (forced-colors: active)');
    expect(html).toContain('.filter-group button[aria-pressed="true"]');
    expect(html).toContain('HighlightText');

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
    expect(buildVisitWorldUrl('')).toBeNull();
  });

  it('builds safe Activity Visit World deep links and rejects invalid ring keys', () => {
    expect(buildActivityVisitUrl('amber-hollow')).toBe('/w/amber-hollow?flags=shared-edits');
    expect(buildActivityVisitUrl('island-three-banded')).toBe(
      '/w/island-three-banded?flags=shared-edits',
    );
    expect(buildActivityVisitUrl('javascript:alert(1)')).toBeNull();
    expect(buildActivityVisitUrl('../etc/passwd')).toBeNull();
    expect(buildActivityVisitUrl('foo..bar')).toBeNull();
    expect(buildActivityVisitUrl('foo:bar')).toBeNull();
    expect(buildActivityVisitUrl('')).toBeNull();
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
});
