// Real Chromium DOM test for the report panel (task launch-player-reports, #5898): keyboard
// and pointer reachable, sends the chosen thing, and stays off solo /r/ pages.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachSharedDirectory } from '../shared-directory/boot.ts';
import { createSharedEditsClient } from '../shared-edits/client.ts';
import { SHARED_EDITS_DELTA_EVENT } from '../shared-edits/types.ts';
import { attachPlayerReports, PLAYER_REPORT_OPEN_EVENT } from './boot.ts';
import { REPORT_SENT_MESSAGE } from './model.ts';

const active: { stop(): void }[] = [];
afterEach(() => {
  while (active.length) active.pop()?.stop();
  localStorage.removeItem('arcward.report-hidden.v1');
});

function attach(sent: unknown[], pathname = '/w/amber-hollow') {
  const ctrl = attachPlayerReports(
    { spec: ringSpecFromName('amber-hollow').spec },
    {
      pathname,
      fetchFn: (async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, duplicate: false }, { status: 201 });
      }) as unknown as typeof fetch,
    },
  );
  active.push(ctrl);
  return ctrl;
}

describe('player report panel', () => {
  it('mounts nothing on a solo /r/ page', () => {
    const ctrl = attach([], '/r/amber-hollow');
    expect(ctrl.panel).toBeNull();
    expect(document.querySelector('.aw-report-trigger')).toBeNull();
  });

  it('reports a build by keyboard alone and tells the player what happens next', async () => {
    const sent: unknown[] = [];
    const ctrl = attach(sent);
    document.dispatchEvent(
      new CustomEvent(SHARED_EDITS_DELTA_EVENT, {
        detail: {
          reason: 'remote',
          ringKey: 'amber-hollow',
          op: {
            kind: 'build',
            action: 'place',
            entityId: 'wall-7',
            authorId: 'p_x',
            payload: { partKind: 'wall', material: 'glass' },
          },
        },
      }),
    );
    const client = createSharedEditsClient({
      sharedMode: true,
      ringKey: 'amber-hollow',
      circumferenceM: 262144,
      pollIntervalMs: 0,
      fetchFn: async () =>
        Response.json({
          snapshot: null,
          nextSeq: 2,
          ops: ['wall-7', 'wall-8'].map((entityId, i) => ({
            seq: i + 1,
            entityId,
            kind: 'build',
            action: 'place',
            clientOpId: `op-${i}`,
            authorId: 'p_x',
            authorKind: 'human',
            simTimeS: 50,
            createdAt: 1500,
            payload: {
              pos: { ts0: 0, s: 110, u: 10, h: 4 },
              partKind: 'wall',
              material: 'stone',
              yawDeg: 0,
            },
          })),
        }),
    });
    active.push(client);
    client.start();
    const chunk = { chunkX: 3, chunkY: 0, chunkZ: 0 };
    await client.pullChunk(chunk);
    expect(client.activeOps()).toHaveLength(2);
    const trigger = ctrl.panel?.trigger as HTMLButtonElement;
    expect(trigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const dialog = ctrl.panel?.dialog as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    const targets = [
      ...dialog.querySelectorAll<HTMLInputElement>('input[name="aw-report-target"]'),
    ];
    expect(targets.map((t) => t.parentElement?.textContent)).toEqual([
      'A glass wall placed by another explorer',
      'This world\'s name, "amber-hollow"',
    ]);
    expect(document.activeElement).toBe(targets[0]);
    // Movement keys typed into the dialog must not reach the game.
    let leaked = 0;
    const spy = () => {
      leaked += 1;
    };
    window.addEventListener('keydown', spy);
    await userEvent.keyboard('{Tab}{Space}');
    window.removeEventListener('keydown', spy);
    expect(leaked).toBe(0);
    const offensive = dialog.querySelector<HTMLInputElement>('input[value="offensive"]');
    expect(offensive?.checked).toBe(true);
    await userEvent.type(dialog.querySelector('textarea') as HTMLTextAreaElement, 'rude word');
    await userEvent.click(dialog.querySelector('.aw-report-send') as HTMLButtonElement);
    await expect
      .poll(() => dialog.querySelector('.aw-report-status')?.textContent)
      .toBe(REPORT_SENT_MESSAGE);
    expect(sent).toEqual([
      {
        kind: 'build',
        ringKey: 'amber-hollow',
        targetId: 'wall-7',
        reason: 'offensive',
        note: 'rude word',
      },
    ]);
    expect(client.activeOps().map((op) => op.entityId)).toEqual(['wall-8']);
    await client.pullChunk(chunk);
    expect(client.activeOps().map((op) => op.entityId)).toEqual(['wall-8']);
    expect(dialog.textContent).not.toContain('glass wall');
    expect(localStorage.getItem('arcward.report-hidden.v1')).toContain('wall-7');
    expect(localStorage.getItem('arcward.report-hidden.v1')).not.toContain('rude word');
    await userEvent.keyboard('{Escape}');
    expect(dialog.open).toBe(false);
  });

  it('hides a reported name in the open directory and on refresh, including duplicate reports', async () => {
    const directory = attachSharedDirectory({} as App, {
      pathname: '/w/hidden-ring',
      fetchFn: async () =>
        Response.json({ worlds: [{ ringKey: 'hidden-ring' }, { ringKey: 'other' }] }),
    });
    active.push(directory);
    directory.setOpen(true);
    await directory.refresh();
    expect(directory.entries).toHaveLength(2);
    const ctrl = attachPlayerReports(null, {
      pathname: '/w/hidden-ring',
      fetchFn: async () => Response.json({ duplicate: true }),
    });
    active.push(ctrl);
    ctrl.panel?.open();
    const dialog = ctrl.panel?.dialog as HTMLDialogElement;
    dialog.querySelector<HTMLInputElement>('input[value="spam"]')?.click();
    dialog.querySelector<HTMLFormElement>('form')?.requestSubmit();
    await expect.poll(() => directory.entries.map((e) => e.ringKey)).toEqual(['other']);
    expect(dialog.textContent).not.toContain('hidden-ring');
    await directory.refresh();
    expect(directory.entries.map((e) => e.ringKey)).toEqual(['other']);
  });

  it('opens on one thing when another panel asks', async () => {
    const ctrl = attach([]);
    document.dispatchEvent(
      new CustomEvent(PLAYER_REPORT_OPEN_EVENT, {
        detail: {
          kind: 'echo-stone',
          ringKey: 'amber-hollow',
          targetId: 'stone-1',
          label: 'An echo stone',
        },
      }),
    );
    const dialog = ctrl.panel?.dialog as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    const checked = dialog.querySelector<HTMLInputElement>(
      'input[name="aw-report-target"]:checked',
    );
    expect(checked?.parentElement?.textContent).toBe('An echo stone');
  });

  it('keeps a failed target visible for retry', async () => {
    const ctrl = attachPlayerReports(null, {
      pathname: '/w/retry-ring',
      fetchFn: async () => new Response(null, { status: 429 }),
    });
    active.push(ctrl);
    ctrl.panel?.open();
    const dialog = ctrl.panel?.dialog as HTMLDialogElement;
    dialog.querySelector<HTMLInputElement>('input[value="spam"]')?.click();
    dialog.querySelector<HTMLFormElement>('form')?.requestSubmit();
    await expect
      .poll(() => dialog.querySelector<HTMLButtonElement>('.aw-report-send')?.disabled)
      .toBe(false);
    ctrl.panel?.open();
    expect(dialog.textContent).toContain('retry-ring');
  });

  it('asks for a reason before sending', async () => {
    const sent: unknown[] = [];
    const ctrl = attach(sent);
    ctrl.panel?.open();
    const dialog = ctrl.panel?.dialog as HTMLDialogElement;
    (dialog.querySelector('form') as HTMLFormElement).requestSubmit();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
  });
});
