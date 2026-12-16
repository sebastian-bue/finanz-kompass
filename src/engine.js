/**
 * Finanz-Kompass Quant — Shared Monte-Carlo & Historical Simulation Engine
 *
 * Models:
 * 1. Geometric Brownian Motion (Log-Normal)
 * 2. Standardized Student-t (Fat Tails, nu = 5, excess kurtosis = 6)
 * 3. Empirical 3-Year Moving-Block Bootstrap (1970–2024 global equities, bonds & German CPI)
 * 4. Deterministic Historical Crisis Replay (1973, 2000, 2008, 2022)
 * 5. German Investment Tax Act (§§ 18, 19, 20 InvStG): Teilfreistellung, Vorabpauschale, FIFO
 * 6. Dynamic Withdrawal Guardrails (Guyton-Klinger inspired −15% spending brake during >20% drawdowns)
 */

import { HISTORICAL_DATA } from './history.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed) {
  const rand = mulberry32(seed);
  let spare = null;

  function uniform() {
    return rand();
  }

  function normal() {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  }

  function studentTStd(nu = 5) {
    const z = normal();
    let chi2 = 0;
    for (let k = 0; k < nu; k++) {
      const g = normal();
      chi2 += g * g;
    }
    const t = z / Math.sqrt(chi2 / nu);
    return t * Math.sqrt((nu - 2) / nu);
  }

  return { uniform, normal, studentTStd };
}

/**
 * German Investment Tax Act (§ 20 InvStG) Teilfreistellung based on equity weight.
 */
export function getTeilfreistellung(equityWeight) {
  if (equityWeight >= 0.51) return 0.30; // Aktienfonds (§ 20 Abs. 1 InvStG)
  if (equityWeight >= 0.25) return 0.15; // Mischfonds (§ 20 Abs. 2 InvStG)
  return 0.0;
}

export const DEFAULT_CONFIG = {
  numPaths: 1000,
  startAge: 30,
  retireAge: 65,
  endAge: 90,
  initialCapital: 15000,
  monthlySaving: 500,
  savingGrowth: 2.0,      // % p.a.
  monthlyWithdrawal: 1800,
  statutoryPension: 0,    // Optional statutory pension (EUR/month net, real) for Rentenlücke helper
  guardrails: false,      // Dynamic −15% spending brake when real portfolio is >20% below peak
  equityWeight: 100,      // % (rest is bonds)
  muEquity: 7.5,          // % p.a. nominal
  sigmaEquity: 16.0,      // % p.a.
  muBond: 3.2,            // % p.a. nominal
  sigmaBond: 6.0,         // % p.a.
  rho: -0.2,              // Equity/Bond correlation
  ter: 0.20,              // % p.a.
  inflation: 2.2,         // % p.a.
  riskFreeReal: 0.5,      // % p.a. real
  returnModel: 'student_t', // 'gbm' | 'student_t' | 'bootstrap'
  fatTails: true,         // Legacy alias kept in sync with returnModel
  nu: 5,
  taxEnabled: true,
  fifo: true,
  vorabpauschale: true,
  basiszins: 2.5,         // % p.a. (§ 18 InvStG)
  crashShock: false,
  realValues: true,
  seed: 20261216,
  events: [],
  plIncome: 2800,
  plFixed: 1600,
  plCash: 5000,
};

function resolveReturnModel(cfg) {
  if (cfg.returnModel === 'bootstrap') return 'bootstrap';
  if (cfg.returnModel === 'gbm') return 'gbm';
  if (cfg.returnModel === 'student_t') return 'student_t';
  return cfg.fatTails ? 'student_t' : 'gbm';
}

/**
 * Core single-path stepper shared by Monte-Carlo and Historical Crisis Replay.
 */
