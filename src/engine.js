/**
 * Finanz-Kompass Quant — Shared Monte-Carlo Simulation Engine
 * Used by the browser web apps (index.html, einfach.html) and the 10,000-path study (study/run-study.mjs).
 *
 * Models:
 * - Geometric Brownian Motion (Log-Normal) & Standardized Student-t (Fat Tails, nu = 5)
 * - 2-Asset Correlated Markowitz Portfolio (Equities / Bonds via Cholesky decomposition)
 * - German Investment Tax Act (§§ 18, 19, 20 InvStG): Teilfreistellung, Vorabpauschale, Sparer-Pauschbetrag
 * - Exact FIFO tranche tracking vs. aggregated average cost basis (for both withdrawals and negative events)
 */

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
    // Standardize to unit variance: Var(t) = nu / (nu - 2)
    return t * Math.sqrt((nu - 2) / nu);
  }

  return { normal, studentTStd };
}

/**
 * German Investment Tax Act (§ 20 InvStG) Teilfreistellung based on equity weight.
 * @param {number} equityWeight Fraction in [0, 1]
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
  equityWeight: 100,      // % (rest is bonds)
  muEquity: 7.5,          // % p.a. nominal
  sigmaEquity: 16.0,      // % p.a.
  muBond: 3.2,            // % p.a. nominal
  sigmaBond: 6.0,         // % p.a.
  rho: -0.2,              // Equity/Bond correlation
  ter: 0.20,              // % p.a.
  inflation: 2.2,         // % p.a.
  riskFreeReal: 0.5,      // % p.a. real
  fatTails: true,
  nu: 5,
  taxEnabled: true,
  fifo: true,
  vorabpauschale: true,
  basiszins: 2.5,         // % p.a. (§ 18 InvStG)
  crashShock: false,
  realValues: true,
  seed: 20261216,
  events: [],
  // Personal planner fields persisted cleanly alongside simulation config
  plIncome: 2800,
  plFixed: 1600,
  plCash: 5000,
};

export function runSimulation(userCfg = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...userCfg };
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
  const infl = cfg.inflation / 100;
  const savGrowth = cfg.savingGrowth / 100;
  const sigE = cfg.sigmaEquity / 100;
  const sigB = cfg.sigmaBond / 100;
  const rfReal = cfg.riskFreeReal / 100;

  const driftE = Math.log(1 + Math.max(-0.9, cfg.muEquity / 100 - ter)) - 0.5 * sigE * sigE;
  const driftB = Math.log(1 + Math.max(-0.9, cfg.muBond / 100 - ter)) - 0.5 * sigB * sigB;
  const sqrtOneMinusRho2 = Math.sqrt(Math.max(0, 1 - cfg.rho * cfg.rho));

  const tfs = getTeilfreistellung(wE);
  const ABGELT = 0.26375; // 25% + 5.5% Soli (ohne Kirchensteuer)
  const EFF_TAX = ABGELT * (1 - tfs);
  const FREIBETRAG = 1000;
  const basiszins = cfg.basiszins / 100;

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

  // Track cumulative deposits accurately in both nominal and real (today's purchasing power at deposit date)
  let cumContribNom = cfg.initialCapital;
  let cumContribReal = cfg.initialCapital;
  contribNomByYear[0] = cumContribNom;
  contribRealByYear[0] = cumContribReal;

  for (let y = 1; y <= totalYears; y++) {
    const age = startAge + y;
    const inflFactor = Math.pow(1 + infl, y);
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

  let survived = 0;

  for (let p = 0; p < numPaths; p++) {
    let lots = [{ value: cfg.initialCapital, costBasis: cfg.initialCapital }];
    valuesByYear[0][p] = cfg.initialCapital;
    let peakReal = cfg.initialCapital;
    let maxDD = 0;
    let sumR = 0;
    let sumR2 = 0;
    let taxPaidReal = 0;
    let taxPaidNom = 0;

    for (let y = 1; y <= totalYears; y++) {
      const age = startAge + y;
      const inflFactor = Math.pow(1 + infl, y);

      let rP;
      if (cfg.crashShock && age === crashAge) {
        rP = wE * -0.35 + wB * 0.04;
      } else {
        const e1 = cfg.fatTails ? rng.studentTStd(cfg.nu) : rng.normal();
        const e2 = cfg.fatTails ? rng.studentTStd(cfg.nu) : rng.normal();
        const xB = cfg.rho * e1 + sqrtOneMinusRho2 * e2;
        const rE = Math.max(-0.92, Math.exp(driftE + sigE * e1) - 1);
        const rB = Math.max(-0.60, Math.exp(driftB + sigB * xB) - 1);
        rP = wE * rE + wB * rB;
      }

      if (age <= retireAge) {
        const realR = (1 + rP) / (1 + infl) - 1;
        sumR += realR;
        sumR2 += realR * realR;
      }

      const startTotal = lots.reduce((s, l) => s + l.value, 0);
      for (const lot of lots) {
        lot.value = Math.max(0, lot.value * (1 + rP));
      }

      let remFB = FREIBETRAG;

      // Liquidate netNeed EUR from lots (FIFO or avg cost) with German InvStG tax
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
              taxPaidReal += fullTax / inflFactor;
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
                taxPaidReal += taxPart / inflFactor;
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
              taxPaidReal += taxPart / inflFactor;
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

      // Apply life events (specified in today's purchasing power)
      const evNom = (eventMap.get(age) || 0) * inflFactor;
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
            taxPaidReal += taxDue / inflFactor;
            const curT = lots.reduce((s, l) => s + l.value, 0);
            if (curT > taxDue) {
              const fac = (curT - taxDue) / curT;
              const taxedVP = Math.max(0, vp - usedFB / Math.max(1e-9, 1 - tfs));
              for (const lot of lots) {
                const sh = lot.value / curT;
                lot.value *= fac;
                lot.costBasis += taxedVP * sh; // § 19 InvStG step-up
              }
            }
          }
        }
      } else {
        // Withdrawal phase
        liquidateNet(cfg.monthlyWithdrawal * 12 * inflFactor);
      }

      const endTotal = lots.reduce((s, l) => s + l.value, 0);
      valuesByYear[y][p] = endTotal;
      const realVal = endTotal / inflFactor;

      if (y === retireIdx) {
        const totalBasis = lots.reduce((s, l) => s + l.costBasis, 0);
        retireGainShares[p] = endTotal > 0 ? Math.max(0, (endTotal - totalBasis) / endTotal) : 0;
      }

      if (age <= retireAge) {
        if (realVal > peakReal) peakReal = realVal;
        if (peakReal > 0) {
          maxDD = Math.max(maxDD, (peakReal - realVal) / peakReal);
        }
      }
      if (y === totalYears && endTotal > 1) survived++;
    }

    maxDrawdowns[p] = maxDD;
    taxesReal[p] = taxPaidReal;
    taxesNom[p] = taxPaidNom;
    const meanR = sumR / retireIdx;
    const varR = Math.max(1e-9, sumR2 / retireIdx - meanR * meanR);
    pathSharpes[p] = (meanR - rfReal) / Math.sqrt(varR);
  }

  const ages = [];
  const p10 = [];
  const p25 = [];
  const p50 = [];
  const p75 = [];
  const p90 = [];
  const contrib = [];

  // Extract 30 representative individual paths for live Monte-Carlo trajectory animations
  const sampleCount = Math.min(30, numPaths);
  const sampleStep = Math.max(1, Math.floor(numPaths / sampleCount));
  const samplePaths = Array.from({ length: sampleCount }, () => new Array(totalYears + 1));

  for (let y = 0; y <= totalYears; y++) {
    const defl = cfg.realValues ? Math.pow(1 + infl, y) : 1;
    ages.push(startAge + y);
    contrib.push(cfg.realValues ? contribRealByYear[y] : contribNomByYear[y]);
    for (let k = 0; k < sampleCount; k++) {
      samplePaths[k][y] = valuesByYear[y][k * sampleStep] / defl;
    }
    const s = Float64Array.from(valuesByYear[y]).sort();
    p10.push(s[Math.floor(numPaths * 0.10)] / defl);
    p25.push(s[Math.floor(numPaths * 0.25)] / defl);
    p50.push(s[Math.floor(numPaths * 0.50)] / defl);
    p75.push(s[Math.floor(numPaths * 0.75)] / defl);
    p90.push(s[Math.floor(numPaths * 0.90)] / defl);
  }

  const retDefl = cfg.realValues ? Math.pow(1 + infl, retireIdx) : 1;
  const retireDist = Array.from(valuesByYear[retireIdx], (v) => v / retDefl).sort((a, b) => a - b);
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
 * Binary-search solver for the minimum monthly saving rate reaching targetSurvival (%).
 * Returns { saving, achievedSurvival, reachable }.
 */
export function solveTargetSaving(cfg, targetSurvival = 90, maxSaving = 10000) {
  // Check if even maxSaving reaches targetSurvival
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
