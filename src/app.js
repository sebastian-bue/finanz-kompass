import { DEFAULT_CONFIG, runSimulation, runHistoricalReplay, computeFrontier, solveTargetSaving } from './engine.js?v=6';
import { CRISIS_SCENARIOS } from './history.js?v=6';

const STORAGE_KEY = 'finanz_kompass_quant_v1';

function loadState() {
  // Check URL share parameters first (?a=30&r=65&c=15000&s=500&w=1800&eq=100&m=student_t&g=1...)
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.has('s') || q.has('eq') || q.has('r')) {
      const merged = { ...DEFAULT_CONFIG };
      const num = (k, field) => { if (q.has(k) && !isNaN(Number(q.get(k)))) merged[field] = Number(q.get(k)); };
      num('a', 'startAge'); num('r', 'retireAge'); num('e', 'endAge');
      num('c', 'initialCapital'); num('s', 'monthlySaving'); num('w', 'monthlyWithdrawal');
      num('eq', 'equityWeight'); num('ter', 'ter'); num('inf', 'inflation');
      num('pen', 'statutoryPension');
      if (q.has('m')) merged.returnModel = q.get('m');
      if (q.has('g')) merged.guardrails = q.get('g') === '1';
      merged.fatTails = merged.returnModel === 'student_t';
      return merged;
    }
  } catch { /* ignore */ }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...DEFAULT_CONFIG };
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch { /* ignore */ }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Compute clean Apple-style rounded Y-axis ceiling & step size (e.g. 500k, 1M, 1.5M, 2M).
 */
function niceAxisMax(rawMax, ticks = 4) {
  const roughStep = Math.max(1000, rawMax) / ticks;
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  return { maxVal: step * ticks, step };
}

const state = loadState();
let snapshotConfig = null; // Stores cloned config so snapshot re-evaluates cleanly on Real/Nominal toggle
let snapshotResult = null;
let lastResult = null;
let hoverIdx = -1;
let histHoverBin = -1;
let histMeta = null;
let solvedTarget = null; // { saving, achievedSurvival, reachable }
let activePreset = 'baseline';
let activeCrisisId = null;
let activeCrisisReplay = null;
let frontierPoints = null;
let frontierHitPts = [];
let showSamplePaths = true;
let animProgress = 1;
let animRafId = null;
const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const fmtEUR = (v) => {
  if (!isFinite(v)) return '—';
  if (Math.abs(v) >= 1_000_000) {
    return (v / 1_000_000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Mio. €';
  }
  return Math.round(v).toLocaleString('de-DE') + ' €';
};
const fmtEURFull = (v) => Math.round(v).toLocaleString('de-DE') + ' €';
const fmtPct = (v, d = 1) => v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' %';

// Theme icon sync & toggle
function syncThemeIcon() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  document.getElementById('icon-sun').classList.toggle('hidden', !dark);
  document.getElementById('icon-moon').classList.toggle('hidden', dark);
}

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('fk_theme', next);
  syncThemeIcon();
  drawFanChart();
  drawHistogram();
}

function getColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = (k) => cs.getPropertyValue(k).trim();
  return {
    fg: g('--fg'), muted: g('--muted'), border: g('--border'), card: g('--card'), surface: g('--surface'),
    c1: g('--c1'), c2: g('--c2'), c3: g('--c3'), c4: g('--c4'),
    success: g('--success'), warning: g('--warning'), error: g('--error'),
  };
}

function updateSliderFill(el) {
  if (!el || el.type !== 'range') return;
  const min = parseFloat(el.min) || 0;
  const max = parseFloat(el.max) || 100;
  const val = parseFloat(el.value) || 0;
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty('--pct', Math.max(0, Math.min(100, pct)) + '%');
}

function updateAllSliderFills() {
  document.querySelectorAll('input[type="range"]').forEach(updateSliderFill);
}

function syncInputsFromState() {
  const sliders = ['equityWeight','rho','muEquity','sigmaEquity','muBond','sigmaBond','ter','inflation','startAge','retireAge','endAge','initialCapital','monthlySaving','savingGrowth','monthlyWithdrawal'];
  for (const k of sliders) {
    const el = document.getElementById('in-' + k);
    if (el) el.value = state[k];
  }
  for (const k of ['crashShock','taxEnabled','fifo','vorabpauschale','guardrails']) {
    const el = document.getElementById('in-' + k);
    if (el) el.checked = Boolean(state[k]);
  }
  document.querySelectorAll('.model-btn').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-model') === (state.returnModel || (state.fatTails ? 'student_t' : 'gbm')));
  });
  const penEl = document.getElementById('in-statutoryPension');
  if (penEl) penEl.value = state.statutoryPension || 0;
  document.getElementById('pl-income').value = state.plIncome;
  document.getElementById('pl-fixed').value = state.plFixed;
  document.getElementById('pl-cash').value = state.plCash;
  document.getElementById('pl-invested').value = state.initialCapital;
  updateAllSliderFills();
}

function syncTaxSubToggles() {
  const disabled = !state.taxEnabled;
  document.getElementById('row-fifo').classList.toggle('disabled', disabled);
  document.getElementById('row-vp').classList.toggle('disabled', disabled);
  document.getElementById('in-fifo').disabled = disabled;
  document.getElementById('in-vorabpauschale').disabled = disabled;
}

function invalidateSolvedTarget() {
  solvedTarget = null;
  const out = document.getElementById('pl-target-out');
  out.textContent = '—';
  out.style.color = 'var(--fg)';
  document.getElementById('btn-apply-target').classList.add('hidden');
}

function setActivePreset(name) {
  activePreset = name;
  document.querySelectorAll('.pill').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-preset') === name);
  });
}

