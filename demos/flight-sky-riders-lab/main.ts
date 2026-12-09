// Interactive DOM + SVG UI for Flight Boost Overdrive & Ringworld Sky-Rider Patrols Lab.
// Uses safe DOM APIs (createElement / createElementNS / textContent) with 0 innerHTML.
import {
  type FlightHudState,
  type FlightSimMutableState,
  LAB_PALETTE,
  LAB_PRESETS,
  type LabPresetId,
  createFlightSimState,
  isOneillWindowBand,
  readFlightHudState,
  stepFlightSim,
  triggerBarrelRoll,
  triggerManualOverheatVent,
  triggerSplitSReversal,
} from './sim.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(doc: Document, tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const node = target as { tagName?: string; isContentEditable?: boolean };
  if (node.isContentEditable) return true;
  const tag = node.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function renderFlightViewportSvg(doc: Document, hud: FlightHudState): SVGElement {
  const W = 760;
  const H = 280;
  const preset = LAB_PRESETS[hud.presetId];
  const skyShade = preset.eclipseShadowFactor > 0.5 ? '#060913' : '#081021';

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: String(W),
    height: String(H),
    class: 'lab-svg',
    role: 'img',
    'aria-label': `Flight corridor view for ${preset.label} at Mach ${hud.mach.toFixed(2)}`,
  });

  // Sky backdrop & Shadow-Square eclipse band if active.
  svg.appendChild(svgEl(doc, 'rect', { x: 0, y: 0, width: W, height: H, fill: skyShade }));
  if (preset.eclipseShadowFactor > 0.05) {
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: 240,
        y: 0,
        width: 280,
        height: H,
        fill: `rgba(2, 4, 10, ${(preset.eclipseShadowFactor * 0.72).toFixed(2)})`,
      }),
    );
  }

  // Upward-curving Ringworld arch ground profile (yArch = base - curv*(dx)^2).
  const dir = hud.direction === 'spinward' ? 1 : -1;
  const worldSpanM = 1_500;
  const playerX = 210;
  const pxPerM = (W - 140) / worldSpanM;
  const mapX = (worldS: number) => playerX + (worldS - hud.sM) * dir * pxPerM;
  const mapY = (altM: number) => {
    const norm = Math.max(0, Math.min(1, altM / 1_450));
    return H - 36 - norm * (H - 96);
  };

  // Ringworld arch silhouette path.
  const archSegs: string[] = [];
  for (let i = 0; i <= 24; i += 1) {
    const x = (i / 24) * W;
    const dx = (x - W * 0.5) / (W * 0.5);
    const y = H - 24 - dx * dx * 26;
    archSegs.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  svg.appendChild(
    svgEl(doc, 'path', {
      d: archSegs.join(' '),
      fill: 'none',
      stroke: preset.isBandedCylinder ? '#38bdf8' : '#64748b',
      'stroke-width': 2.2,
    }),
  );

  // Option B O'Neill cylinder land vs transparent window band markers along ground.
  if (preset.isBandedCylinder) {
    for (let i = 0; i < 16; i += 1) {
      const x0 = (i / 16) * W;
      const sampleS = hud.sM + ((x0 - playerX) / pxPerM) * dir;
      const isWin = isOneillWindowBand(preset, sampleS);
      svg.appendChild(
        svgEl(doc, 'rect', {
          x: x0.toFixed(1),
          y: H - 22,
          width: (W / 16 - 2).toFixed(1),
          height: 8,
          fill: isWin ? '#0f172a' : '#22c55e',
          stroke: isWin ? '#64748b' : 'none',
          'stroke-dasharray': isWin ? '3 2' : 'none',
        }),
      );
    }
  }

  // Convective thermal slingshot updraft columns.
  for (const th of hud.thermals) {
    const tx = mapX(th.sM);
    if (tx < -40 || tx > W + 40) continue;
    const ty = mapY(th.hCenterM);
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: (tx - 16).toFixed(1),
        y: Math.max(24, ty - 48).toFixed(1),
        width: 32,
        height: 96,
        rx: 10,
        fill: 'rgba(250, 204, 21, 0.14)',
        stroke: LAB_PALETTE.thermalStroke,
        'stroke-dasharray': '4 3',
        'stroke-width': 1.4,
      }),
    );
  }

  // Boost gates (1x..8x combo rings).
  for (const gate of hud.gates) {
    const gx = mapX(gate.sM);
    if (gx < -30 || gx > W + 30) continue;
    const gy = mapY(gate.hM);
    svg.appendChild(
      svgEl(doc, 'ellipse', {
        cx: gx.toFixed(1),
        cy: gy.toFixed(1),
        rx: 9,
        ry: 24,
        fill: 'none',
        stroke: gate.cleared ? '#94a3b8' : LAB_PALETTE.gateStroke,
        'stroke-width': gate.cleared ? 1.4 : 2.6,
        opacity: gate.cleared ? 0.45 : 0.95,
      }),
    );
  }

  // Larry Niven Ringworld Feline Sky-Rider V-formation patrol crafts.
  for (const rider of hud.riders) {
    const rx = mapX(rider.sM);
    if (rx < -40 || rx > W + 40) continue;
    const ry = mapY(rider.hM);
    const g = svgEl(doc, 'g', {
      transform: `translate(${rx.toFixed(1)} ${ry.toFixed(1)}) rotate(${(rider.bankDeg * 0.5).toFixed(1)})`,
    });
    g.appendChild(
      svgEl(doc, 'polygon', {
        points: '-11,-6 12,0 -11,6 -6,0',
        fill: LAB_PALETTE.riderFill,
        stroke: '#fef3c7',
        'stroke-width': 1,
      }),
    );
    if (rider.behavior === 'flanking-escort') {
      svg.appendChild(
        svgEl(doc, 'line', {
          x1: playerX,
          y1: mapY(hud.hM).toFixed(1),
          x2: rx.toFixed(1),
          y2: ry.toFixed(1),
          stroke: 'rgba(110, 231, 183, 0.45)',
          'stroke-dasharray': '3 3',
          'stroke-width': 1.2,
        }),
      );
    }
    svg.appendChild(g);
  }

  // Player craft, Mach 0.0..2.2 Prandtl-Glauert shock cone & shock-diamond exhaust nodes.
  const py = mapY(hud.hM);
  const playerGroup = svgEl(doc, 'g', {
    transform: `translate(${playerX} ${py.toFixed(1)}) rotate(${((hud.barrelRollPhaseRad * 180) / Math.PI * 0.18).toFixed(1)})`,
  });

  if (hud.sonicConeStrength > 0.02) {
    const halfAngle = Math.max(20, 62 - (hud.mach - 1) * 18);
    const coneLen = 78 + hud.mach * 22;
    svg.appendChild(
      svgEl(doc, 'polygon', {
        points: `${playerX + 18},${py.toFixed(1)} ${playerX - coneLen},${(py - halfAngle).toFixed(1)} ${playerX - coneLen},${(py + halfAngle).toFixed(1)}`,
        fill: `rgba(125, 211, 252, ${(hud.sonicConeStrength * 0.16).toFixed(2)})`,
        stroke: LAB_PALETTE.coneStroke,
        'stroke-width': 1.5,
        opacity: hud.sonicConeStrength.toFixed(2),
      }),
    );
  }

  for (let d = 0; d < hud.shockDiamondCount; d += 1) {
    const dx = -22 - d * 13;
    const rad = (4.2 - d * 0.35) * hud.shockDiamondPulse;
    playerGroup.appendChild(
      svgEl(doc, 'polygon', {
        points: `${dx - rad},0 ${dx},${-rad * 0.7} ${dx + rad},0 ${dx},${rad * 0.7}`,
        fill: LAB_PALETTE.diamondFill,
      }),
    );
  }

  playerGroup.appendChild(
    svgEl(doc, 'polygon', {
      points: '-15,-8 18,0 -15,8 -8,0',
      fill: hud.overheated ? '#fca5a5' : '#38bdf8',
      stroke: '#eef4fb',
      'stroke-width': 1.4,
    }),
  );
  svg.appendChild(playerGroup);

  const labelText = svgEl(doc, 'text', {
    x: 14,
    y: 22,
    fill: LAB_PALETTE.textPrimary,
    'font-size': 12,
    'font-weight': 600,
  });
  labelText.textContent = `${preset.label} · M ${hud.mach.toFixed(2)} · ${hud.direction.toUpperCase()} · Patrol: ${hud.patrolState}`;
  svg.appendChild(labelText);

  return svg;
}