function stepPath(cfg, getYearMarket) {
  const startAge = cfg.startAge;
  const retireAge = Math.max(startAge + 1, cfg.retireAge);
  const endAge = Math.max(retireAge + 1, cfg.endAge);
  const totalYears = endAge - startAge;
  const retireIdx = retireAge - startAge;

  const wE = cfg.equityWeight / 100;
  const ter = cfg.ter / 100;
  const savGrowth = cfg.savingGrowth / 100;
  const rfReal = cfg.riskFreeReal / 100;

  const tfs = getTeilfreistellung(wE);
  const ABGELT = 0.26375;
  const EFF_TAX = ABGELT * (1 - tfs);
  const FREIBETRAG = 1000;
  const basiszins = cfg.basiszins / 100;

  const eventMap = new Map();
  for (const ev of cfg.events || []) {
    eventMap.set(ev.age, (eventMap.get(ev.age) || 0) + ev.amount);
  }

  let lots = [{ value: cfg.initialCapital, costBasis: cfg.initialCapital }];
  const valuesNom = new Float64Array(totalYears + 1);
  const inflFactors = new Float64Array(totalYears + 1);
  valuesNom[0] = cfg.initialCapital;
  inflFactors[0] = 1;

  let peakReal = cfg.initialCapital;
  let retirePeakReal = 0;
  let maxDD = 0;
  let sumR = 0;
  let sumR2 = 0;
  let taxPaidReal = 0;
  let taxPaidNom = 0;
  let retireGainShare = 0;
  let cumInfl = 1;

  for (let y = 1; y <= totalYears; y++) {
    const age = startAge + y;
    const { rP, inflY } = getYearMarket(y, age, retireAge, ter);
    cumInfl *= 1 + inflY;
    inflFactors[y] = cumInfl;

    if (age <= retireAge) {
      const realR = (1 + rP) / (1 + inflY) - 1;
      sumR += realR;
      sumR2 += realR * realR;
    }

    const startTotal = lots.reduce((s, l) => s + l.value, 0);
    for (const lot of lots) {
      lot.value = Math.max(0, lot.value * (1 + rP));
    }

    let remFB = FREIBETRAG;

    function liquidateNet(netNeed) {
      if (netNeed <= 0.01) return;
      if (cfg.fifo) {
        for (let i = 0; i < lots.length && netNeed > 0.01; i++) {
          const lot = lots[i];
          if (lot.value <= 0.01) continue;
          const gR = cfg.taxEnabled && lot.value > lot.costBasis
            ? (lot.value - lot.costBasis) / lot.value
            : 0;
          const fullTaxable = lot.value * gR * (1 - tfs);
          const fbUsed = Math.min(remFB, fullTaxable);
          const fullTax = Math.max(0, fullTaxable - fbUsed) * ABGELT;
          const fullNet = lot.value - fullTax;

          if (fullNet <= netNeed) {
            netNeed -= fullNet;
            remFB -= fbUsed;
            taxPaidNom += fullTax;
            taxPaidReal += fullTax / cumInfl;
            lot.value = 0;
            lot.costBasis = 0;
          } else {
            const fbCap = gR > 0 ? remFB / ((1 - tfs) * gR) : Infinity;
            let gross;
            if (netNeed <= fbCap) {
              gross = netNeed;
              remFB -= gross * gR * (1 - tfs);
            } else {
              gross = (netNeed - remFB * ABGELT) / (1 - gR * EFF_TAX);
              const taxPart = Math.max(0, gross * gR * (1 - tfs) - remFB) * ABGELT;
              taxPaidNom += taxPart;
              taxPaidReal += taxPart / cumInfl;
              remFB = 0;
            }
            const frac = Math.min(1, gross / lot.value);
            lot.value *= 1 - frac;
            lot.costBasis *= 1 - frac;
            netNeed = 0;
          }
        }
        lots = lots.filter((l) => l.value > 0.01);
        if (!lots.length) lots = [{ value: 0, costBasis: 0 }];
      } else {
        const lot = lots[0];
        const gR = cfg.taxEnabled && lot.value > lot.costBasis
          ? (lot.value - lot.costBasis) / lot.value
          : 0;
        let gross = netNeed;
        if (cfg.taxEnabled && gR > 0) {
          const estTaxable = netNeed * gR * (1 - tfs);
          if (estTaxable > remFB) {
            gross = (netNeed - remFB * ABGELT) / (1 - gR * EFF_TAX);
            const taxPart = Math.max(0, gross * gR * (1 - tfs) - remFB) * ABGELT;
            taxPaidNom += taxPart;
            taxPaidReal += taxPart / cumInfl;
            remFB = 0;
          } else {
            remFB -= estTaxable;
          }
        }
        if (gross >= lot.value) {
          lot.value = 0;
          lot.costBasis = 0;
        } else {
          const f = gross / lot.value;
          lot.value -= gross;
          lot.costBasis *= 1 - f;
        }
      }
    }

    // Apply life events
    const evNom = (eventMap.get(age) || 0) * cumInfl;
    if (evNom > 0) {
      if (cfg.fifo) lots.push({ value: evNom, costBasis: evNom });
      else {
        lots[0].value += evNom;
        lots[0].costBasis += evNom;
      }
    } else if (evNom < 0) {
      liquidateNet(Math.abs(evNom));
    }

    if (age <= retireAge) {
      const annualSav = cfg.monthlySaving * 12 * Math.pow(1 + savGrowth, y - 1);
      const endSav = Math.max(0, annualSav * (1 + rP * 0.5));
      if (cfg.fifo) {
        lots.push({ value: endSav, costBasis: annualSav });
      } else {
        lots[0].value += endSav;
        lots[0].costBasis += annualSav;
      }

      // Vorabpauschale (§ 18 InvStG)
      if (cfg.taxEnabled && cfg.vorabpauschale && startTotal > 0 && rP > 0) {
        const vp = Math.min(startTotal * rP, startTotal * basiszins * 0.70);
        const taxableVP = vp * (1 - tfs);
        const usedFB = Math.min(remFB, taxableVP);
        remFB -= usedFB;
        const taxDue = Math.max(0, taxableVP - usedFB) * ABGELT;
        if (taxDue > 0) {
          taxPaidNom += taxDue;
          taxPaidReal += taxDue / cumInfl;
          const curT = lots.reduce((s, l) => s + l.value, 0);
          if (curT > taxDue) {
            const fac = (curT - taxDue) / curT;
            const taxedVP = Math.max(0, vp - usedFB / Math.max(1e-9, 1 - tfs));
            for (const lot of lots) {
              const sh = lot.value / curT;
              lot.value *= fac;
              lot.costBasis += taxedVP * sh;
            }
          }
        }
      }
    } else {
      // Withdrawal phase (with optional Guyton-Klinger −15% Crash-Bremse Guardrail)
      const preTotalReal = lots.reduce((s, l) => s + l.value, 0) / cumInfl;
      if (preTotalReal > retirePeakReal) retirePeakReal = preTotalReal;
      const drawdownInRetire = retirePeakReal > 0 ? (retirePeakReal - preTotalReal) / retirePeakReal : 0;
      const guardrailFactor = cfg.guardrails && drawdownInRetire >= 0.20 ? 0.85 : 1.0;
      liquidateNet(cfg.monthlyWithdrawal * 12 * cumInfl * guardrailFactor);
    }

    const endTotal = lots.reduce((s, l) => s + l.value, 0);
    valuesNom[y] = endTotal;
    const realVal = endTotal / cumInfl;

    if (y === retireIdx) {
      retirePeakReal = realVal;
      const totalBasis = lots.reduce((s, l) => s + l.costBasis, 0);
      retireGainShare = endTotal > 0 ? Math.max(0, (endTotal - totalBasis) / endTotal) : 0;
    }

    if (age <= retireAge) {
      if (realVal > peakReal) peakReal = realVal;
      if (peakReal > 0) {
        maxDD = Math.max(maxDD, (peakReal - realVal) / peakReal);
      }
    }
  }

  const meanR = sumR / retireIdx;
  const varR = Math.max(1e-9, sumR2 / retireIdx - meanR * meanR);
  const sharpe = (meanR - rfReal) / Math.sqrt(varR);

  return {
    valuesNom,
    inflFactors,
    maxDD,
    sharpe,
    taxPaidReal,
    taxPaidNom,
    retireGainShare,
    survived: valuesNom[totalYears] > 1,
  };
}