function drawFanChart(progress = 1) {
  const canvas = document.getElementById('fan-chart');
  if (!canvas || !lastResult) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const W = rect.width, H = rect.height;
  const isCompact = W < 440;
  const pad = { top: 24, right: 14, bottom: 28, left: isCompact ? 54 : 68 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  const colors = getColors();
  const { ages, p10, p25, p50, p75, p90, contrib, samplePaths, retireIdx } = lastResult;
  const n = ages.length;
  const exactEnd = Math.max(0, Math.min(n - 1, progress * (n - 1)));
  const fullIdx = Math.floor(exactEnd);
  const frac = exactEnd - fullIdx;
  const interp = (arr) => fullIdx >= n - 1 ? arr[n - 1] : arr[fullIdx] + (arr[fullIdx + 1] - arr[fullIdx]) * frac;

  let rawMax = 10000;
  for (let i = 0; i < n; i++) rawMax = Math.max(rawMax, p90[i], contrib[i]);
  if (snapshotResult) for (const v of snapshotResult.p50) rawMax = Math.max(rawMax, v);
  if (activeCrisisReplay) for (const v of activeCrisisReplay.values) rawMax = Math.max(rawMax, v);
  const { maxVal } = niceAxisMax(rawMax * 1.04, 4);

  const xAt = (i) => pad.left + (i / Math.max(1, n - 1)) * plotW;
  const yAt = (v) => pad.top + plotH - (Math.max(0, v) / maxVal) * plotH;

  ctx.clearRect(0, 0, W, H);
  ctx.font = `${isCompact ? 11 : 12}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let t = 0; t <= 4; t++) {
    const val = (maxVal / 4) * t, y = yAt(val);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(W - pad.right, y); ctx.stroke();
    ctx.fillStyle = colors.muted;
    const lbl = val >= 1e6
      ? (val / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + (isCompact ? 'M' : ' Mio.')
      : Math.round(val / 1000).toLocaleString('de-DE') + (isCompact ? 'k' : 'k €');
    ctx.fillText(t === 0 ? '0 €' : lbl, pad.left - 8, y);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = colors.muted;
  const xStep = n > 45 ? 10 : 5;
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1 || ages[i] % xStep === 0) {
      const x = xAt(i);
      if (i > 0 && x - xAt(0) < 28) continue;
      if (i < n - 1 && xAt(n - 1) - x < 28) continue;
      ctx.fillText(String(ages[i]), x, H - pad.bottom + 8);
    }
  }

  const endX = xAt(exactEnd);

  const fillBand = (low, high, alpha) => {
    ctx.beginPath();
    for (let i = 0; i <= fullIdx; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(high[i])) : ctx.lineTo(xAt(i), yAt(high[i]));
    if (frac > 0) ctx.lineTo(endX, yAt(interp(high)));
    if (frac > 0) ctx.lineTo(endX, yAt(interp(low)));
    for (let i = fullIdx; i >= 0; i--) ctx.lineTo(xAt(i), yAt(low[i]));
    ctx.closePath();
    ctx.fillStyle = colors.c1;
    ctx.globalAlpha = alpha;
    ctx.fill();
    ctx.globalAlpha = 1;
  };
  fillBand(p10, p90, 0.10);
  fillBand(p25, p75, 0.18);

  // Subtle vertical gradient under Median line
  const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
  grad.addColorStop(0, colors.c1);
  grad.addColorStop(1, 'transparent');
  ctx.beginPath();
  for (let i = 0; i <= fullIdx; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(p50[i])) : ctx.lineTo(xAt(i), yAt(p50[i]));
  if (frac > 0) ctx.lineTo(endX, yAt(interp(p50)));
  ctx.lineTo(endX, pad.top + plotH);
  ctx.lineTo(xAt(0), pad.top + plotH);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.globalAlpha = 0.08;
  ctx.fill();
  ctx.globalAlpha = 1;

  // Individual Monte-Carlo Spaghetti Paths (racing with glowing spark tips while animating!)
  const isAnimating = progress < 0.999;
  if ((showSamplePaths || isAnimating) && samplePaths && samplePaths.length) {
    const p75Ret = p75[retireIdx];
    const p25Ret = p25[retireIdx];
    ctx.lineWidth = isAnimating ? 1.25 : 1.0;
    for (let k = 0; k < samplePaths.length; k++) {
      const path = samplePaths[k];
      const retV = path[retireIdx];
      const col = retV >= p75Ret ? colors.c2 : retV <= p25Ret ? colors.error : colors.c1;
      ctx.strokeStyle = col;
      ctx.globalAlpha = isAnimating ? 0.34 : 0.13;
      ctx.beginPath();
      for (let i = 0; i <= fullIdx; i++) {
        const y = Math.max(pad.top, yAt(path[i]));
        i === 0 ? ctx.moveTo(xAt(i), y) : ctx.lineTo(xAt(i), y);
      }
      const tipY = Math.max(pad.top, yAt(interp(path)));
      if (frac > 0) ctx.lineTo(endX, tipY);
      ctx.stroke();

      // Leading glowing spark dot during animation
      if (isAnimating && progress > 0.02) {
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(endX, tipY, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Retirement vertical line + crisp pill badge
  const rx = xAt(retireIdx);
  ctx.save();
  ctx.strokeStyle = colors.muted;
  ctx.globalAlpha = 0.5;
  ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(rx, pad.top); ctx.lineTo(rx, H - pad.bottom); ctx.stroke();
  ctx.restore();

  const pillText = `Ruhestand (${ages[retireIdx]})`;
  ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
  const pillW = ctx.measureText(pillText).width + 14;
  const pillX = Math.min(W - pad.right - pillW, Math.max(pad.left, rx - pillW / 2));
  ctx.fillStyle = colors.surface;
  ctx.beginPath();
  ctx.roundRect(pillX, 2, pillW, 19, 9);
  ctx.fill();
  ctx.fillStyle = colors.muted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pillText, pillX + pillW / 2, 12);

  // Contributions dashed line
  ctx.save();
  ctx.strokeStyle = colors.c3;
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  for (let i = 0; i <= fullIdx; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(contrib[i])) : ctx.lineTo(xAt(i), yAt(contrib[i]));
  if (frac > 0) ctx.lineTo(endX, yAt(interp(contrib)));
  ctx.stroke();
  ctx.restore();

  // Snapshot comparison dashed line
  if (snapshotResult) {
    ctx.save();
    ctx.strokeStyle = colors.c4;
    ctx.setLineDash([6, 3]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    let st = false;
    for (let i = 0; i <= fullIdx; i++) {
      const si = snapshotResult.ages.indexOf(ages[i]);
      if (si !== -1) {
        if (!st) { ctx.moveTo(xAt(i), yAt(snapshotResult.p50[si])); st = true; }
        else ctx.lineTo(xAt(i), yAt(snapshotResult.p50[si]));
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // Median line (crisp Apple blue stroke)
  ctx.strokeStyle = colors.c1;
  ctx.lineWidth = 2.8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i <= fullIdx; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(p50[i])) : ctx.lineTo(xAt(i), yAt(p50[i]));
  const medTipY = yAt(interp(p50));
  if (frac > 0) ctx.lineTo(endX, medTipY);
  ctx.stroke();

  // Historical Crisis Time-Machine Overlay Curve (vivid coral/red)
  if (activeCrisisReplay) {
    const cv = activeCrisisReplay.values;
    ctx.save();
    ctx.strokeStyle = colors.error;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i <= fullIdx; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(cv[i])) : ctx.lineTo(xAt(i), yAt(cv[i]));
    if (frac > 0) ctx.lineTo(endX, yAt(interp(cv)));
    ctx.stroke();
    ctx.restore();
  }

  // Glowing pulse ring at leading edge of Median during animation
  if (isAnimating && progress > 0.01) {
    ctx.beginPath();
    ctx.arc(endX, medTipY, 9, 0, Math.PI * 2);
    ctx.fillStyle = colors.c1;
    ctx.globalAlpha = 0.22;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(endX, medTipY, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = colors.c1;
    ctx.fill();
    ctx.strokeStyle = colors.card;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Event markers on Median curve
  if (!isAnimating) {
    for (const ev of state.events) {
      const idx = ages.indexOf(ev.age);
      if (idx !== -1) {
        ctx.beginPath();
        ctx.arc(xAt(idx), yAt(p50[idx]), 5, 0, Math.PI * 2);
        ctx.fillStyle = ev.amount >= 0 ? colors.success : colors.error;
        ctx.fill();
        ctx.strokeStyle = colors.card;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  // Hover crosshair
  if (!isAnimating && hoverIdx >= 0 && hoverIdx < n) {
    const hx = xAt(hoverIdx);
    ctx.save();
    ctx.strokeStyle = colors.fg;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, H - pad.bottom); ctx.stroke();
    ctx.restore();
    const dot = (v, c, r) => {
      ctx.beginPath(); ctx.arc(hx, yAt(v), r, 0, Math.PI * 2);
      ctx.fillStyle = c; ctx.fill();
      ctx.strokeStyle = colors.card; ctx.lineWidth = 2; ctx.stroke();
    };
    dot(p90[hoverIdx], colors.c1, 3.2);
    dot(p10[hoverIdx], colors.c1, 3.2);
    dot(contrib[hoverIdx], colors.c3, 3.5);
    dot(p50[hoverIdx], colors.c1, 5.5);
  }
}

function drawHistogram(scaleY = 1) {
  const canvas = document.getElementById('hist-chart');
  if (!canvas || !lastResult) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const W = rect.width, H = rect.height;
  const pad = { top: 10, right: 8, bottom: 26, left: 8 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  const colors = getColors();
  const dist = lastResult.retireDist;
  const minV = dist[0], maxV = Math.max(minV + 1000, dist[Math.floor(dist.length * 0.96)]);
  const bins = 24, counts = new Array(bins).fill(0), bw = (maxV - minV) / bins;
  for (const v of dist) {
    if (v > maxV) continue;
    counts[Math.min(bins - 1, Math.max(0, Math.floor((v - minV) / bw)))]++;
  }
  const maxC = Math.max(1, ...counts);
  const medBin = Math.min(bins - 1, Math.max(0, Math.floor((lastResult.p50[lastResult.retireIdx] - minV) / bw)));
  const cvarBin = Math.min(bins - 1, Math.max(0, Math.floor((lastResult.cvar05 - minV) / bw)));
  const barW = plotW / bins;

  histMeta = { pad, plotW, bins, minV, bw, counts, total: dist.length };

  ctx.clearRect(0, 0, W, H);
  for (let i = 0; i < bins; i++) {
    const bh = Math.max(counts[i] > 0 ? 3 : 0, (counts[i] / maxC) * plotH * scaleY);
    const x = pad.left + i * barW + 1.5;
    const w = Math.max(2, barW - 3);
    const y = pad.top + plotH - bh;
    const isHov = i === histHoverBin;
    ctx.fillStyle = i <= cvarBin ? colors.error : i === medBin ? colors.c2 : colors.c1;
    ctx.globalAlpha = isHov ? 1 : (i === medBin || i <= cvarBin ? 0.85 : 0.42);
    ctx.beginPath();
    ctx.roundRect(x, y, w, bh, [4, 4, 0, 0]);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors.border;
  ctx.beginPath(); ctx.moveTo(pad.left, pad.top + plotH); ctx.lineTo(W - pad.right, pad.top + plotH); ctx.stroke();

  ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left'; ctx.fillStyle = colors.error;
  ctx.fillText('CVaR: ' + fmtEUR(lastResult.cvar05), pad.left, pad.top + plotH + 7);
  ctx.textAlign = 'center'; ctx.fillStyle = colors.c2;
  ctx.fillText('Med: ' + fmtEUR(lastResult.p50[lastResult.retireIdx]), pad.left + plotW / 2, pad.top + plotH + 7);
  ctx.textAlign = 'right'; ctx.fillStyle = colors.muted;
  ctx.fillText('P96: ' + fmtEUR(maxV), W - pad.right, pad.top + plotH + 7);
}

function drawFrontierChart() {
  const canvas = document.getElementById('frontier-chart');
  if (!canvas || !frontierPoints || !frontierPoints.length) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const W = rect.width, H = rect.height;
  const pad = { top: 14, right: 20, bottom: 26, left: 58 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  const colors = getColors();

  const maxDD = Math.max(15, ...frontierPoints.map((p) => p.medianMDD)) * 1.12;
  const minW = Math.min(...frontierPoints.map((p) => p.medianRetire)) * 0.92;
  const maxW = Math.max(minW + 10000, ...frontierPoints.map((p) => p.medianRetire)) * 1.06;

  const xAt = (dd) => pad.left + (dd / maxDD) * plotW;
  const yAt = (w) => pad.top + plotH - ((w - minW) / (maxW - minW)) * plotH;

  ctx.clearRect(0, 0, W, H);
  ctx.font = '11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';

  // Grid
  ctx.strokeStyle = colors.border;
  for (let t = 0; t <= 2; t++) {
    const val = minW + ((maxW - minW) / 2) * t;
    const y = yAt(val);
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(W - pad.right, y); ctx.stroke();
    ctx.fillStyle = colors.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtEUR(val), pad.left - 6, y);
  }

  ctx.fillStyle = colors.muted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('Risiko: Median Max Drawdown (%) →', pad.left + plotW / 2, H - 15);

  // Connecting Frontier Curve
  ctx.strokeStyle = colors.c1;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 2;
  ctx.beginPath();
  frontierPoints.forEach((p, i) => {
    const x = xAt(p.medianMDD), y = yAt(p.medianRetire);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Interactive Points
  frontierHitPts = [];
  for (const p of frontierPoints) {
    const x = xAt(p.medianMDD), y = yAt(p.medianRetire);
    const isSel = Math.abs(p.equityWeight - state.equityWeight) < 5;
    frontierHitPts.push({ x, y, eq: p.equityWeight });
    if (isSel) {
      ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fillStyle = colors.c1; ctx.globalAlpha = 0.2; ctx.fill(); ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(x, y, isSel ? 5.5 : 3.8, 0, Math.PI * 2);
    ctx.fillStyle = isSel ? colors.c1 : colors.card;
    ctx.fill();
    ctx.strokeStyle = colors.c1;
    ctx.lineWidth = 2;
    ctx.stroke();

    if (p.equityWeight === 0 || p.equityWeight === 60 || p.equityWeight === 100 || isSel) {
      ctx.fillStyle = isSel ? colors.c1 : colors.muted;
      ctx.font = `${isSel ? '700' : '500'} 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(p.equityWeight + '%', x, y - 7);
    }
  }
}

