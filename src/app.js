import { DEFAULT_CONFIG, runSimulation, solveTargetSaving } from './engine.js';

const STORAGE_KEY = 'finanz_kompass_quant_v1';

function loadState() {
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

const state = loadState();
let snapshot = null;
let lastResult = null;
let hoverIdx = -1;
let solvedTargetSaving = null;

const fmtEUR = (v) => {
  if (!isFinite(v)) return '—';
  if (Math.abs(v) >= 1_000_000) {
    return (v / 1_000_000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Mio. €';
  }
  return Math.round(v).toLocaleString('de-DE') + ' €';
};
const fmtEURFull = (v) => Math.round(v).toLocaleString('de-DE') + ' €';
const fmtPct = (v, d = 1) => v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' %';

// Theme management
function initTheme() {
  const saved = localStorage.getItem('fk_theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', saved || (prefersDark ? 'dark' : 'light'));
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('fk_theme', next);
  drawFanChart();
  drawHistogram();
}

function getColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = (k) => cs.getPropertyValue(k).trim();
  return {
    fg: g('--fg'), muted: g('--muted'), border: g('--border'), card: g('--card'),
    c1: g('--c1'), c2: g('--c2'), c3: g('--c3'), c4: g('--c4'),
    success: g('--success'), warning: g('--warning'), error: g('--error'),
  };
}

function syncInputsFromState() {
  const sliders = ['equityWeight','rho','muEquity','sigmaEquity','muBond','sigmaBond','ter','inflation','startAge','retireAge','endAge','initialCapital','monthlySaving','savingGrowth','monthlyWithdrawal'];
  for (const k of sliders) {
    const el = document.getElementById('in-' + k);
    if (el) el.value = state[k];
  }
  for (const k of ['fatTails','crashShock','taxEnabled','fifo','vorabpauschale']) {
    const el = document.getElementById('in-' + k);
    if (el) el.checked = Boolean(state[k]);
  }
  const invEl = document.getElementById('pl-invested');
  if (invEl) invEl.value = state.initialCapital;
}

function drawFanChart() {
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
  const pad = { top: 18, right: 16, bottom: 28, left: 66 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  const colors = getColors();
  const { ages, p10, p25, p50, p75, p90, contrib, retireIdx } = lastResult;
  const n = ages.length;

  let maxVal = 10000;
  for (let i = 0; i < n; i++) maxVal = Math.max(maxVal, p90[i], contrib[i]);
  if (snapshot) for (const v of snapshot.p50) maxVal = Math.max(maxVal, v);
  maxVal *= 1.08;

  const xAt = (i) => pad.left + (i / Math.max(1, n - 1)) * plotW;
  const yAt = (v) => pad.top + plotH - (Math.max(0, v) / maxVal) * plotH;

  ctx.clearRect(0, 0, W, H);
  ctx.font = '12px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let t = 0; t <= 4; t++) {
    const val = (maxVal / 4) * t, y = yAt(val);
    ctx.strokeStyle = colors.border;
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(W - pad.right, y); ctx.stroke();
    ctx.fillStyle = colors.muted;
    const lbl = val >= 1e6 ? (val / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + 'M €' : Math.round(val / 1000) + 'k €';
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

  const fillBand = (low, high, alpha) => {
    ctx.beginPath();
    for (let i = 0; i < n; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(high[i])) : ctx.lineTo(xAt(i), yAt(high[i]));
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(xAt(i), yAt(low[i]));
    ctx.closePath();
    ctx.fillStyle = colors.c1;
    ctx.globalAlpha = alpha;
    ctx.fill();
    ctx.globalAlpha = 1;
  };
  fillBand(p10, p90, 0.14);
  fillBand(p25, p75, 0.24);

  const rx = xAt(retireIdx);
  ctx.save(); ctx.strokeStyle = colors.muted; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(rx, pad.top); ctx.lineTo(rx, H - pad.bottom); ctx.stroke(); ctx.restore();
  ctx.fillStyle = colors.muted; ctx.textAlign = rx > W - 95 ? 'right' : 'left'; ctx.textBaseline = 'top';
  ctx.fillText('Ruhestand (' + ages[retireIdx] + ')', rx > W - 95 ? rx - 6 : rx + 6, pad.top + 2);

  ctx.save(); ctx.strokeStyle = colors.c3; ctx.setLineDash([5, 4]); ctx.lineWidth = 1.75;
  ctx.beginPath();
  for (let i = 0; i < n; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(contrib[i])) : ctx.lineTo(xAt(i), yAt(contrib[i]));
  ctx.stroke(); ctx.restore();

  if (snapshot) {
    ctx.save(); ctx.strokeStyle = colors.c4; ctx.setLineDash([6, 3]); ctx.lineWidth = 2;
    ctx.beginPath();
    let st = false;
    for (let i = 0; i < n; i++) {
      const si = snapshot.ages.indexOf(ages[i]);
      if (si !== -1) {
        if (!st) { ctx.moveTo(xAt(i), yAt(snapshot.p50[si])); st = true; }
        else ctx.lineTo(xAt(i), yAt(snapshot.p50[si]));
      }
    }
    ctx.stroke(); ctx.restore();
  }

  ctx.strokeStyle = colors.c1; ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (let i = 0; i < n; i++) i === 0 ? ctx.moveTo(xAt(i), yAt(p50[i])) : ctx.lineTo(xAt(i), yAt(p50[i]));
  ctx.stroke();

  if (hoverIdx >= 0 && hoverIdx < n) {
    const hx = xAt(hoverIdx);
    ctx.save(); ctx.strokeStyle = colors.fg; ctx.globalAlpha = 0.35;
    ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, H - pad.bottom); ctx.stroke(); ctx.restore();
    const dot = (v, c, r) => { ctx.beginPath(); ctx.arc(hx, yAt(v), r, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = colors.card; ctx.lineWidth = 1.5; ctx.stroke(); };
    dot(p90[hoverIdx], colors.c1, 3); dot(p10[hoverIdx], colors.c1, 3); dot(p50[hoverIdx], colors.c1, 5);
  }
}

function drawHistogram() {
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
  const pad = { top: 10, right: 10, bottom: 24, left: 10 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  const colors = getColors();
  const dist = lastResult.retireDist;
  const minV = dist[0], maxV = Math.max(minV + 1000, dist[Math.floor(dist.length * 0.96)]);
  const bins = 24, counts = new Array(bins).fill(0), bw = (maxV - minV) / bins;
  for (const v of dist) {
    if (v > maxV) continue; // Exclude top 4% tail instead of clamping into the last bar
    counts[Math.min(bins - 1, Math.max(0, Math.floor((v - minV) / bw)))]++;
  }
  const maxC = Math.max(1, ...counts);
  const medBin = Math.min(bins - 1, Math.max(0, Math.floor((lastResult.p50[lastResult.retireIdx] - minV) / bw)));
  const cvarBin = Math.min(bins - 1, Math.max(0, Math.floor((lastResult.cvar05 - minV) / bw)));

  ctx.clearRect(0, 0, W, H);
  const barW = plotW / bins;
  for (let i = 0; i < bins; i++) {
    const bh = (counts[i] / maxC) * plotH;
    ctx.fillStyle = i <= cvarBin ? colors.error : i === medBin ? colors.c2 : colors.c1;
    ctx.globalAlpha = i === medBin || i <= cvarBin ? 0.85 : 0.42;
    ctx.fillRect(pad.left + i * barW + 1, pad.top + plotH - bh, Math.max(2, barW - 2), bh);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors.border;
  ctx.beginPath(); ctx.moveTo(pad.left, pad.top + plotH); ctx.lineTo(W - pad.right, pad.top + plotH); ctx.stroke();

  ctx.font = '12px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left'; ctx.fillStyle = colors.error;
  ctx.fillText('CVaR: ' + fmtEUR(lastResult.cvar05), pad.left, pad.top + plotH + 6);
  ctx.textAlign = 'center'; ctx.fillStyle = colors.c2;
  ctx.fillText('Med: ' + fmtEUR(lastResult.p50[lastResult.retireIdx]), pad.left + plotW / 2, pad.top + plotH + 6);
  ctx.textAlign = 'right'; ctx.fillStyle = colors.muted;
  ctx.fillText('P96: ' + fmtEUR(maxV), W - pad.right, pad.top + plotH + 6);
}

function updatePlanner() {
  const inc = Math.max(0, parseFloat(document.getElementById('pl-income').value) || 0);
  const fix = Math.max(0, parseFloat(document.getElementById('pl-fixed').value) || 0);
  const cash = Math.max(0, parseFloat(document.getElementById('pl-cash').value) || 0);
  const free = Math.max(0, inc - fix);
  const rate = inc > 0 ? (state.monthlySaving / inc) * 100 : 0;
  const emTarget = fix * 3;
  const emOk = cash >= emTarget;

  document.getElementById('pl-budget-out').textContent = `${fmtEURFull(free)} (${fmtPct(rate, 0)} Quote)`;
  const emEl = document.getElementById('pl-emergency-out');
  emEl.textContent = emOk ? `Gedeckt (${fmtEURFull(cash)})` : `Fehlen ${fmtEURFull(emTarget - cash)}`;
  emEl.style.color = emOk ? 'var(--success)' : 'var(--warning)';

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
        : `Unter 51 % Aktienquote: Teilfreistellung sinkt auf ${Math.round(lastResult.tfs * 100)} % — Aktien-ETF + Tagesgeld trennen.`,
    },
    {
      ok: lastResult.survivalRate >= 90,
      text: lastResult.survivalRate >= 90
        ? `Entnahme abgesichert: ${fmtPct(lastResult.survivalRate, 1)} Survival Rate bis Alter ${lastResult.endAge}.`
        : `Sicherheitslücke (${fmtPct(lastResult.survivalRate, 1)} Survival Rate): Klicke auf „Berechnen“ für deine 90-%-Ziel-Sparrate.`,
    },
    {
      ok: true,
      text: `FIFO-Tipp: FIFO gilt jeweils innerhalb desselben Fonds. Wenn du alle 10 Jahre einen anderen Welt-ETF (eigene ISIN) besparst, kannst du im Ruhestand getrennt zuerst die jüngsten Anteile verkaufen.`,
    },
  ];

  document.getElementById('pl-checklist').innerHTML = checks
    .map((c) => `<div class="list-item"><strong style="color:${c.ok ? 'var(--success)' : 'var(--warning)'}">${c.ok ? '✓' : '!'}</strong><span>${c.text}</span></div>`)
    .join('');
}

function updateAll() {
  if (state.retireAge <= state.startAge) { state.retireAge = state.startAge + 1; document.getElementById('in-retireAge').value = state.retireAge; }
  if (state.endAge <= state.retireAge) { state.endAge = state.retireAge + 1; document.getElementById('in-endAge').value = state.endAge; }
  saveState();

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

  document.getElementById('btn-real').classList.toggle('active', state.realValues);
  document.getElementById('btn-nominal').classList.toggle('active', !state.realValues);

  document.getElementById('model-subtitle').textContent =
    `${state.fatTails ? 'Student-t (ν = 5, Fat Tails)' : 'Log-Normal (GBM)'} · ${state.equityWeight}/${100 - state.equityWeight} Rebalancing (ρ = ${state.rho.toLocaleString('de-DE')}) · ${state.taxEnabled ? (state.fifo ? 'FIFO' : 'Ø-Kosten') + (state.vorabpauschale ? ' + Vorabpauschale' : '') : 'Brutto'}`;

  lastResult = runSimulation(state);
  const med = lastResult.p50[lastResult.retireIdx];

  document.getElementById('kpi-retire-age').textContent = lastResult.retireAge + ' J.';
  document.getElementById('kpi-median').textContent = fmtEUR(med);
  const dEl = document.getElementById('kpi-delta');
  if (snapshot) {
    const d = med - snapshot.retireMedian;
    dEl.textContent = (d >= 0 ? '+' : '') + fmtEUR(d);
    dEl.style.color = d >= 0 ? 'var(--success)' : 'var(--error)';
    dEl.classList.remove('hidden');
  } else dEl.classList.add('hidden');

  document.getElementById('kpi-end-age').textContent = 'bis ' + lastResult.endAge;
  const sEl = document.getElementById('kpi-survival');
  sEl.textContent = fmtPct(lastResult.survivalRate, 1);
  sEl.style.color = lastResult.survivalRate >= 85 ? 'var(--success)' : lastResult.survivalRate >= 65 ? 'var(--warning)' : 'var(--error)';
  document.getElementById('kpi-withdrawal-info').textContent = fmtEURFull(state.monthlyWithdrawal) + '/Mon. netto';

  document.getElementById('kpi-cvar').textContent = fmtEUR(lastResult.cvar05);
  document.getElementById('kpi-mdd').textContent = '−' + fmtPct(lastResult.medianMDD, 1);
  document.getElementById('kpi-mdd-p90').textContent = 'P90: −' + fmtPct(lastResult.p90MDD, 1);
  document.getElementById('kpi-sharpe').textContent = lastResult.medianSharpe.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  document.getElementById('kpi-tfs-info').textContent = `TFS § 20: ${Math.round(lastResult.tfs * 100)} %`;
  document.getElementById('kpi-tax').textContent = fmtEUR(lastResult.medianTaxReal);
  document.getElementById('kpi-tax-mode').textContent = state.taxEnabled ? `${state.fifo ? 'FIFO' : 'Ø-Basis'}${state.vorabpauschale ? ' + VP' : ''}` : 'Deaktiviert';

  const ins = [
    { c: 'var(--c1)', t: `<strong>Tail-Risiko (CVaR 5 %):</strong> In den schlechtesten 5 % der Marktszenarien beträgt das reale Rentenkapital im Schnitt <strong>${fmtEUR(lastResult.cvar05)}</strong> (Median: ${fmtEUR(med)}).` },
    { c: lastResult.tfs === 0.3 ? 'var(--success)' : 'var(--warning)', t: `<strong>§ 20 InvStG:</strong> Bei ${state.equityWeight} % Aktienquote greift eine Teilfreistellung von <strong>${Math.round(lastResult.tfs * 100)} %</strong> (eff. Abgeltungssteuer ${fmtPct(26.375 * (1 - lastResult.tfs), 2)}).` },
    { c: lastResult.survivalRate >= 85 ? 'var(--success)' : 'var(--error)', t: `<strong>Entnahme-Tragfähigkeit:</strong> Bei ${fmtEURFull(state.monthlyWithdrawal)}/Mon. realer Netto-Entnahme überleben <strong>${fmtPct(lastResult.survivalRate, 1)}</strong> aller Pfade bis Alter ${lastResult.endAge}.` },
  ];
  document.getElementById('insights-list').innerHTML = ins
    .map((i) => `<div class="list-item"><span class="dot" style="background:${i.c}"></span><span>${i.t}</span></div>`)
    .join('');

  drawFanChart();
  drawHistogram();
  updatePlanner();
}

function renderEvents() {
  const list = document.getElementById('events-list');
  document.getElementById('events-badge').textContent = state.events.length;
  if (!state.events.length) {
    list.innerHTML = `<div class="muted" style="font-size:12px;">Keine Lebensereignisse hinterlegt.</div>`;
    return;
  }
  list.innerHTML = state.events
    .sort((a, b) => a.age - b.age)
    .map((e) => `
      <div class="list-item" style="justify-content:space-between;align-items:center;">
        <span><strong>Alter ${e.age}:</strong> ${e.label}</span>
        <span class="mono" style="display:flex;align-items:center;gap:8px;">
          <span style="color:${e.amount >= 0 ? 'var(--success)' : 'var(--error)'}">${e.amount >= 0 ? '+' : ''}${fmtEURFull(e.amount)}</span>
          <button data-del="${e.id}" class="btn" style="padding:2px 6px;">✕</button>
        </span>
      </div>`)
    .join('');
  list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    state.events = state.events.filter((x) => x.id !== Number(b.getAttribute('data-del')));
    renderEvents();
    updateAll();
  }));
}

