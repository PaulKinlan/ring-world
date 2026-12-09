import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CRAFT_PROFILES,
  evaluateBoostFlight,
  mountFlightBoostLab,
  renderTrajectorySvg,
  RING_PRESETS,
  runFlightPhysicsBenchmark,
} from './main.ts';

class StubNode {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: StubNode[] = [];
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  textContent = '';
  value = '';

  constructor(tag: string) {
    this.tagName = tag;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: StubNode): StubNode {
    this.children.push(child);
    return child;
  }

  append(...nodes: StubNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: StubNode[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn({});
  }

  walkAll(pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.walkAll(pred, out);
    return out;
  }
}

test('evaluateBoostFlight computes exact spinward vs anti-spinward delta-g, Coriolis & scale height', () => {
  const bishop = RING_PRESETS[2];
  const great = RING_PRESETS[0];
  assert.ok(bishop && great);

  const anti = evaluateBoostFlight(bishop, 600, 0, 'anti-spinward');
  const spin = evaluateBoostFlight(bishop, 600, 0, 'spinward');

  assert.ok(anti.telemetry.effectiveG < 1.0);
  assert.ok(anti.telemetry.deltaG < 0);
  assert.ok(spin.telemetry.effectiveG > 1.0);
  assert.ok(spin.telemetry.deltaG > 0);
  assert.ok(Math.abs(anti.telemetry.scaleHeightM - 8500) < 1e-6);

  // On a Bishop Ring (R = 1,000 km), rim speed = sqrt(9.80665 * 1e6) ~= 3131.56 m/s
  assert.ok(Math.abs(bishop.rimWallHeightM - 102_000) < 1);
  assert.ok(Math.abs(anti.telemetry.weightlessAntiSpinSpeedMps - 3131.557) < 0.05);

  const climb = evaluateBoostFlight(bishop, 900, 35, 'anti-spinward');
  assert.ok(climb.telemetry.coriolisAccelMs2 > 0);
  assert.ok(climb.telemetry.apexAltM > 10_000);
  assert.ok(climb.points.length >= 2);
});

test('runFlightPhysicsBenchmark & renderTrajectorySvg build deterministic trajectories and SVG polylines', () => {
  let fakeNow = 0;
  const bench = runFlightPhysicsBenchmark({
    rounds: 50,
    now: () => {
      fakeNow += 0.2;
      return fakeNow;
    },
  });
  assert.equal(bench.rounds, 50);
  assert.ok(bench.totalMs > 0);
  assert.ok(bench.perCallMs > 0);

  const doc = {
    createElementNS: (_ns: string, tag: string) => new StubNode(tag),
    createElement: (tag: string) => new StubNode(tag),
  } as unknown as Document;
  const bishop = RING_PRESETS[2];
  assert.ok(bishop);
  const svg = renderTrajectorySvg(doc, bishop, 'anti-spinward', 600, 25) as unknown as StubNode;
  assert.equal(svg.tagName, 'svg');
  const lines = svg.walkAll((n) => n.tagName === 'polyline');
  assert.equal(lines.length, CRAFT_PROFILES.length + 1);
});

test('mountFlightBoostLab renders interactive controls, aria-live status, and bfcache pagehide lifecycle', () => {
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  let fakeNow = 0;
  const doc = {
    createElementNS: (_ns: string, tag: string) => new StubNode(tag),
    createElement: (tag: string) => new StubNode(tag),
  } as unknown as Document;
  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    dispatch(type: string) {
      for (const fn of winListeners.get(type) ?? []) fn({});
    },
  } as unknown as Window & { dispatch(type: string): void };
  const mountEl = new StubNode('main');
  const unmount = mountFlightBoostLab(doc, win, mountEl as unknown as HTMLElement, {
    now: () => (fakeNow += 0.1),
  });

  const liveRegions = mountEl.walkAll((n) => n.getAttribute('aria-live') === 'polite');
  assert.equal(liveRegions.length, 1);

  const buttons = mountEl.walkAll((n) => n.tagName === 'button');
  const spinBtn = buttons.find((b) => b.textContent === 'spinward');
  assert.ok(spinBtn);
  spinBtn?.click();
  assert.equal(spinBtn?.getAttribute('aria-pressed'), 'true');

  win.dispatch('pagehide');
  assert.equal(mountEl.children.length, 0);
  win.dispatch('pageshow');
  assert.equal(mountEl.children.length, 3);

  unmount();
  assert.equal(mountEl.children.length, 0);
  assert.equal(winListeners.get('pagehide')?.length ?? 0, 0);
  assert.equal(winListeners.get('pageshow')?.length ?? 0, 0);
});