function stopAnimation() {
  if (animRafId) {
    cancelAnimationFrame(animRafId);
    animRafId = null;
  }
  animProgress = 1;
  const btn = document.getElementById('btn-animate');
  if (btn) btn.classList.remove('btn-animating');
}

function playSimulationAnimation() {
  stopAnimation();
  if (!lastResult || prefersReducedMotion) {
    drawFanChart(1);
    drawHistogram(1);
    return;
  }
  const btn = document.getElementById('btn-animate');
  if (btn) btn.classList.add('btn-animating');
  const medTarget = lastResult.p50[lastResult.retireIdx];
  const survTarget = lastResult.survivalRate;
  const duration = 1250;
  const startTime = performance.now();

  function frame(now) {
    const raw = Math.max(0, Math.min(1, (now - startTime) / duration));
    const eased = 1 - Math.pow(1 - raw, 3);
    animProgress = eased;
    drawFanChart(eased);
    drawHistogram(eased);
    document.getElementById('kpi-median').textContent = fmtEUR(medTarget * eased);
    document.getElementById('kpi-survival').textContent = fmtPct(survTarget * eased, 1);
    document.getElementById('kpi-survival-bar').style.width = Math.max(2, Math.min(100, survTarget * eased)) + '%';

    if (raw < 1) {
      animRafId = requestAnimationFrame(frame);
    } else {
      animRafId = null;
      animProgress = 1;
      if (btn) btn.classList.remove('btn-animating');
      drawFanChart(1);
      drawHistogram(1);
    }
  }
  animRafId = requestAnimationFrame(frame);
}