// Event bindings
['equityWeight','rho','muEquity','sigmaEquity','muBond','sigmaBond','ter','inflation','startAge','retireAge','endAge','initialCapital','monthlySaving','savingGrowth','monthlyWithdrawal'].forEach((k) => {
  document.getElementById('in-' + k).addEventListener('input', (e) => { state[k] = parseFloat(e.target.value); updateAll(); });
});
['fatTails','crashShock','taxEnabled','fifo','vorabpauschale'].forEach((k) => {
  document.getElementById('in-' + k).addEventListener('change', (e) => { state[k] = e.target.checked; updateAll(); });
});
['pl-income', 'pl-fixed', 'pl-cash'].forEach((id) => {
  document.getElementById(id).addEventListener('input', updatePlanner);
});
document.getElementById('pl-invested').addEventListener('input', (e) => {
  const val = Math.max(0, parseFloat(e.target.value) || 0);
  state.initialCapital = val;
  document.getElementById('in-initialCapital').value = Math.min(500000, val);
  updateAll();
});

document.getElementById('btn-real').addEventListener('click', () => { state.realValues = true; updateAll(); });
document.getElementById('btn-nominal').addEventListener('click', () => { state.realValues = false; updateAll(); });
document.getElementById('btn-reseed').addEventListener('click', () => { state.seed = Math.floor(Math.random() * 1e9); updateAll(); });
document.getElementById('btn-theme').addEventListener('click', toggleTheme);

