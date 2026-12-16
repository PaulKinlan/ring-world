// Passive gameplay evidence for the standalone UI trial. Never submit edits from the probe.
import type { Page } from 'playwright';
import { evaluateWritePolicy, isLocalHost } from './args.ts';
import type { TwoPlayerCliOptions } from './types.ts';

export function uiEnvironment(url: URL): 'dev' | 'preview' | null {
  if (url.username || url.password) return null;
  if (isLocalHost(url.hostname)) return 'dev';
  return url.protocol === 'https:' &&
    /^[a-z0-9-]+-arcward\.kinlan-test\.workers\.dev$/.test(url.host)
    ? 'preview'
    : null;
}

export function allowUiWrites(opts: TwoPlayerCliOptions, env: unknown): boolean {
  if (!opts.ok || opts.help || opts.requestedWriteMode !== 'write' || typeof env !== 'string')
    return false;
  return (
    uiEnvironment(new URL(opts.url)) === env && evaluateWritePolicy({ ...opts, health: { env } }).ok
  );
}

type Tool = 'build' | 'dig';
interface InputOp {
  kind: Tool;
  action: string;
  id: string;
}
export interface Observation extends InputOp {
  before: number;
  after: number;
}
const actions = { build: 'place', dig: 'carve' };

export function judgeStep(kind: Tool, id: string | undefined, remote: readonly Observation[]) {
  if (!id) return 'no-input-op';
  const match = remote.find(
    (op) => op.id === id && op.kind === kind && op.action === actions[kind],
  );
  if (!match) return 'no-peer-delta';
  return match.before >= 0 && match.after === match.before + 1 ? 'passed' : 'no-peer-ui-change';
}

interface Probe {
  shared: boolean;
  counts: Record<Tool, number>;
  inputs: InputOp[];
  remote: Observation[];
}
declare global {
  interface Window {
    twoPlayerTrial: Probe;
  }
}

// Serialized by Playwright. Only count tool updates nested in this exact delta's
// dispatch: another edit in the same snapshot must not turn a dropped edit green.
export function observeTools(): void {
  const probe: Probe = { shared: false, counts: { build: -1, dig: -1 }, inputs: [], remote: [] };
  window.twoPlayerTrial = probe;
  document.addEventListener('arcward:shared-edits-status', (event) => {
    const status = (event as CustomEvent).detail;
    probe.shared = status.active && status.sharedMode;
  });
  document.addEventListener('arcward:building-render', (event) => {
    probe.counts.build = (event as CustomEvent).detail.parts.count;
  });
  document.addEventListener('arcward:digging-state', (event) => {
    probe.counts.dig = (event as CustomEvent).detail.editCount;
  });
  document.addEventListener('arcward:shared-edits-op', (event) => {
    const { kind, action, clientOpId } = (event as CustomEvent).detail;
    probe.inputs.push({ kind, action, id: clientOpId });
  });
  document.addEventListener(
    'arcward:shared-edits-delta',
    (event) => {
      const { reason, op } = (event as CustomEvent).detail;
      if (reason !== 'remote' || op?.state !== 'confirmed') return;
      const kind: Tool = op.kind;
      const before = probe.counts[kind];
      const observation = { kind, action: op.action, id: op.clientOpId, before, after: before };
      probe.remote.push(observation);
    },
    true,
  );
}

// Installed after the tool's own document listener, unlike the capture listener above.
export function sampleAfterApply(kind: Tool): void {
  const probe = window.twoPlayerTrial;
  document.addEventListener('arcward:shared-edits-delta', (event) => {
    const { reason, op } = (event as CustomEvent).detail;
    const latest = probe.remote.at(-1);
    if (reason === 'remote' && op?.kind === kind && latest && latest.id === op.clientOpId) {
      latest.after = probe.counts[kind];
    }
  });
}

export async function exerciseControl(a: Page, b: Page, kind: Tool, opts: TwoPlayerCliOptions) {
  const timeout = opts.timeoutMs;
  const build = kind === 'build';
  const key = build ? 'b' : 'q';
  // The reticle container is a zero-size positioning anchor; its mark is visible.
  const panel = a.locator(build ? '.aw-bld-reticle-mark' : '.aw-digging-hud');
  const started = Date.now();
  let stage = 'tool readiness';
  try {
    await Promise.all(
      [a, b].map((page) =>
        page.waitForFunction(
          (tool) => {
            const probe = window.twoPlayerTrial;
            return probe.shared && probe.counts[tool] >= 0;
          },
          kind,
          { timeout, polling: 100 },
        ),
      ),
    );
    stage = 'open panel';
    await b.evaluate(sampleAfterApply, kind);
    await a.keyboard.press(`Shift+${key}`);
    await panel.waitFor({ state: 'visible', timeout });
    stage = 'press control';
    const offset = await a.evaluate(() => window.twoPlayerTrial.inputs.length);
    await a.keyboard.press(key);
    const input = await a.evaluate(
      ({ kind, action, offset }) =>
        window.twoPlayerTrial.inputs
          .slice(offset)
          .find((op) => op.kind === kind && op.action === action),
      { kind, action: actions[kind], offset },
    );
    stage = 'peer observation';
    if (input) {
      await b
        .waitForFunction(
          (id) => window.twoPlayerTrial.remote.some((op) => op.id === id),
          input.id,
          { timeout: opts.pollTimeoutMs, polling: 100 },
        )
        .catch((error) => {
          if (error.name !== 'TimeoutError') throw error;
        });
    }
    const remote = await b.evaluate(
      (id) => window.twoPlayerTrial.remote.filter((op) => op.id === id),
      input?.id,
    );
    return {
      status: judgeStep(kind, input?.id, remote),
      input,
      remote,
      elapsedMs: Date.now() - started,
      feedback: await a
        .locator(build ? '.aw-bld-reticle-label' : '.aw-digging-status')
        .allTextContents(),
    };
  } catch (error) {
    return {
      status: 'control-error',
      stage,
      error: String(error),
      elapsedMs: Date.now() - started,
    };
  } finally {
    if (await panel.isVisible().catch(() => false))
      await a.keyboard.press(`Shift+${key}`).catch(() => {});
  }
}