function updatePlanner() {
  const inc = Math.max(0, state.plIncome);
  const fix = Math.max(0, state.plFixed);
  const cash = Math.max(0, state.plCash);
  const free = Math.max(0, inc - fix);
  const rate = inc > 0 ? (state.monthlySaving / inc) * 100 : 0;
  const emTarget = fix * 3;
  const emOk = cash >= emTarget;

  document.getElementById('pl-budget-out').textContent = `${fmtEURFull(free)} (${fmtPct(rate, 0)} Quote)`;
  const emEl = document.getElementById('pl-emergency-out');
  emEl.textContent = emOk ? `Gedeckt (${fmtEURFull(cash)})` : `Fehlen ${fmtEURFull(emTarget - cash)}`;
  emEl.style.color = emOk ? 'var(--success)' : 'var(--warning)';

  let survText;
  if (lastResult.survivalRate >= 90) {
    survText = `Entnahme abgesichert: ${fmtPct(lastResult.survivalRate, 1)} Survival Rate bis Alter ${lastResult.endAge}.`;
  } else if (solvedTarget && solvedTarget.reachable) {
    survText = `Sicherheitslücke (${fmtPct(lastResult.survivalRate, 1)}): Ab <strong>${fmtEURFull(solvedTarget.saving)}/Mon.</strong> erreichst du ≥ 90 % Sicherheit — klicke auf „Übernehmen“.`;
  } else if (solvedTarget && !solvedTarget.reachable) {
    survText = `Selbst mit 10.000 €/Mon. unter 90 % Sicherheit — reduziere die gewünschte Entnahme oder verschiebe den Ruhestand.`;
  } else {
    survText = `Sicherheitslücke (${fmtPct(lastResult.survivalRate, 1)} Survival Rate): Klicke auf „Berechnen“ für deine 90-%-Ziel-Sparrate.`;
  }

  const checks = [
    {
      ok: emOk,
      text: emOk
        ? `Notgroschen steht: ${fmtEURFull(cash)} decken mind. 3 Monats-Fixkosten (${fmtEURFull(emTarget)}).`
        : `Notgroschen zuerst aufbauen: Es fehlen noch ${fmtEURFull(emTarget - cash)} liquide auf dem Tagesgeldkonto.`,
    },
    {
      ok: state.ter <= 0.30,
      text: state.ter <= 0.30
        ? `Kosten im Griff: ${fmtPct(state.ter, 2)} TER liegt im optimalen ETF-Bereich (≤ 0,30 %).`
        : `Hohe Kosten (${fmtPct(state.ter, 2)} TER): Ein Wechsel auf einen Welt-ETF (≤ 0,25 %) spart langfristig Zehntausende Euro.`,
    },
    {
      ok: state.equityWeight >= 51,
      text: state.equityWeight >= 51
        ? `Steuer-Bonus aktiv: Mit ${state.equityWeight} % Aktienquote greift die volle 30-%-Teilfreistellung (§ 20 InvStG).`
        : `Unter 51 % Aktienquote: Teilfreistellung sinkt auf ${Math.round(lastResult.tfs * 100)} % — Aktien-ETF & Tagesgeld besser trennen.`,
    },
    {
      ok: lastResult.survivalRate >= 90,
      text: survText,
    },
    {
      ok: true,
      text: `FIFO-Tipp: FIFO gilt jeweils innerhalb desselben Fonds. Wenn du alle 10 Jahre einen anderen Welt-ETF (eigene ISIN) besparst, kannst du im Ruhestand getrennt zuerst die jüngsten Anteile verkaufen.`,
    },
  ];

  document.getElementById('pl-checklist').innerHTML = checks
    .map((c) => `
      <div class="list-item">
        <span class="status-badge ${c.ok ? 'ok' : 'warn'}">${c.ok ? '✓' : '!'}</span>
        <span>${c.text}</span>
      </div>`)
    .join('');
}