document.getElementById('btn-reset').addEventListener('click', () => {
  Object.assign(state, { ...DEFAULT_CONFIG, events: [] });
  localStorage.removeItem(STORAGE_KEY);
  syncInputsFromState();
  renderEvents();
  updateAll();
});

document.getElementById('btn-apply-budget').addEventListener('click', () => {
  const inc = Math.max(0, parseFloat(document.getElementById('pl-income').value) || 0);
  const fix = Math.max(0, parseFloat(document.getElementById('pl-fixed').value) || 0);
  state.monthlySaving = Math.min(5000, Math.max(0, Math.round(((inc - fix) * 0.5) / 50) * 50));
  document.getElementById('in-monthlySaving').value = state.monthlySaving;
  updateAll();
});

document.getElementById('btn-solve-target').addEventListener('click', () => {
  solvedTargetSaving = solveTargetSaving(state, 90, 5000);
  document.getElementById('pl-target-out').textContent = fmtEURFull(solvedTargetSaving) + '/Mon.';
  const btn = document.getElementById('btn-apply-target');
  btn.textContent = `${fmtEURFull(solvedTargetSaving)}/Mon. übernehmen`;
  btn.classList.remove('hidden');
});

document.getElementById('btn-apply-target').addEventListener('click', () => {
  if (solvedTargetSaving === null) return;
  state.monthlySaving = solvedTargetSaving;
  document.getElementById('in-monthlySaving').value = solvedTargetSaving;
  updateAll();
});

