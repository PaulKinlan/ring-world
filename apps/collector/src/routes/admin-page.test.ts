import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { adminPage } from './admin-page.ts';

describe('adminPage Shared Worlds & AI Agents dashboard section', () => {
  it('renders valid XSS-safe HTML with Shared worlds tab, /world/summary, and rollback form (zero innerHTML)', () => {
    const html = adminPage('paul@example.com<script>alert(1)</script>', 'prod"quoted');

    // Escapes identity and env values safely
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
    expect(html).toContain('prod&#34;quoted');
    expect(html).toContain('<meta name="robots" content="noindex">');

    // Exposes Shared worlds tab, health summary endpoint, and 1-click rollback endpoints
    expect(html).toContain("['worlds', 'Shared worlds']");
    expect(html).toContain("api('/world/summary')");
    expect(html).toContain('/world/rollback-edits');
    expect(html).toContain('/world/rollback');
    expect(html).toContain('Top Active Shared Worlds');
    expect(html).toContain('Top Active AI Agents');
    expect(html).toContain('1-Click Author Rollback');

    // Strictly zero innerHTML / outerHTML / insertAdjacentHTML / document.write
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

    // Inline module script parses cleanly as valid JavaScript (catches template escaping bugs)
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    expect(match?.[1]).toBeTruthy();
    expect(() => new Script(match?.[1] ?? '')).not.toThrow();
  });
});