function updateAll(keepSolved = false, animate = false) {
  stopAnimation();
  if (state.retireAge <= state.startAge) { state.retireAge = state.startAge + 1; document.getElementById('in-retireAge').value = state.retireAge; }
  if (state.endAge <= state.retireAge) { state.endAge = state.retireAge + 1; document.getElementById('in-endAge').value = state.endAge; }
  if (!keepSolved) invalidateSolvedTarget();
  saveState();
  syncTaxSubToggles();
  updateAllSliderFills();

  document.getElementById('val-equityWeight').textContent = `${state.equityWeight} % / ${100 - state.equityWeight} %`;
  document.getElementById('val-rho').textContent = state.rho.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  document.getElementById('val-muEquity').textContent = fmtPct(state.muEquity, 2);
  document.getElementById('val-sigmaEquity').textContent = fmtPct(state.sigmaEquity, 1);
  document.getElementById('val-muBond').textContent = fmtPct(state.muBond, 1);
  document.getElementById('val-sigmaBond').textContent = fmtPct(state.sigmaBond, 1);
  document.getElementById('val-ter').textContent = fmtPct(state.ter, 2);
  document.getElementById('val-inflation').textContent = fmtPct(state.inflation, 1);
  document.getElementById('val-startAge').textContent = state.startAge + ' Jahre';
  document.getElementById('val-retireAge').textContent = state.retireAge + ' Jahre';
  document.getElementById('val-endAge').textContent = state.endAge + ' Jahre';
  document.getElementById('val-initialCapital').textContent = fmtEURFull(state.initialCapital);
  const invEl = document.getElementById('pl-invested');
  if (invEl && document.activeElement !== invEl) invEl.value = state.initialCapital;
  document.getElementById('val-monthlySaving').textContent = fmtEURFull(state.monthlySaving);
  document.getElementById('val-savingGrowth').textContent = fmtPct(state.savingGrowth, 1);
  document.getElementById('val-monthlyWithdrawal').textContent = fmtEURFull(state.monthlyWithdrawal);
  const totPen = (state.monthlyWithdrawal || 0) + (state.statutoryPension || 0);
  const tpEl = document.getElementById('val-totalPension');
  if (tpEl) tpEl.textContent = fmtEURFull(totPen) + '/Mon.';

  document.getElementById('btn-real').classList.toggle('active', state.realValues);
  document.getElementById('btn-nominal').classList.toggle('active', !state.realValues);

  const modelLabel = state.returnModel === 'bootstrap'
    ? 'Historischer Block-Bootstrap (1970–2024)'
    : state.returnModel === 'gbm' ? 'Log-Normal (GBM)' : 'Student-t (ν = 5, Fat Tails)';
  document.getElementById('model-subtitle').textContent =
    `${modelLabel} · ${state.equityWeight}/${100 - state.equityWeight} Rebalancing${state.guardrails ? ' · Guardrails −15 %' : ''} · ${state.taxEnabled ? (state.fifo ? 'FIFO' : 'Ø-Kosten') + (state.vorabpauschale ? ' + Vorabpauschale' : '') : 'Brutto'}`;

  lastResult = runSimulation(state);
  snapshotResult = snapshotConfig
    ? runSimulation({ ...snapshotConfig, realValues: state.realValues })
    : null;

  // Historical Crisis Time-Machine Replay
  const crisisBanner = document.getElementById('crisis-banner');
  const crisisLegend = document.getElementById('legend-crisis');
  if (activeCrisisId && CRISIS_SCENARIOS[activeCrisisId]) {
    const sc = CRISIS_SCENARIOS[activeCrisisId];
    activeCrisisReplay = runHistoricalReplay(state, sc.startYear, 'retire');
    crisisLegend.classList.remove('hidden');
    crisisBanner.innerHTML = `
      <span><strong>⏳ ${sc.label} (bei Renteneintritt):</strong> Depot bei Rente <strong>${fmtEUR(activeCrisisReplay.retireValue)}</strong> · Max DD −${fmtPct(activeCrisisReplay.maxDD, 1)} · <strong style="color:${activeCrisisReplay.survived ? 'var(--success)' : 'var(--error)'}">${activeCrisisReplay.survived ? '✓ Überlebt bis Alter ' + lastResult.endAge : '✕ Vor Alter ' + lastResult.endAge + ' aufgebraucht'}</strong></span>
      <button id="btn-clear-crisis" type="button" class="btn btn-subtle" style="padding:3px 9px;">Ausblenden</button>`;
    crisisBanner.classList.remove('hidden');
    document.getElementById('btn-clear-crisis').addEventListener('click', () => {
      activeCrisisId = null;
      activeCrisisReplay = null;
      document.querySelectorAll('.crisis-pill').forEach((p) => p.classList.remove('active'));
      updateAll(true);
    });
  } else {
    activeCrisisReplay = null;
    crisisLegend.classList.add('hidden');
    crisisBanner.classList.add('hidden');
  }

  // Recompute Markowitz Frontier only when Portfolio tab is visible (keeps slider drags ultra fast)
  if (!document.getElementById('panel-portfolio').classList.contains('hidden')) {
    frontierPoints = computeFrontier(state);
    drawFrontierChart();
  } else {
    frontierPoints = null;
  }

  const rIdx = lastResult.retireIdx;
  const med = lastResult.p50[rIdx];

  document.getElementById('kpi-retire-age').textContent = 'Alter ' + lastResult.retireAge;
  document.getElementById('kpi-median').textContent = fmtEUR(med);
  document.getElementById('kpi-p10-p90').textContent = `Bandbreite P10–P90: ${fmtEUR(lastResult.p10[rIdx])} – ${fmtEUR(lastResult.p90[rIdx])}`;
  document.getElementById('kpi-mode-tag').textContent = state.realValues ? 'Kaufkraft heute' : 'Nominal (€)';

  const dEl = document.getElementById('kpi-delta');
  if (snapshotResult) {
    const d = med - snapshotResult.p50[snapshotResult.retireIdx];
    dEl.textContent = (d >= 0 ? '+' : '') + fmtEUR(d) + ' vs. Vergleich';
    dEl.style.color = d >= 0 ? 'var(--success)' : 'var(--error)';
    dEl.style.background = d >= 0 ? 'var(--success-soft)' : 'var(--error-soft)';
    dEl.classList.remove('hidden');
  } else {
    dEl.classList.add('hidden');
  }

  // Unified Ampel thresholds: >= 90% green, 75-89.9% amber, < 75% red
  const survColor = lastResult.survivalRate >= 90 ? 'var(--success)' : lastResult.survivalRate >= 75 ? 'var(--warning)' : 'var(--error)';
  document.getElementById('kpi-end-age').textContent = 'bis Alter ' + lastResult.endAge;
  const sEl = document.getElementById('kpi-survival');
  sEl.textContent = fmtPct(lastResult.survivalRate, 1);
  sEl.style.color = survColor;
  const bar = document.getElementById('kpi-survival-bar');
  bar.style.width = Math.max(2, Math.min(100, lastResult.survivalRate)) + '%';
  bar.style.background = survColor;
  document.getElementById('kpi-withdrawal-info').textContent =
    state.monthlyWithdrawal > 0 ? `bei ${fmtEURFull(state.monthlyWithdrawal)}/Mon. netto (real)` : 'Keine Entnahme eingestellt';

  document.getElementById('kpi-cvar').textContent = fmtEUR(lastResult.cvar05);
  document.getElementById('kpi-mdd').textContent = '−' + fmtPct(lastResult.medianMDD, 1);
  document.getElementById('kpi-mdd-p90').textContent = 'P90: −' + fmtPct(lastResult.p90MDD, 1);
  document.getElementById('kpi-sharpe').textContent = lastResult.medianSharpe.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  document.getElementById('kpi-tfs-info').textContent = `TFS § 20: ${Math.round(lastResult.tfs * 100)} %`;

  // Dynamic Real vs Nominal Tax Card
  document.getElementById('kpi-tax-label').textContent = state.realValues ? 'Steuerlast (real)' : 'Steuerlast (nominal)';
  document.getElementById('kpi-tax').textContent = fmtEUR(lastResult.medianTaxDisplay);
  document.getElementById('kpi-tax-mode').textContent = state.taxEnabled ? `${state.fifo ? 'FIFO' : 'Ø-Basis'}${state.vorabpauschale ? ' + VP' : ''}` : 'Deaktiviert';

  const valAdj = state.realValues ? 'reale' : 'nominale';
  const ins = [
    { c: 'var(--c1)', t: `<strong>Tail-Risiko (CVaR 5 %):</strong> In den schlechtesten 5 % aller Marktszenarien beträgt das ${valAdj} Rentenkapital im Schnitt <strong>${fmtEUR(lastResult.cvar05)}</strong> (Median: ${fmtEUR(med)}).` },
    { c: lastResult.tfs === 0.3 ? 'var(--success)' : 'var(--warning)', t: `<strong>§ 20 InvStG:</strong> Bei ${state.equityWeight} % Aktienquote greift eine Teilfreistellung von <strong>${Math.round(lastResult.tfs * 100)} %</strong> (eff. Abgeltungssteuer ${fmtPct(26.375 * (1 - lastResult.tfs), 2)}).` },
    { c: survColor, t: `<strong>Entnahme-Tragfähigkeit:</strong> Bei ${fmtEURFull(state.monthlyWithdrawal)}/Mon. inflationsindexierter Netto-Entnahme überleben <strong>${fmtPct(lastResult.survivalRate, 1)}</strong> aller Pfade bis Alter ${lastResult.endAge}.` },
  ];
  document.getElementById('insights-list').innerHTML = ins
    .map((i) => `<div class="list-item"><span class="dot" style="background:${i.c}"></span><span>${i.t}</span></div>`)
    .join('');

  updatePlanner();
  if (animate) {
    playSimulationAnimation();
  } else {
    drawFanChart(1);
    drawHistogram(1);
  }
}