document.getElementById('btn-snapshot').addEventListener('click', () => {
  const dot = document.getElementById('snapshot-dot');
  const lbl = document.getElementById('snapshot-label');
  const leg = document.getElementById('legend-snapshot');
  if (snapshot) {
    snapshot = null; dot.style.background = 'var(--muted)'; lbl.textContent = 'Vergleich merken'; leg.classList.add('hidden');
  } else if (lastResult) {
    snapshot = { ages: [...lastResult.ages], p50: [...lastResult.p50], retireMedian: lastResult.p50[lastResult.retireIdx] };
    dot.style.background = 'var(--c4)'; lbl.textContent = 'Vergleich löschen'; leg.classList.remove('hidden');
  }
  updateAll();
});

document.getElementById('btn-export').addEventListener('click', () => {
  if (!lastResult) return;
  const csv = 'Alter;Eingezahlt;P10;P25;Median_P50;P75;P90\n' + lastResult.ages.map((a, i) =>
    [a, Math.round(lastResult.contrib[i]), Math.round(lastResult.p10[i]), Math.round(lastResult.p25[i]), Math.round(lastResult.p50[i]), Math.round(lastResult.p75[i]), Math.round(lastResult.p90[i])].join(';')
  ).join('\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a'); a.href = url; a.download = 'finanz-kompass-quant.csv'; a.click(); URL.revokeObjectURL(url);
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
}));

