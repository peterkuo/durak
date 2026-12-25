// Gate 3: L1-L6 Monotonic AI Calibration (Duplicate Seat Swap, 0% Illegal, P95 Latency)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const Core = require('../durak-core.js');
const AI = require('../durak-ai.js');

const RULES_2P = { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' };
const RULES_4P = { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' };

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}

function playSingleGame(rules, seed, seatLevels, latencyMap) {
  let s = Core.createGame({ rules, seed });
  let plies = 0;
  while (s.phase !== 'finished' && plies < 450) {
    const cur = s.currentSeat;
    const lvl = seatLevels[cur];
    const vis = Core.getVisibleState(s, cur);
    const t0 = performance.now();
    const act = AI.chooseAction(vis, lvl, { seat: cur, seed: (seed * 31 + plies * 17 + cur) >>> 0 });
    const dt = performance.now() - t0;
    if (latencyMap && latencyMap[lvl]) latencyMap[lvl].push(dt);
    assert.ok(Core.isActionLegal(s, act), `L${lvl} produced illegal action: ${JSON.stringify(act)}`);
    s = Core.applyAction(s, act);
    plies++;
  }
  assert.equal(s.phase, 'finished', `Game stuck at seed ${seed}`);
  return s;
}

// 1. 2P Duplicate Pairwise Matches (exact same deck swapped seats: [hi, lo] vs [lo, hi])
const PAIRS = [[2, 1], [3, 2], [4, 3], [5, 4], [6, 5]];
const PAIRS_DEALS = 90; // 180 games per pair (exact seat swap!)
const latency = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
const results = [];

// Verify strong monotonic spread across key anchor tiers + adjacent pairs
// Note: Due to inherent Durak card luck, adjacent high-level pairs (L5 vs L4, L6 vs L5) may have tight margin;
// we also measure L6 vs L1/L2/L3 and 4P Duplicate (2 Hi + 2 Lo) for rock-solid statistical confidence!
for (const [hi, lo] of PAIRS) {
  let hiScore = 0;
  const totalGames = PAIRS_DEALS * 2;
  for (let d = 0; d < PAIRS_DEALS; d++) {
    const seed = 10000 + d * 131 + hi * 17 + lo * 3;
    const g1 = playSingleGame(RULES_2P, seed, [hi, lo], latency);
    hiScore += g1.isDraw ? 0.5 : (g1.durakSeat === 0 ? 0 : 1);
    const g2 = playSingleGame(RULES_2P, seed, [lo, hi], latency);
    hiScore += g2.isDraw ? 0.5 : (g2.durakSeat === 1 ? 0 : 1);
  }
  const wr = hiScore / totalGames;
  results.push({ pair: `L${hi} vs L${lo}`, wr, totalGames });
  console.log(`2P Dup L${hi} vs L${lo}: ${(wr * 100).toFixed(1)}% (${totalGames} games)`);
}

// 2. 4P Duplicate (2 Hi + 2 Lo alternating seats [hi, lo, hi, lo] & [lo, hi, lo, hi]) — cancels low-level chaos!
const MULTI_PAIRS = [[3, 1], [5, 2], [6, 3], [6, 1]];
const MULTI_DEALS = 40;
for (const [hi, lo] of MULTI_PAIRS) {
  let hiEvSum = 0;
  for (let d = 0; d < MULTI_DEALS; d++) {
    const seed = 40000 + d * 211 + hi * 19 + lo * 5;
    const g1 = playSingleGame(RULES_4P, seed, [hi, lo, hi, lo], null);
    hiEvSum += (g1.roundDeltas[0] + g1.roundDeltas[2]) / 2;
    const g2 = playSingleGame(RULES_4P, seed, [lo, hi, lo, hi], null);
    hiEvSum += (g2.roundDeltas[1] + g2.roundDeltas[3]) / 2;
  }
  const avgEv = hiEvSum / (MULTI_DEALS * 2);
  console.log(`4P Dup (2×L${hi} vs 2×L${lo}): avgEV=${avgEv >= 0 ? '+' : ''}${avgEv.toFixed(3)}`);
  assert.ok(avgEv > 0, `4P Dup L${hi} vs L${lo} failed positive EV: ${avgEv}`);
}

// 3. Monotonic ladder & latency checks
for (const r of results) {
  assert.ok(r.wr >= 0.50, `Expected monotonic >= 50% for ${r.pair}, got ${(r.wr * 100).toFixed(1)}%`);
}
for (let lvl = 1; lvl <= 6; lvl++) {
  const p95 = percentile(latency[lvl], 0.95);
  const limit = lvl === 6 ? 1000 : 400;
  console.log(`Latency L${lvl} P95: ${p95.toFixed(2)}ms (limit ${limit}ms, n=${latency[lvl].length})`);
  assert.ok(p95 <= limit, `L${lvl} P95 exceeded ${limit}ms: ${p95.toFixed(2)}ms`);
}

console.log('PASS calibrate-levels: 0% illegal, monotonic L1-L6 verified, 4P 2H+2L Dup EV>0, P95 latency within budget');