function renderEvents() {
  const list = document.getElementById('events-list');
  document.getElementById('events-badge').textContent = state.events.length;
  if (!state.events.length) {
    list.innerHTML = `<div class="muted" style="font-size:12px;">Noch keine Lebensereignisse hinterlegt.</div>`;
    return;
  }
  list.innerHTML = state.events
    .sort((a, b) => a.age - b.age)
    .map((e) => `
      <div class="list-item" style="justify-content:space-between;align-items:center;">
        <span><strong>Alter ${e.age}:</strong> ${escapeHtml(e.label)}</span>
        <span class="mono" style="display:flex;align-items:center;gap:8px;">
          <span style="color:${e.amount >= 0 ? 'var(--success)' : 'var(--error)'};font-weight:600;">${e.amount >= 0 ? '+' : ''}${fmtEURFull(e.amount)}</span>
          <button data-del="${e.id}" class="btn btn-subtle" style="padding:2px 7px;" aria-label="Ereignis löschen">✕</button>
        </span>
      </div>`)
    .join('');
  list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    state.events = state.events.filter((x) => x.id !== Number(b.getAttribute('data-del')));
    renderEvents();
    updateAll();
  }));
}

// Bind Sliders & Switches
['equityWeight','rho','muEquity','sigmaEquity','muBond','sigmaBond','ter','inflation','startAge','retireAge','endAge','initialCapital','monthlySaving','savingGrowth','monthlyWithdrawal'].forEach((k) => {
  document.getElementById('in-' + k).addEventListener('input', (e) => {
    state[k] = parseFloat(e.target.value);
    setActivePreset(null);
    updateAll();
  });
});
['crashShock','taxEnabled','fifo','vorabpauschale','guardrails'].forEach((k) => {
  document.getElementById('in-' + k).addEventListener('change', (e) => {
    state[k] = e.target.checked;
    setActivePreset(null);
    updateAll();
  });
});

document.querySelectorAll('.model-btn').forEach((b) => b.addEventListener('click', () => {
  const m = b.getAttribute('data-model');
  state.returnModel = m;
  state.fatTails = m === 'student_t';
  document.querySelectorAll('.model-btn').forEach((x) => x.classList.toggle('active', x === b));
  setActivePreset(null);
  updateAll(false, true);
}));

document.getElementById('in-statutoryPension').addEventListener('input', (e) => {
  state.statutoryPension = Math.max(0, parseFloat(e.target.value) || 0);
  saveState();
  const totPen = (state.monthlyWithdrawal || 0) + state.statutoryPension;
  document.getElementById('val-totalPension').textContent = fmtEURFull(totPen) + '/Mon.';
});

document.querySelectorAll('.crisis-pill').forEach((b) => b.addEventListener('click', () => {
  const cid = b.getAttribute('data-crisis');
  activeCrisisId = activeCrisisId === cid ? null : cid;
  document.querySelectorAll('.crisis-pill').forEach((p) => p.classList.toggle('active', p.getAttribute('data-crisis') === activeCrisisId));
  updateAll(true, Boolean(activeCrisisId));
}));

// Clickable Markowitz Frontier selection
document.getElementById('frontier-chart').addEventListener('click', (e) => {
  if (!frontierHitPts.length) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  let best = null, bestD = 28;
  for (const pt of frontierHitPts) {
    const d = Math.hypot(mx - pt.x, my - pt.y);
    if (d < bestD) { bestD = d; best = pt; }
  }
  if (best) {
    state.equityWeight = best.eq;
    document.getElementById('in-equityWeight').value = best.eq;
    setActivePreset(null);
    updateAll();
  }
});

// Share URL & PDF Report
document.getElementById('btn-share').addEventListener('click', async () => {
  const q = new URLSearchParams({
    a: state.startAge, r: state.retireAge, e: state.endAge,
    c: Math.round(state.initialCapital), s: Math.round(state.monthlySaving),
    w: Math.round(state.monthlyWithdrawal), eq: state.equityWeight,
    ter: state.ter, inf: state.inflation, m: state.returnModel || 'student_t',
    g: state.guardrails ? '1' : '0', pen: Math.round(state.statutoryPension || 0),
  });
  const url = `${window.location.origin}${window.location.pathname}?${q.toString()}`;
  try {
    await navigator.clipboard.writeText(url);
    const btn = document.getElementById('btn-share');
    btn.textContent = '✓ Link kopiert';
    setTimeout(() => { btn.textContent = '🔗 Teilen'; }, 2000);
  } catch { /* ignore */ }
});