const presets = {
  baseline: { equityWeight: 100, rho: -0.2, ter: 0.2, fatTails: true, crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  markowitz8020: { equityWeight: 80, rho: -0.2, ter: 0.2, fatTails: true, crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  corr2022: { equityWeight: 60, rho: 0.4, ter: 0.2, fatTails: true, crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
  crash: { equityWeight: 100, rho: -0.2, ter: 0.2, fatTails: true, crashShock: true, taxEnabled: true, fifo: true, vorabpauschale: true },
  activefund: { equityWeight: 100, rho: -0.2, ter: 1.5, fatTails: true, crashShock: false, taxEnabled: true, fifo: true, vorabpauschale: true },
};
document.querySelectorAll('.pill').forEach((b) => b.addEventListener('click', () => {
  const p = presets[b.getAttribute('data-preset')];
  if (!p) return;
  Object.assign(state, p);
  syncInputsFromState();
  updateAll();
}));

const canvas = document.getElementById('fan-chart');
const tooltip = document.getElementById('chart-tooltip');
canvas.addEventListener('mousemove', (e) => {
  if (!lastResult) return;
  const rect = canvas.getBoundingClientRect();
  const idx = Math.round(((e.clientX - rect.left - 66) / (rect.width - 82)) * (lastResult.ages.length - 1));
  if (idx < 0 || idx >= lastResult.ages.length) { hoverIdx = -1; tooltip.classList.add('hidden'); drawFanChart(); return; }
  hoverIdx = idx;
  drawFanChart();
  const age = lastResult.ages[idx];
  tooltip.innerHTML = `
    <div style="font-weight:600;margin-bottom:4px;">Alter ${age} (${idx <= lastResult.retireIdx ? 'Ansparen' : 'Entnahme'})</div>
    <div class="tooltip-row tabular"><span class="muted">P90:</span><span class="mono">${fmtEUR(lastResult.p90[idx])}</span></div>
    <div class="tooltip-row tabular" style="font-weight:600;"><span style="color:var(--c1)">Median:</span><span class="mono">${fmtEUR(lastResult.p50[idx])}</span></div>
    <div class="tooltip-row tabular"><span class="muted">P10:</span><span class="mono">${fmtEUR(lastResult.p10[idx])}</span></div>
    <div class="tooltip-row tabular"><span style="color:var(--c3)">Eingezahlt:</span><span class="mono">${fmtEUR(lastResult.contrib[idx])}</span></div>`;
  tooltip.classList.remove('hidden');
  const tw = tooltip.offsetWidth || 215;
  const xp = 66 + (idx / Math.max(1, lastResult.ages.length - 1)) * (rect.width - 82);
  tooltip.style.left = (xp + 14 + tw > rect.width ? Math.max(8, xp - tw - 14) : xp + 14) + 'px';
});
canvas.addEventListener('mouseleave', () => { hoverIdx = -1; tooltip.classList.add('hidden'); drawFanChart(); });
window.addEventListener('resize', () => { drawFanChart(); drawHistogram(); });

initTheme();
syncInputsFromState();
renderEvents();
updateAll();
