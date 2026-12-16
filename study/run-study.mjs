import { runSimulation } from '../src/engine.js';

const NUM_PATHS = 10000;

function summarize(res) {
  return {
    medianRetire: Math.round(res.p50[res.retireIdx]),
    p10Retire: Math.round(res.p10[res.retireIdx]),
    p90Retire: Math.round(res.p90[res.retireIdx]),
    cvar05Retire: Math.round(res.cvar05),
    survivalRate: Number(res.survivalRate.toFixed(2)),
    medianMaxDD: Number(res.medianMDD.toFixed(1)),
    p90MaxDD: Number(res.p90MDD.toFixed(1)),
    medianSharpe: Number(res.medianSharpe.toFixed(2)),
    medianTaxReal: Math.round(res.medianTaxReal),
  };
}

const run = (opts) => summarize(runSimulation({ numPaths: NUM_PATHS, ...opts }));

const results = {
  exp1_distribution: {
    gbm_normal: run({ fatTails: false }),
    student_t5: run({ fatTails: true }),
    gbm_crash35: run({ fatTails: false, crashShock: true }),
    student_t5_crash35: run({ fatTails: true, crashShock: true }),
  },
  exp2_allocation: {
    eq100_bd0: run({ fatTails: true, equityWeight: 100, rho: -0.2 }),
    eq80_bd20_neg: run({ fatTails: true, equityWeight: 80, rho: -0.2 }),
    eq60_bd40_neg: run({ fatTails: true, equityWeight: 60, rho: -0.2 }),
    eq40_bd60_neg: run({ fatTails: true, equityWeight: 40, rho: -0.2 }),
    eq80_bd20_pos: run({ fatTails: true, equityWeight: 80, rho: 0.4 }),
    eq60_bd40_pos: run({ fatTails: true, equityWeight: 60, rho: 0.4 }),
  },
  exp3_tax: {
    no_tax: run({ fatTails: true, taxEnabled: false }),
    avg_cost_no_vp: run({ fatTails: true, taxEnabled: true, fifo: false, vorabpauschale: false }),
    fifo_no_vp: run({ fatTails: true, taxEnabled: true, fifo: true, vorabpauschale: false }),
    fifo_with_vp: run({ fatTails: true, taxEnabled: true, fifo: true, vorabpauschale: true }),
  },
  exp4_ter_swr: {
    ter_020_w1500: run({ fatTails: true, ter: 0.2, monthlyWithdrawal: 1500 }),
    ter_020_w1800: run({ fatTails: true, ter: 0.2, monthlyWithdrawal: 1800 }),
    ter_020_w2200: run({ fatTails: true, ter: 0.2, monthlyWithdrawal: 2200 }),
    ter_150_w1500: run({ fatTails: true, ter: 1.5, monthlyWithdrawal: 1500 }),
    ter_150_w1800: run({ fatTails: true, ter: 1.5, monthlyWithdrawal: 1800 }),
  },
};

console.log(JSON.stringify(results, null, 2));