export function runSimulation(userCfg = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...userCfg };
  const model = resolveReturnModel(cfg);
  const numPaths = cfg.numPaths;
  const startAge = cfg.startAge;
  const retireAge = Math.max(startAge + 1, cfg.retireAge);
  const endAge = Math.max(retireAge + 1, cfg.endAge);
  const totalYears = endAge - startAge;
  const retireIdx = retireAge - startAge;
  const crashAge = Math.max(startAge + 1, retireAge - 1);

  const wE = cfg.equityWeight / 100;
  const wB = 1 - wE;
  const ter = cfg.ter / 100;
  const inflConst = cfg.inflation / 100;
  const savGrowth = cfg.savingGrowth / 100;
  const sigE = cfg.sigmaEquity / 100;
  const sigB = cfg.sigmaBond / 100;
  const driftE = Math.log(1 + Math.max(-0.9, cfg.muEquity / 100 - ter)) - 0.5 * sigE * sigE;
  const driftB = Math.log(1 + Math.max(-0.9, cfg.muBond / 100 - ter)) - 0.5 * sigB * sigB;
  const sqrtOneMinusRho2 = Math.sqrt(Math.max(0, 1 - cfg.rho * cfg.rho));
  const tfs = getTeilfreistellung(wE);

  const eventMap = new Map();
  for (const ev of cfg.events || []) {
    eventMap.set(ev.age, (eventMap.get(ev.age) || 0) + ev.amount);
  }

  const rng = createRng(cfg.seed);
  const valuesByYear = Array.from({ length: totalYears + 1 }, () => new Float64Array(numPaths));
  const contribNomByYear = new Float64Array(totalYears + 1);
  const contribRealByYear = new Float64Array(totalYears + 1);
  const maxDrawdowns = new Float64Array(numPaths);
  const pathSharpes = new Float64Array(numPaths);
  const taxesReal = new Float64Array(numPaths);
  const taxesNom = new Float64Array(numPaths);
  const retireGainShares = new Float64Array(numPaths);

  let cumContribNom = cfg.initialCapital;
  let cumContribReal = cfg.initialCapital;
  contribNomByYear[0] = cumContribNom;
  contribRealByYear[0] = cumContribReal;

  for (let y = 1; y <= totalYears; y++) {
    const age = startAge + y;
    const inflFactor = Math.pow(1 + inflConst, y);
    if (age <= retireAge) {
      const annualSavNom = cfg.monthlySaving * 12 * Math.pow(1 + savGrowth, y - 1);
      cumContribNom += annualSavNom;
      cumContribReal += annualSavNom / inflFactor;
    }
    const evReal = eventMap.get(age) || 0;
    if (evReal > 0) {
      cumContribNom += evReal * inflFactor;
      cumContribReal += evReal;
    }
    contribNomByYear[y] = cumContribNom;
    contribRealByYear[y] = cumContribReal;
  }

  const histLen = HISTORICAL_DATA.length;
  const BLOCK_LEN = 3;
  let survived = 0;

  for (let p = 0; p < numPaths; p++) {
    let blockStart = 0;
    let blockPos = BLOCK_LEN;

    const res = stepPath(cfg, (y, age) => {
      if (cfg.crashShock && age === crashAge) {
        return { rP: wE * -0.35 + wB * 0.04, inflY: inflConst };
      }
      if (model === 'bootstrap') {
        if (blockPos >= BLOCK_LEN) {
          blockStart = Math.floor(rng.uniform() * histLen);
          blockPos = 0;
        }
        const row = HISTORICAL_DATA[(blockStart + blockPos) % histLen];
        blockPos++;
        const rE = row[1] / 100 - ter;
        const rB = row[2] / 100 - ter;
        const inflY = row[3] / 100;
        return { rP: wE * rE + wB * rB, inflY };
      }
      const e1 = model === 'student_t' ? rng.studentTStd(cfg.nu) : rng.normal();
      const e2 = model === 'student_t' ? rng.studentTStd(cfg.nu) : rng.normal();
      const xB = cfg.rho * e1 + sqrtOneMinusRho2 * e2;
      const rE = Math.max(-0.92, Math.exp(driftE + sigE * e1) - 1);
      const rB = Math.max(-0.60, Math.exp(driftB + sigB * xB) - 1);
      return { rP: wE * rE + wB * rB, inflY: inflConst };
    });

    for (let y = 0; y <= totalYears; y++) {
      valuesByYear[y][p] = cfg.realValues ? res.valuesNom[y] / res.inflFactors[y] : res.valuesNom[y];
    }
    maxDrawdowns[p] = res.maxDD;
    pathSharpes[p] = res.sharpe;
    taxesReal[p] = res.taxPaidReal;
    taxesNom[p] = res.taxPaidNom;
    retireGainShares[p] = res.retireGainShare;
    if (res.survived) survived++;
  }

  const ages = [];
  const p10 = [];
  const p25 = [];
  const p50 = [];
  const p75 = [];
  const p90 = [];
  const contrib = [];

  const sampleCount = Math.min(30, numPaths);
  const sampleStep = Math.max(1, Math.floor(numPaths / sampleCount));
  const samplePaths = Array.from({ length: sampleCount }, () => new Array(totalYears + 1));

  for (let y = 0; y <= totalYears; y++) {
    ages.push(startAge + y);
    contrib.push(cfg.realValues ? contribRealByYear[y] : contribNomByYear[y]);
    for (let k = 0; k < sampleCount; k++) {
      samplePaths[k][y] = valuesByYear[y][k * sampleStep];
    }
    const s = Float64Array.from(valuesByYear[y]).sort();
    p10.push(s[Math.floor(numPaths * 0.10)]);
    p25.push(s[Math.floor(numPaths * 0.25)]);
    p50.push(s[Math.floor(numPaths * 0.50)]);
    p75.push(s[Math.floor(numPaths * 0.75)]);
    p90.push(s[Math.floor(numPaths * 0.90)]);
  }

  const retireDist = Array.from(valuesByYear[retireIdx]).sort((a, b) => a - b);
  const c5 = Math.max(1, Math.floor(numPaths * 0.05));
  const cvar05 = retireDist.slice(0, c5).reduce((a, b) => a + b, 0) / c5;

  const sDD = Float64Array.from(maxDrawdowns).sort();
  const sSh = Float64Array.from(pathSharpes).sort();
  const sTxR = Float64Array.from(taxesReal).sort();
  const sTxN = Float64Array.from(taxesNom).sort();
  const sGS = Float64Array.from(retireGainShares).sort();

  const medianTaxReal = sTxR[Math.floor(numPaths * 0.5)];
  const medianTaxNom = sTxN[Math.floor(numPaths * 0.5)];

  return {
    ages,
    p10,
    p25,
    p50,
    p75,
    p90,
    contrib,
    samplePaths,
    retireIdx,
    retireAge,
    endAge,
    retireDist,
    cvar05,
    tfs,
    survivalRate: (survived / numPaths) * 100,
    medianMDD: sDD[Math.floor(numPaths * 0.5)] * 100,
    p90MDD: sDD[Math.floor(numPaths * 0.9)] * 100,
    medianSharpe: sSh[Math.floor(numPaths * 0.5)],
    medianTaxReal,
    medianTaxNom,
    medianTaxDisplay: cfg.realValues ? medianTaxReal : medianTaxNom,
    medianGainShareRetire: sGS[Math.floor(numPaths * 0.5)],
  };
}