document.getElementById('btn-print').addEventListener('click', () => window.print());

// Planner numeric inputs (persisted!)
document.getElementById('pl-income').addEventListener('input', (e) => { state.plIncome = Math.max(0, parseFloat(e.target.value) || 0); saveState(); updatePlanner(); });
document.getElementById('pl-fixed').addEventListener('input', (e) => { state.plFixed = Math.max(0, parseFloat(e.target.value) || 0); saveState(); updatePlanner(); });
document.getElementById('pl-cash').addEventListener('input', (e) => { state.plCash = Math.max(0, parseFloat(e.target.value) || 0); saveState(); updatePlanner(); });
document.getElementById('pl-invested').addEventListener('input', (e) => {
  const val = Math.max(0, parseFloat(e.target.value) || 0);
  state.initialCapital = val;
  document.getElementById('in-initialCapital').value = Math.min(500000, val);
  updateAll();
});

document.getElementById('btn-real').addEventListener('click', () => { state.realValues = true; updateAll(true); });
document.getElementById('btn-nominal').addEventListener('click', () => { state.realValues = false; updateAll(true); });
document.getElementById('btn-reseed').addEventListener('click', () => { state.seed = Math.floor(Math.random() * 1e9); updateAll(false, true); });
document.getElementById('btn-animate').addEventListener('click', playSimulationAnimation);
document.getElementById('btn-paths').addEventListener('click', (e) => {
  showSamplePaths = !showSamplePaths;
  e.currentTarget.textContent = showSamplePaths ? 'Pfade: An' : 'Pfade: Aus';
  drawFanChart(animProgress);
});
document.getElementById('btn-theme').addEventListener('click', toggleTheme);

document.getElementById('btn-reset').addEventListener('click', () => {
  Object.assign(state, { ...DEFAULT_CONFIG, events: [] });
  snapshotConfig = null;
  snapshotResult = null;
  document.getElementById('snapshot-dot').style.background = 'var(--muted)';
  document.getElementById('snapshot-label').textContent = 'Vergleich merken';
  document.getElementById('legend-snapshot').classList.add('hidden');
  localStorage.removeItem(STORAGE_KEY);
  setActivePreset('baseline');
  syncInputsFromState();
  renderEvents();
  updateAll();
});

document.getElementById('btn-apply-budget').addEventListener('click', () => {
  state.monthlySaving = Math.min(5000, Math.max(0, Math.round(((state.plIncome - state.plFixed) * 0.5) / 50) * 50));
  document.getElementById('in-monthlySaving').value = state.monthlySaving;
  updateAll();
});

document.getElementById('btn-solve-target').addEventListener('click', () => {
  solvedTarget = solveTargetSaving(state, 90, 10000);
  const out = document.getElementById('pl-target-out');
  const btn = document.getElementById('btn-apply-target');
  if (solvedTarget.reachable) {
    out.textContent = fmtEURFull(solvedTarget.saving) + '/Mon.';
    out.style.color = 'var(--primary)';
    btn.textContent = `${fmtEURFull(solvedTarget.saving)}/Mon. übernehmen`;
    btn.classList.remove('hidden');
  } else {
    out.textContent = '> 10.000 €/Mon.';
    out.style.color = 'var(--error)';
    btn.classList.add('hidden');
  }
  updatePlanner();
});

document.getElementById('btn-apply-target').addEventListener('click', () => {
  if (!solvedTarget || !solvedTarget.reachable) return;
  state.monthlySaving = solvedTarget.saving;
  document.getElementById('in-monthlySaving').value = Math.min(5000, solvedTarget.saving);
  updateAll();
});

document.getElementById('btn-snapshot').addEventListener('click', () => {
  const dot = document.getElementById('snapshot-dot');
  const lbl = document.getElementById('snapshot-label');
  const leg = document.getElementById('legend-snapshot');
  if (snapshotConfig) {
    snapshotConfig = null;
    snapshotResult = null;
    dot.style.background = 'var(--muted)';
    lbl.textContent = 'Vergleich merken';
    leg.classList.add('hidden');
  } else {
    snapshotConfig = JSON.parse(JSON.stringify(state));
    dot.style.background = 'var(--c4)';
    lbl.textContent = 'Vergleich löschen';
    leg.classList.remove('hidden');
  }
  updateAll(true);
});

document.getElementById('btn-export').addEventListener('click', () => {
  if (!lastResult) return;
  const csv = 'Alter;Eingezahlt;P10;P25;Median_P50;P75;P90\n' + lastResult.ages.map((a, i) =>
    [a, Math.round(lastResult.contrib[i]), Math.round(lastResult.p10[i]), Math.round(lastResult.p25[i]), Math.round(lastResult.p50[i]), Math.round(lastResult.p75[i]), Math.round(lastResult.p90[i])].join(';')
  ).join('\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a'); a.href = url; a.download = `finanz-kompass-${state.realValues ? 'real' : 'nominal'}.csv`; a.click(); URL.revokeObjectURL(url);
});

document.getElementById('ev-add').addEventListener('click', () => {
  const age = parseInt(document.getElementById('ev-age').value, 10);
  const amount = parseFloat(document.getElementById('ev-amount').value);
  const label = document.getElementById('ev-label').value.trim() || (amount >= 0 ? 'Zufluss' : 'Ausgabe');
  if (!isNaN(age) && !isNaN(amount) && amount !== 0) {
    state.events.push({ id: Date.now(), age, amount, label });
    document.getElementById('ev-label').value = '';
    renderEvents();
    updateAll();
  }
});

document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => {
  const t = b.getAttribute('data-tab');
  document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== 'panel-' + t));
  if (t === 'portfolio') {
    frontierPoints = computeFrontier(state);
    drawFrontierChart();
  }
}));

