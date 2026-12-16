import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng, getTeilfreistellung, runSimulation, solveTargetSaving } from '../src/engine.js';

test('§ 20 InvStG Teilfreistellung thresholds', () => {
  assert.equal(getTeilfreistellung(1.0), 0.30);
  assert.equal(getTeilfreistellung(0.51), 0.30);
  assert.equal(getTeilfreistellung(0.50), 0.15);
  assert.equal(getTeilfreistellung(0.25), 0.15);
  assert.equal(getTeilfreistellung(0.24), 0.0);
});

test('PRNG determinism and Student-t standardization', () => {
  const rng1 = createRng(12345);
  const rng2 = createRng(12345);
  for (let i = 0; i < 20; i++) {
    assert.equal(rng1.normal(), rng2.normal());
  }

  const rngT = createRng(999);
  const N = 20000;
  let sum = 0, sum2 = 0;
  for (let i = 0; i < N; i++) {
    const x = rngT.studentTStd(5);
    sum += x;
    sum2 += x * x;
  }
  const mean = sum / N;
  const variance = sum2 / N - mean * mean;
  assert.ok(Math.abs(mean) < 0.05, `Expected mean near 0, got ${mean}`);
  assert.ok(variance > 0.85 && variance < 1.15, `Expected variance near 1, got ${variance}`);
});

test('Higher TER strictly lowers median retirement wealth', () => {
  const lowTer = runSimulation({ numPaths: 500, ter: 0.2, seed: 42 });
  const highTer = runSimulation({ numPaths: 500, ter: 1.5, seed: 42 });
  assert.ok(lowTer.p50[lowTer.retireIdx] > highTer.p50[highTer.retireIdx]);
});

test('German tax lowers survival rate compared to gross simulation', () => {
  const gross = runSimulation({ numPaths: 500, taxEnabled: false, seed: 42 });
  const net = runSimulation({ numPaths: 500, taxEnabled: true, fifo: true, vorabpauschale: true, seed: 42 });
  assert.ok(gross.survivalRate >= net.survivalRate);
  assert.ok(net.medianTaxReal > 0);
  assert.ok(net.medianTaxNom >= net.medianTaxReal);
});

test('solveTargetSaving returns structured result and achieves >= 90% survival', () => {
  const cfg = { numPaths: 300, monthlyWithdrawal: 1200, seed: 42 };
  const solved = solveTargetSaving(cfg, 90, 5000);
  assert.equal(solved.reachable, true);
  assert.ok(solved.achievedSurvival >= 90);
  const res = runSimulation({ ...cfg, monthlySaving: solved.saving });
  assert.ok(res.survivalRate >= 90, `Expected >= 90% survival at ${solved.saving} EUR, got ${res.survivalRate}%`);
});

test('Negative life event realizes capital gains tax when taxEnabled is true', () => {
  const base = {
    numPaths: 200,
    startAge: 30,
    retireAge: 50,
    endAge: 52,
    initialCapital: 50000,
    monthlySaving: 0,
    monthlyWithdrawal: 0,
    vorabpauschale: false,
    events: [{ age: 45, amount: -40000, label: 'Immobilien-EK' }],
    seed: 42,
  };
  const gross = runSimulation({ ...base, taxEnabled: false });
  const net = runSimulation({ ...base, taxEnabled: true, fifo: true });
  assert.ok(net.medianTaxReal > 0, `Expected tax > 0 on negative event, got ${net.medianTaxReal}`);
  assert.ok(gross.p50[gross.retireIdx] > net.p50[net.retireIdx], 'Taxed negative event should leave less capital');
});

test('Real cumulative contributions are monotonic and do not decay in retirement', () => {
  const res = runSimulation({ numPaths: 100, startAge: 30, retireAge: 55, endAge: 80, realValues: true, events: [{ age: 40, amount: 20000, label: 'Bonus' }] });
  for (let i = 1; i < res.contrib.length; i++) {
    assert.ok(res.contrib[i] >= res.contrib[i - 1] - 0.01, `Expected monotonic contrib at index ${i}`);
  }
  assert.equal(res.contrib[res.retireIdx], res.contrib[res.contrib.length - 1]);
});