/**
 * Deterministic Historical Crisis Time-Machine Replay:
 * Aligns a real historical crisis startYear (e.g. 1973, 2000, 2008, 2022) with either
 * the start of accumulation ('start') or right at retirement entry ('retire'), wrapping cleanly over 1970–2024.
 */
export function runHistoricalReplay(userCfg, crisisStartYear, alignAt = 'retire') {
  const cfg = { ...DEFAULT_CONFIG, ...userCfg, crashShock: false };
  const startAge = cfg.startAge;
  const retireAge = Math.max(startAge + 1, cfg.retireAge);
  const endAge = Math.max(retireAge + 1, cfg.endAge);
  const totalYears = endAge - startAge;
  const retireIdx = retireAge - startAge;
  const wE = cfg.equityWeight / 100;
  const wB = 1 - wE;
  const histLen = HISTORICAL_DATA.length;

  const crisisIdx = Math.max(0, HISTORICAL_DATA.findIndex((r) => r[0] === crisisStartYear));
  const offset = alignAt === 'retire'
    ? ((crisisIdx - retireIdx) % histLen + histLen) % histLen
    : crisisIdx;

  const res = stepPath(cfg, (y, _age, _ret, ter) => {
    const row = HISTORICAL_DATA[(offset + y - 1) % histLen];
    const rE = row[1] / 100 - ter;
    const rB = row[2] / 100 - ter;
    const inflY = row[3] / 100;
    return { rP: wE * rE + wB * rB, inflY };
  });

  const values = new Array(totalYears + 1);
  for (let y = 0; y <= totalYears; y++) {
    values[y] = cfg.realValues ? res.valuesNom[y] / res.inflFactors[y] : res.valuesNom[y];
  }

  return {
    crisisStartYear,
    alignAt,
    values,
    retireValue: values[retireIdx],
    endValue: values[totalYears],
    survived: res.survived,
    maxDD: res.maxDD * 100,
  };
}