const presets = {
  baseline:      { returnModel: 'student_t', equityWeight: 100, rho: -0.2, muEquity: 7.5, sigmaEquity: 16, muBond: 3.2, sigmaBond: 6, ter: 0.2, inflation: 2.2, fatTails: true,  crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  bootstrap:     { returnModel: 'bootstrap', equityWeight: 100, rho: -0.2, muEquity: 7.5, sigmaEquity: 16, muBond: 3.2, sigmaBond: 6, ter: 0.2, inflation: 2.2, fatTails: false, crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  markowitz8020: { returnModel: 'student_t', equityWeight: 80,  rho: -0.2, muEquity: 7.5, sigmaEquity: 16, muBond: 3.2, sigmaBond: 6, ter: 0.2, inflation: 2.2, fatTails: true,  crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  corr2022:      { returnModel: 'student_t', equityWeight: 60,  rho: 0.4,  muEquity: 7.5, sigmaEquity: 16, muBond: 3.2, sigmaBond: 6, ter: 0.2, inflation: 2.2, fatTails: true,  crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  crash:         { returnModel: 'student_t', equityWeight: 100, rho: -0.2, muEquity: 7.5, sigmaEquity: 16, muBond: 3.2, sigmaBond: 6, ter: 0.2, inflation: 2.2, fatTails: true,  crashShock: true,  taxEnabled: true, fifo: true, vorabpauschale: true },
  activefund:    { returnModel: 'student_t', equityWeight: 100, rho: -0.2, muEquity: 7.5, sigmaEquity: 16, muBond: 3.2, sigmaBond: 6, ter: 1.5, inflation: 2.2, fatTails: true,  crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
};
document.querySelectorAll('.pill').forEach((b) => b.addEventListener('click', () => {
  const key = b.getAttribute('data-preset');
  const p = presets[key];
  if (!p) return;
  Object.assign(state, p);
  setActivePreset(key);
  syncInputsFromState();
  updateAll(false, true);
}));

// Fan Chart Mouse + Touch Tooltip
const canvas = document.getElementById('fan-chart');
const tooltip = document.getElementById('chart-tooltip');
function handleFanPointer(clientX) {
  if (!lastResult || animProgress < 0.999) return;
  const rect = canvas.getBoundingClientRect();
  const padLeft = rect.width < 440 ? 54 : 68;
  const plotW = rect.width - padLeft - 14;
  const idx = Math.round(((clientX - rect.left - padLeft) / plotW) * (lastResult.ages.length - 1));
  if (idx < 0 || idx >= lastResult.ages.length) { hoverIdx = -1; tooltip.classList.add('hidden'); drawFanChart(); return; }
  hoverIdx = idx;
  drawFanChart();
  const age = lastResult.ages[idx];
  const evs = state.events.filter((e) => e.age === age);
  const evHtml = evs.length
    ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border);color:var(--warning);">${evs.map((e) => `${escapeHtml(e.label)}: ${e.amount >= 0 ? '+' : ''}${fmtEUR(e.amount)}`).join('<br>')}</div>`
    : '';
  let snapHtml = '';
  if (snapshotResult) {
    const si = snapshotResult.ages.indexOf(age);
    if (si !== -1) {
      snapHtml = `<div class="tooltip-row tabular"><span style="color:var(--c4);font-weight:600;">Vergleich:</span><span class="mono">${fmtEUR(snapshotResult.p50[si])}</span></div>`;
    }
  }
  let crisisHtml = '';
  if (activeCrisisReplay && idx < activeCrisisReplay.values.length) {
    crisisHtml = `<div class="tooltip-row tabular"><span style="color:var(--error);font-weight:600;">Krise (${activeCrisisReplay.crisisStartYear}):</span><span class="mono">${fmtEUR(activeCrisisReplay.values[idx])}</span></div>`;
  }
  tooltip.innerHTML = `
    <div style="font-weight:700;margin-bottom:4px;">Alter ${age} · ${idx <= lastResult.retireIdx ? 'Ansparen' : 'Entnahme'}</div>
    <div class="tooltip-row tabular"><span class="muted">P90:</span><span class="mono">${fmtEUR(lastResult.p90[idx])}</span></div>
    <div class="tooltip-row tabular" style="font-weight:700;"><span style="color:var(--c1)">Median:</span><span class="mono">${fmtEUR(lastResult.p50[idx])}</span></div>
    <div class="tooltip-row tabular"><span class="muted">P10:</span><span class="mono">${fmtEUR(lastResult.p10[idx])}</span></div>
    <div class="tooltip-row tabular"><span style="color:var(--c3)">Eingezahlt:</span><span class="mono">${fmtEUR(lastResult.contrib[idx])}</span></div>
    ${snapHtml}${crisisHtml}${evHtml}`;
  tooltip.classList.remove('hidden');
  const tw = tooltip.offsetWidth || 225;
  const xp = padLeft + (idx / Math.max(1, lastResult.ages.length - 1)) * plotW;
  tooltip.style.left = (xp + 14 + tw > rect.width ? Math.max(8, xp - tw - 14) : xp + 14) + 'px';
}
canvas.addEventListener('mousemove', (e) => handleFanPointer(e.clientX));
canvas.addEventListener('touchstart', (e) => { if (e.touches.length) handleFanPointer(e.touches[0].clientX); }, { passive: true });
canvas.addEventListener('touchmove', (e) => { if (e.touches.length) handleFanPointer(e.touches[0].clientX); }, { passive: true });
canvas.addEventListener('mouseleave', () => { hoverIdx = -1; tooltip.classList.add('hidden'); drawFanChart(); });

// Histogram Interactive Tooltip
const histCanvas = document.getElementById('hist-chart');
const histTip = document.getElementById('hist-tooltip');
histCanvas.addEventListener('mousemove', (e) => {
  if (!histMeta) return;
  const rect = histCanvas.getBoundingClientRect();
  const rel = e.clientX - rect.left - histMeta.pad.left;
  const bin = Math.floor((rel / histMeta.plotW) * histMeta.bins);
  if (bin < 0 || bin >= histMeta.bins) { histHoverBin = -1; histTip.classList.add('hidden'); drawHistogram(); return; }
  histHoverBin = bin;
  drawHistogram();
  const lo = histMeta.minV + bin * histMeta.bw;
  const hi = lo + histMeta.bw;
  const pct = ((histMeta.counts[bin] / histMeta.total) * 100).toFixed(1).replace('.', ',');
  histTip.innerHTML = `
    <div style="font-weight:700;margin-bottom:3px;">${fmtEUR(lo)} – ${fmtEUR(hi)}</div>
    <div class="tooltip-row tabular"><span class="muted">Anteil Pfade:</span><span class="mono" style="font-weight:600;">${pct} % (${histMeta.counts[bin]})</span></div>`;
  histTip.classList.remove('hidden');
  const tw = histTip.offsetWidth || 180;
  const xp = histMeta.pad.left + ((bin + 0.5) / histMeta.bins) * histMeta.plotW;
  histTip.style.left = Math.max(6, Math.min(rect.width - tw - 6, xp - tw / 2)) + 'px';
});
histCanvas.addEventListener('mouseleave', () => { histHoverBin = -1; histTip.classList.add('hidden'); drawHistogram(); });

window.addEventListener('resize', () => { drawFanChart(); drawHistogram(); if (frontierPoints) drawFrontierChart(); });

syncThemeIcon();
syncInputsFromState();
renderEvents();
updateAll(false, true);