export function mountFlightSkyRidersLab(
  root: HTMLElement,
  doc: Document = globalThis.document,
): () => void {
  const initialReduced =
    typeof globalThis.window !== 'undefined' &&
    typeof globalThis.window.matchMedia === 'function' &&
    globalThis.window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let sim: FlightSimMutableState = createFlightSimState('orbital-dawn', initialReduced);
  let playing = true;
  let rafId = 0;

  // 1. Header panel.
  const headerPanel = el(doc, 'section', 'lab-panel');
  const title = el(
    doc,
    'h1',
    'lab-title',
    "Craft Boost Overdrive & Ringworld Sky-Riders Interactive Lab",
  );
  const sub = el(doc, 'p', 'lab-sub', LAB_PRESETS['orbital-dawn'].subtitle);
  headerPanel.append(title, sub);

  // 2. Presets + Controls panel.
  const controlsPanel = el(doc, 'section', 'lab-panel');
  const presetRow = el(doc, 'div', 'lab-row');
  presetRow.appendChild(el(doc, 'span', 'lab-group-label', 'Presets:'));
  const presetBtns = new Map<LabPresetId, HTMLButtonElement>();
  for (const id of [
    'orbital-dawn',
    'supersonic-mach',
    'shadow-eclipse',
    'oneill-banded',
  ] as const) {
    const btn = el(doc, 'button', 'lab-btn', LAB_PRESETS[id].label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      sim = createFlightSimState(id, sim.reducedMotion);
      render();
    });
    presetRow.appendChild(btn);
    presetBtns.set(id, btn);
  }

  const actionRow = el(doc, 'div', 'lab-row');
  actionRow.appendChild(el(doc, 'span', 'lab-group-label', 'Flight:'));

  const boostBtn = el(doc, 'button', 'lab-btn', 'Boost Overdrive [Space]');
  boostBtn.type = 'button';
  boostBtn.addEventListener('click', () => {
    sim.boostRequested = !sim.boostRequested;
    render();
  });

  const rollLeftBtn = el(doc, 'button', 'lab-btn', 'Barrel-Roll L [Q]');
  rollLeftBtn.type = 'button';
  rollLeftBtn.addEventListener('click', () => {
    triggerBarrelRoll(sim, 'left');
    render();
  });

  const rollRightBtn = el(doc, 'button', 'lab-btn', 'Barrel-Roll R [E]');
  rollRightBtn.type = 'button';
  rollRightBtn.addEventListener('click', () => {
    triggerBarrelRoll(sim, 'right');
    render();
  });

  const splitSBtn = el(doc, 'button', 'lab-btn', 'Split-S Reversal [R]');
  splitSBtn.type = 'button';
  splitSBtn.addEventListener('click', () => {
    triggerSplitSReversal(sim);
    render();
  });

  const ventBtn = el(doc, 'button', 'lab-btn', 'Thermal Vent [V]');
  ventBtn.type = 'button';
  ventBtn.addEventListener('click', () => {
    triggerManualOverheatVent(sim);
    render();
  });

  const calmBtn = el(doc, 'button', 'lab-btn', 'Calm / Reduced Motion');
  calmBtn.type = 'button';
  calmBtn.addEventListener('click', () => {
    sim.reducedMotion = !sim.reducedMotion;
    render();
  });

  const stepBtn = el(doc, 'button', 'lab-btn', 'Step +0.25s');
  stepBtn.type = 'button';
  stepBtn.addEventListener('click', () => {
    stepFlightSim(sim, 0.05);
    stepFlightSim(sim, 0.05);
    stepFlightSim(sim, 0.05);
    stepFlightSim(sim, 0.05);
    stepFlightSim(sim, 0.05);
    render();
  });

  const playBtn = el(doc, 'button', 'lab-btn', 'Pause');
  playBtn.type = 'button';
  playBtn.addEventListener('click', () => {
    playing = !playing;
    render();
  });

  actionRow.append(
    boostBtn,
    rollLeftBtn,
    rollRightBtn,
    splitSBtn,
    ventBtn,
    calmBtn,
    stepBtn,
    playBtn,
  );
  controlsPanel.append(presetRow, actionRow);

  // 3. Viewport + Telemetry panel.
  const viewPanel = el(doc, 'section', 'lab-panel');
  const svgMount = el(doc, 'div');
  const telemetryGrid = el(doc, 'div', 'lab-grid');

  const mkCard = (label: string) => {
    const card = el(doc, 'div', 'lab-card');
    const k = el(doc, 'span', 'lab-k', label);
    const v = el(doc, 'span', 'lab-v', '—');
    card.append(k, v);
    telemetryGrid.appendChild(card);
    return v;
  };

  const valMach = mkCard('Mach & Speed');
  const valCombo = mkCard('Boost-Gate Chain');
  const valHeat = mkCard('Thermal Capacitor');
  const valGravity = mkCard('Coriolis g_eff');
  const valPatrol = mkCard('Feline Sky-Riders');
  const valAltitude = mkCard('Altitude & Thermal');

  const statusLine = el(doc, 'p', 'lab-status');
  statusLine.setAttribute('aria-live', 'polite');

  viewPanel.append(svgMount, telemetryGrid, statusLine);
  root.replaceChildren(headerPanel, controlsPanel, viewPanel);

  function render(): void {
    const hud = readFlightHudState(sim);
    const preset = LAB_PRESETS[hud.presetId];
    sub.textContent = preset.subtitle;

    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', String(id === hud.presetId));
    }
    boostBtn.setAttribute('aria-pressed', String(hud.boostActive));
    boostBtn.classList.toggle('is-danger', hud.overheated);
    calmBtn.setAttribute('aria-pressed', String(hud.reducedMotion));
    playBtn.textContent = playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-pressed', String(!playing));

    svgMount.replaceChildren(renderFlightViewportSvg(doc, hud));

    valMach.textContent = `M ${hud.mach.toFixed(2)} (${hud.speedMps.toFixed(0)} m/s)`;
    valCombo.textContent = `${hud.comboChain}x chain · ${hud.shockDiamondCount} diamonds`;
    valHeat.textContent = `${hud.heatPct.toFixed(0)}%${hud.overheated ? ' (OVERHEAT VENT)' : ''}`;
    valHeat.className = hud.overheated ? 'lab-v is-overheat' : 'lab-v';
    valGravity.textContent = `${hud.effectiveG.toFixed(4)} g (${hud.direction})`;
    valPatrol.textContent = `${hud.riders.length} riders · ${hud.patrolState} (${hud.greetedCount} greeted)`;
    valPatrol.className = hud.patrolState === 'flanking-escort' ? 'lab-v is-escort' : 'lab-v';
    valAltitude.textContent = `${hud.hM.toFixed(0)} m${hud.thermalSlingshotActive ? ' · UPDRAFT +LIFT' : ''}`;
    valAltitude.className = hud.thermalSlingshotActive ? 'lab-v is-thermal' : 'lab-v';

    statusLine.textContent =
      `Corridor: ${hud.ringLabel} · s=${hud.sM.toFixed(0)} m · ` +
      `Sonic cone ${(hud.sonicConeStrength * 100).toFixed(0)}% · ` +
      `${hud.reducedMotion ? 'Reduced motion calm mode' : 'Full motion HUD'}` +
      `${hud.onWindowStrip ? ' · Over Option B window glass' : ''}.`;
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented || isEditableEventTarget(ev.target)) return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      if (!ev.repeat) {
        sim.boostRequested = true;
        render();
      }
      return;
    }
    if (ev.repeat) return;
    const key = ev.key.toLowerCase();
    if (key === 'q') {
      triggerBarrelRoll(sim, 'left');
      render();
    } else if (key === 'e') {
      triggerBarrelRoll(sim, 'right');
      render();
    } else if (key === 'r') {
      triggerSplitSReversal(sim);
      render();
    } else if (key === 'v') {
      triggerManualOverheatVent(sim);
      render();
    } else if (key === '1') {
      sim = createFlightSimState('orbital-dawn', sim.reducedMotion);
      render();
    } else if (key === '2') {
      sim = createFlightSimState('supersonic-mach', sim.reducedMotion);
      render();
    } else if (key === '3') {
      sim = createFlightSimState('shadow-eclipse', sim.reducedMotion);
      render();
    } else if (key === '4') {
      sim = createFlightSimState('oneill-banded', sim.reducedMotion);
      render();
    }
  };

  const onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.code === 'Space' && !isEditableEventTarget(ev.target)) {
      sim.boostRequested = false;
      render();
    }
  };

  const win = typeof globalThis.window !== 'undefined' ? globalThis.window : undefined;
  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keyup', onKeyUp);

  render();

  if (win && typeof win.requestAnimationFrame === 'function') {
    const loop = () => {
      if (playing) {
        stepFlightSim(sim, 1 / 60);
        render();
      }
      rafId = win.requestAnimationFrame(loop);
    };
    rafId = win.requestAnimationFrame(loop);
  }

  return () => {
    if (win && rafId && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    win?.removeEventListener('keydown', onKeyDown);
    win?.removeEventListener('keyup', onKeyUp);
    root.replaceChildren();
  };
}

if (typeof document !== 'undefined') {
  const host = document.getElementById('app');
  if (host) mountFlightSkyRidersLab(host, document);
}