/**
 * Computes the Risk-Return Markowitz Frontier across 0%..100% equity weights (11 points).
 */
export function computeFrontier(userCfg) {
  const points = [];
  for (let eq = 0; eq <= 100; eq += 10) {
    const res = runSimulation({ ...userCfg, equityWeight: eq, numPaths: 250 });
    points.push({
      equityWeight: eq,
      medianRetire: res.p50[res.retireIdx],
      cvar05: res.cvar05,
      medianMDD: res.medianMDD,
      survivalRate: res.survivalRate,
      sharpe: res.medianSharpe,
    });
  }
  return points;
}

/**
 * Binary-search solver for the minimum monthly saving rate reaching targetSurvival (%).
 */
export function solveTargetSaving(cfg, targetSurvival = 90, maxSaving = 10000) {
  const maxCheck = runSimulation({ ...cfg, monthlySaving: maxSaving });
  if (maxCheck.survivalRate < targetSurvival) {
    return { saving: maxSaving, achievedSurvival: maxCheck.survivalRate, reachable: false };
  }
  let lo = 0;
  let hi = maxSaving;
  let best = maxSaving;
  let bestSurv = maxCheck.survivalRate;
  for (let i = 0; i < 11; i++) {
    const mid = Math.round(((lo + hi) / 2) / 25) * 25;
    const res = runSimulation({ ...cfg, monthlySaving: mid });
    if (res.survivalRate >= targetSurvival) {
      best = mid;
      bestSurv = res.survivalRate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return { saving: best, achievedSurvival: bestSurv, reachable: true };
}
