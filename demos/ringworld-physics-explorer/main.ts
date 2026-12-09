// Interactive Ringworld physics, arch geometry & @arcward/light eclipse explorer.
// Zero innerHTML; clean pagehide/pageshow bfcache lifecycle; prefers-reduced-motion aware.
import type { KnownRingClass, RingSpec } from '../../packages/core/src/index.ts';
import {
  archViewAtAngle,
  buildExplorerDeepLink,
  buildReferenceRingSpec,
  CRAFT_PROFILES,
  computeRingPhysicsMetrics,
  formatPeriod,
  getSampleAtFraction,
  REFERENCE_PRESETS,
  sampleEclipseTimeline,
} from './physics.ts';

function formatMeters(m: number): string {
  if (!Number.isFinite(m)) return '0 m';
  if (m >= 1e9) return `${(m / 1e9).toFixed(2)} Gm`;
  if (m >= 1e6) return `${(m / 1e6).toFixed(2)} Mm`;
  if (m >= 1e3) return `${(m / 1e3).toFixed(1)} km`;
  return `${m.toFixed(2)} m`;
}

function bootExplorer(): void {
  const doc = document;
  const win = window;
  const canvas = doc.getElementById('ring-canvas') as HTMLCanvasElement | null;
  const presetSelect = doc.getElementById('preset-select') as HTMLSelectElement | null;
  const daySlider = doc.getElementById('day-slider') as HTMLInputElement | null;
  const dayValue = doc.getElementById('day-value');
  const dayPresets = doc.getElementById('day-presets');
  const speedSlider = doc.getElementById('speed-slider') as HTMLInputElement | null;
  const speedValue = doc.getElementById('speed-value');
  const craftPresets = doc.getElementById('craft-presets');
  const phiSlider = doc.getElementById('phi-slider') as HTMLInputElement | null;
  const phiValue = doc.getElementById('phi-value');
  const metricsList = doc.getElementById('metrics-list');
  const prodLink = doc.getElementById('prod-link') as HTMLAnchorElement | null;
  const localLink = doc.getElementById('local-link') as HTMLAnchorElement | null;

  if (!canvas || !presetSelect || !daySlider || !speedSlider || !phiSlider || !metricsList) return;

  let activePreset: KnownRingClass = 'great';
  let activeSpec: RingSpec = buildReferenceRingSpec(activePreset);
  let dayFraction = 0.4;
  let craftSpeedMps = 90;
  let phiDeg = 180;
  let playing = false;
  let rafId: number | null = null;
  let lastFrameMs = 0;

  const liveSpecs = new Map<string, RingSpec>();
  void import('../../packages/ringspec/src/index.ts')
    .then(({ presets, ringSpecFromName }) => {
      for (const p of REFERENCE_PRESETS) {
        const override = presets[p.id];
        if (override) {
          liveSpecs.set(p.id, ringSpecFromName('amber-hollow', override).spec);
        }
      }
      activeSpec = liveSpecs.get(activePreset) ?? activeSpec;
      renderAll();
    })
    .catch(() => {
      // Static fallback specs already loaded via buildReferenceRingSpec.
    });

  for (const p of REFERENCE_PRESETS) {
    const opt = doc.createElement('option');
    opt.value = p.id;
    opt.textContent = p.title;
    presetSelect.appendChild(opt);
  }
  presetSelect.value = activePreset;

  const mql = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reducedMotion = Boolean(mql?.matches);

  const playBtn = doc.createElement('button');
  playBtn.type = 'button';
  const syncPlayBtn = (): void => {
    playBtn.textContent = playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-pressed', String(playing));
  };
  syncPlayBtn();

  if (dayPresets) {
    dayPresets.appendChild(playBtn);
    for (const [label, frac] of [
      ['Midnight', 0],
      ['Dawn', 0.25],
      ['Morning', 0.4],
      ['Noon', 0.5],
      ['Dusk', 0.75],
    ] as const) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        dayFraction = frac;
        daySlider.value = String(frac);
        renderAll();
      });
      dayPresets.appendChild(btn);
    }
  }

  if (craftPresets) {
    for (const profile of CRAFT_PROFILES) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = `${profile.label} (${profile.speedMps} m/s)`;
      btn.addEventListener('click', () => {
        craftSpeedMps = profile.speedMps;
        speedSlider.value = String(profile.speedMps);
        renderAll();
      });
      craftPresets.appendChild(btn);
    }
  }

  const addMetricRow = (label: string, val: string): void => {
    const dt = doc.createElement('dt');
    dt.textContent = label;
    const dd = doc.createElement('dd');
    dd.textContent = val;
    metricsList.appendChild(dt);
    metricsList.appendChild(dd);
  };

  const renderCanvas = (): void => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.floor(rect.width || 640));
    const cssH = Math.max(460, Math.floor(rect.height || 480));
    if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05090e';
    ctx.fillRect(0, 0, cssW, cssH);

    const timelineH = 128;
    const geomH = cssH - timelineH - 16;
    const cx = cssW * 0.5;
    const cy = geomH * 0.52;
    const ringR = Math.max(60, Math.min(cssW * 0.34, geomH * 0.38));

    const sample = getSampleAtFraction(activeSpec, dayFraction);
    const metrics = computeRingPhysicsMetrics(activeSpec, craftSpeedMps);
    const phiRad = (phiDeg * Math.PI) / 180;
    const arch = archViewAtAngle(activeSpec, phiRad);

    // Subtle atmosphere halo along inner surface (representing 12*H scale-height air envelope).
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(64, 248, 200, 0.25)';
    ctx.lineWidth = 8;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = '#6fe3c8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Central star or external solar direction vector.
    if (activeSpec.light.kind === 'squares') {
      const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 22);
      grad.addColorStop(0, '#fff7d6');
      grad.addColorStop(0.5, '#ffd166');
      grad.addColorStop(1, 'rgba(255, 209, 102, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, 22, 0, Math.PI * 2);
      ctx.fill();

      // Draw shadow-square ring rotating relative to ground at (Math.PI / 2 - dayPhase).
      const count = activeSpec.light.plates.count;
      const plateR = ringR * 0.36;
      const phaseAngle = Math.PI * 0.5 + (dayFraction * Math.PI * 2) / Math.max(1, count);
      const plateArc = ((Math.PI * 2) / Math.max(1, count)) * 0.42;
      ctx.strokeStyle = '#ff7b54';
      ctx.lineWidth = 4;
      for (let i = 0; i < count; i++) {
        const a0 = phaseAngle + (i * Math.PI * 2) / count - plateArc * 0.5;
        ctx.beginPath();
        ctx.arc(cx, cy, plateR, a0, a0 + plateArc);
        ctx.stroke();
      }
    } else {
      // Orbital illumination ray arrow from star direction.
      const sx = cx + sample.starX * (ringR * 0.85);
      const sy = cy - sample.starZ * (ringR * 0.85);
      ctx.strokeStyle = sample.sunVisible > 0.1 ? '#ffd166' : '#3a4a5e';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, cy + ringR);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = sample.sunVisible > 0.1 ? '#ffd166' : '#516278';
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Observer standing at bottom of cross-section (angle +PI/2 in canvas coords).
    const obsAngle = Math.PI * 0.5;
    const ox = cx + Math.cos(obsAngle) * ringR;
    const oy = cy + Math.sin(obsAngle) * ringR;
    const targetAngle = obsAngle - phiRad;
    const tx = cx + Math.cos(targetAngle) * ringR;
    const ty = cy + Math.sin(targetAngle) * ringR;

    // Arch sight chord line.
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // Observer marker + target arch marker.
    ctx.fillStyle = '#40f8c8';
    ctx.beginPath();
    ctx.arc(ox, oy, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffd166';
    ctx.beginPath();
    ctx.arc(tx, ty, 4, 0, Math.PI * 2);
    ctx.fill();

    // Spinward vector arrow from observer (+x direction).
    const arrowLen = Math.min(72, 18 + Math.log10(1 + metrics.craftSpeedMps) * 16);
    ctx.strokeStyle = '#40f8c8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + arrowLen, oy);
    ctx.stroke();

    ctx.fillStyle = '#d8eee7';
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(
      `Arch @ ${phiDeg}°: dist ${formatMeters(arch.distanceM)} · width ${arch.widthDeg.toFixed(2)}° · elev ${arch.elevationDeg.toFixed(1)}°`,
      14,
      20,
    );
    ctx.fillText(
      `Spin: ${(metrics.spinSpeedMps / 1000).toFixed(2)} km/s · Sun vis ${(sample.sunVisible * 100).toFixed(0)}%`,
      14,
      38,
    );

    // Bottom Timeline Band: real @arcward/light curve over [0, 1).
    const tlX = 14;
    const tlY = geomH + 14;
    const tlW = cssW - 28;
    const tlH = timelineH - 28;
    ctx.fillStyle = '#09121c';
    ctx.fillRect(tlX, tlY, tlW, tlH);
    ctx.strokeStyle = 'rgba(112, 224, 200, 0.25)';
    ctx.strokeRect(tlX, tlY, tlW, tlH);

    const pts = sampleEclipseTimeline(activeSpec, 120);
    ctx.strokeStyle = '#40f8c8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i]!;
      const px = tlX + pt.fraction * tlW;
      const py = tlY + tlH - 6 - pt.sunVisible * (tlH - 14);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Scrubber needle.
    const scrubX = tlX + dayFraction * tlW;
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(scrubX, tlY);
    ctx.lineTo(scrubX, tlY + tlH);
    ctx.stroke();

    ctx.fillStyle = '#98b2aa';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('@arcward/light curve (sunVisible across 1 local day: 0 midnight -> 0.5 noon -> 1)', tlX + 6, tlY + 13);
    ctx.restore();
  };

  const renderAll = (): void => {
    const metrics = computeRingPhysicsMetrics(activeSpec, craftSpeedMps);
    const sample = getSampleAtFraction(activeSpec, dayFraction);
    if (dayValue) dayValue.textContent = dayFraction.toFixed(3);
    if (speedValue) speedValue.textContent = `${craftSpeedMps} m/s`;
    if (phiValue) phiValue.textContent = `${phiDeg}°`;

    metricsList.replaceChildren();
    addMetricRow('Radius / Width', `${formatMeters(metrics.radiusM)} / ${formatMeters(metrics.widthM)}`);
    addMetricRow('Spin velocity', `${(metrics.spinSpeedMps / 1000).toFixed(2)} km/s`);
    addMetricRow('Rotation period', formatPeriod(metrics.rotationPeriodS));
    addMetricRow('Day length (@arcward/light)', formatPeriod(sample.dayLengthS));
    addMetricRow('Surface area', `${metrics.surfaceAreaEarths.toFixed(2)} Earths`);
    addMetricRow('Rise @ 100 km / 1,000 km', `${metrics.groundRise100KmM.toFixed(2)} m / ${metrics.groundRise1000KmM.toFixed(1)} m`);
    addMetricRow('Overhead arch width', `${metrics.archWidthOverheadDeg.toFixed(2)}°`);
    addMetricRow('Min rim wall (12*H)', formatMeters(metrics.minRimWall12HM));
    addMetricRow('Spinward / Anti-spin g', `${metrics.spinwardApparentG.toFixed(3)}g / ${metrics.antiSpinwardApparentG.toFixed(3)}g`);
    addMetricRow('Coriolis @ speed', `${metrics.coriolisAccelMps2.toFixed(3)} m/s²`);
    addMetricRow('Sun / Sky light', `${(sample.sunVisible * 100).toFixed(0)}% / ${(sample.skyLight * 100).toFixed(0)}%`);

    if (prodLink) {
      prodLink.href = buildExplorerDeepLink('https://arcward.app', 'amber-hollow', activePreset, dayFraction);
    }
    if (localLink) {
      const origin = win.location.origin.startsWith('http') ? win.location.origin : 'http://localhost:5173';
      localLink.href = buildExplorerDeepLink(origin, 'amber-hollow', activePreset, dayFraction);
    }
    renderCanvas();
  };

  const stopAnim = (): void => {
    playing = false;
    syncPlayBtn();
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const tick = (nowMs: number): void => {
    if (!playing) return;
    if (lastFrameMs > 0) {
      const dt = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
      dayFraction = (dayFraction + dt * 0.08) % 1;
      daySlider.value = dayFraction.toFixed(3);
      renderAll();
    }
    lastFrameMs = nowMs;
    rafId = win.requestAnimationFrame(tick);
  };

  playBtn.addEventListener('click', () => {
    if (reducedMotion) return;
    if (playing) {
      stopAnim();
    } else {
      playing = true;
      lastFrameMs = 0;
      syncPlayBtn();
      rafId = win.requestAnimationFrame(tick);
    }
  });

  presetSelect.addEventListener('change', () => {
    activePreset = presetSelect.value as KnownRingClass;
    activeSpec = liveSpecs.get(activePreset) ?? buildReferenceRingSpec(activePreset);
    renderAll();
  });
  daySlider.addEventListener('input', () => {
    dayFraction = Number(daySlider.value) || 0;
    renderAll();
  });
  speedSlider.addEventListener('input', () => {
    craftSpeedMps = Number(speedSlider.value) || 0;
    renderAll();
  });
  phiSlider.addEventListener('input', () => {
    phiDeg = Number(phiSlider.value) || 180;
    renderAll();
  });

  const onResize = (): void => renderCanvas();
  const onReducedMotion = (ev: MediaQueryListEvent): void => {
    reducedMotion = Boolean(ev.matches);
    if (reducedMotion) stopAnim();
  };
  const onPageHide = (): void => stopAnim();
  const onPageShow = (): void => renderAll();

  win.addEventListener('resize', onResize);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);
  mql?.addEventListener?.('change', onReducedMotion);

  renderAll();
}

bootExplorer();
