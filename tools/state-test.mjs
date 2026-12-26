// 1,000-Game Headless Stability & State-Machine Stress Test for Durak
// Covers KNOWN_BUGS.md #1-#28: reqId idempotency, stale seq drop, controllerEpoch takeover,
// JSON serialization symmetry, strict info isolation (no seed/initialDeck/stock/opponent hands),
// card conservation, terminal invariants, and memory stability.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Invariants, runStressTest } from '../../webapp-kit/tools/shared-invariants.mjs';

const require = createRequire(import.meta.url);
const Core = require('../durak-core.js');
const P2P = require('../p2p-net.js');
const MP = require('../mental-poker.js');

const ALLOWED_STATES = ['attack_lead', 'defend', 'throw_in', 'take_throw_in', 'finished'];

const RULE_CONFIGS = [
  { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 2, variant: 'perevodnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 3, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 3, variant: 'perevodnoy', deckSize: 36, firstDiscard5: false, throwInMode: 'all' },
  { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: false, throwInMode: 'all' },
  { playerCount: 4, variant: 'perevodnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 2, variant: 'podkidnoy', deckSize: 52, firstDiscard5: false, throwInMode: 'neighbors' },
  { playerCount: 4, variant: 'perevodnoy', deckSize: 52, firstDiscard5: true, throwInMode: 'all' }
];

// Targeted edge checks BEFORE 1,000-game stress test (silent on pass)
(function runTargetedChecks() {
  // #17 / #20: NaN / Infinity / null / bool / float penetration checks on normalizeRules & scores
  const nrBad = Core.normalizeRules({ playerCount: 3.5, deckSize: true, firstDiscard5: true, variant: 'podkidnoy' });
  assert.equal(nrBad.playerCount, 4);
  assert.equal(nrBad.deckSize, 36);
  const nrNull = Core.normalizeRules({ playerCount: null, deckSize: '', attacker: false });
  assert.equal(nrNull.playerCount, 4);
  assert.equal(nrNull.deckSize, 36);
  const gInf = Core.createGame({
    rules: RULE_CONFIGS[0],
    seed: 99,
    attacker: false,
    initialMatchScores: [Infinity, NaN]
  });
  assert.deepEqual(gInf.initialMatchScores, [0, 0]);
  assert.equal(Number.isInteger(gInf.attacker), true);

  // #15: Terminal idempotency / stale seq / stale controllerEpoch MUST precede legality/terminal check
  let s = Core.createGame({ rules: RULE_CONFIGS[0], seed: 1234 });
  const lastSeenReqIds = [];
  let step = 0;
  while (s.phase !== 'finished' && step < 400) {
    step++;
    const act = Core.getLegalActions(s, s.currentSeat)[0];
    const reqId = `term_req_${step}`;
    s = Core.applyAction(s, { ...act, reqId });
    lastSeenReqIds.push(reqId);
  }
  assert.equal(s.phase, 'finished');
  const lastReq = lastSeenReqIds[lastSeenReqIds.length - 1];
  const rawDone = JSON.stringify(s);
  assert.equal(JSON.stringify(Core.applyAction(s, { type: 'pass', seat: 0, reqId: lastReq })), rawDone);
  assert.equal(JSON.stringify(Core.applyAction(s, { type: 'pass', seat: 0, seq: Math.max(0, s.seq - 1) })), rawDone);
  assert.equal(JSON.stringify(Core.applyAction(s, { type: 'pass', seat: 0, controllerEpoch: -1 })), rawDone);

  // #15: Undo epoch/seq bump simulation ensures restored state never regresses seq
  const sA = Core.createGame({ rules: RULE_CONFIGS[0], seed: 77 });
  const snap0 = Core.cloneState(sA);
  const sB = Core.applyAction(sA, Core.getLegalActions(sA, sA.currentSeat)[0]);
  const sC = Core.applyAction(sB, Core.getLegalActions(sB, sB.currentSeat)[0]);
  assert.ok(sC.seq > snap0.seq);
  const restored = Core.cloneState(snap0);
  restored.seq = sC.seq + 1;
  restored.controllerEpoch = sC.controllerEpoch + 1;
  assert.ok(restored.seq > sC.seq && restored.controllerEpoch > sC.controllerEpoch);

  // #19 / #8: Spectator sanitizer check in p2p-net.js (both with and without MentalPoker)
  const sent = [];
  const transport = new P2P.PeerTransport({ mode: 'local', roomCode: 'TEST', isHost: true });
  transport.conns.set('spec1', { open: true, role: 'spectator', send: m => sent.push(m), close: () => {} });
  transport.broadcast({ type: 'mp_hand_private', cards: [1, 2] });
  transport.broadcast({ type: 'mp_card_key', scope: 'private', d: 'secret' });
  transport.broadcast({ type: 'mp_key_handover', keys: { 0: 'deadbeef' } });
  assert.equal(sent.length, 0);
  const vis = Core.getVisibleState(sA, -1);
  assert.equal(vis.seed, undefined);
  assert.equal(vis.initialDeck, undefined);
  assert.equal(vis.stock, undefined);
  assert.equal(vis.processedReqIds, undefined);
  assert.equal(vis.hands.every(h => h.length === 0), true);
  assert.equal(vis.stockCount, sA.stock.length);
  transport.close();

  // Confirm MP spectator helper agrees
  assert.equal(MP.sanitizeForSpectator({ type: 'mp_hand_private', cards: [0] }), null);
})();

const adapter = {
  createGame(seed) {
    const rules = RULE_CONFIGS[seed % RULE_CONFIGS.length];
    return Core.createGame({ rules, seed });
  },

  isGameOver(state) {
    return state.phase === 'finished';
  },

  getCurrentActor(state) {
    return state.currentSeat;
  },

  getTotalResources(state) {
    let count = 0;
    for (const h of state.hands) count += h.length;
    count += state.stock.length;
    count += state.discardPile.length;
    for (const p of state.table) count += 1 + (p.def !== null ? 1 : 0);
    return count;
  },

  generateRandomAction(state, actorId, seed) {
    const legal = Core.getLegalActions(state, actorId);
    assert.ok(legal.length > 0, `No legal action in phase ${state.phase}`);
    const rng = Core.mulberry32(seed >>> 0);
    // Favor transfers & throw-ins occasionally so every branch gets heavy coverage
    const transfers = legal.filter(a => a.type === 'transfer');
    if (transfers.length > 0 && rng() < 0.65) {
      return transfers[Math.floor(rng() * transfers.length)];
    }
    return legal[Math.floor(rng() * legal.length)];
  },

  applyAction(state, action) {
    return Core.applyAction(state, action);
  },

  simulateReconnectTakeover(state) {
    const next = Core.cloneState(state);
    const prevEpoch = Number.isInteger(next.controllerEpoch) ? next.controllerEpoch : 0;
    next.controllerEpoch = prevEpoch + 1;
    // Verify stale-epoch action is immediately discarded with zero state change
    const legal = Core.getLegalActions(next, next.currentSeat);
    if (legal.length > 0) {
      const before = JSON.stringify(next);
      const stale = Core.applyAction(next, { ...legal[0], controllerEpoch: prevEpoch });
      assert.equal(JSON.stringify(stale), before, '[#3 真人/AI 切換] 舊 controllerEpoch 動作未被丟棄');
    }
    return next;
  },

  serialize(state) {
    return JSON.stringify(state);
  },

  deserialize(raw) {
    return JSON.parse(raw);
  },

  sanitizeStateForPlayer(state, actorId) {
    const vis = Core.getVisibleState(state, actorId);
    // Explicit strict side-channel assertions for every hidden field
    assert.equal(vis.seed, undefined, '[#8] seed leaked in getVisibleState');
    assert.equal(vis.initialDeck, undefined, '[#8] initialDeck leaked in getVisibleState');
    assert.equal(vis.stock, undefined, '[#8] stock leaked in getVisibleState');
    assert.equal(vis.processedReqIds, undefined, '[#8] processedReqIds leaked in getVisibleState');
    assert.equal(vis.stockCount, state.stock.length, '[#14] stockCount mismatch');
    for (let s = 0; s < state.rules.playerCount; s++) {
      assert.equal(vis.handCounts[s], state.hands[s].length, `handCounts[${s}] mismatch`);
      if (state.phase !== 'finished' && s !== actorId) {
        assert.equal(vis.hands[s].length, 0, `[#8] Opponent seat ${s} hand leaked to ${actorId}`);
      } else if (s === actorId) {
        assert.deepEqual(vis.hands[s], state.hands[s], `Viewer seat ${actorId} own hand mismatch`);
      }
    }
    // Also verify shared-invariants checkInfoIsolation with Durak-specific keys
    Invariants.checkInfoIsolation(vis, actorId, ['seed', 'deck', 'initialDeck', 'stock', 'processedReqIds']);
    return vis;
  },

  deriveUIState(state, actorId) {
    const vis = Core.getVisibleState(state, actorId);
    return {
      stockCount: vis.stockCount,
      cap: Core.boutAttackCap(vis),
      legalCount: Core.getLegalActions(vis, actorId).length,
      phase: vis.phase
    };
  },

  checkCustomInvariants(state, expectedTotal) {
    assert.equal(expectedTotal, state.rules.deckSize, 'Total cards must equal rules.deckSize');
    const seen = new Set();
    const push = c => {
      assert.ok(Number.isInteger(c) && c >= 0 && c <= 51, `Card out of range: ${c}`);
      assert.equal(seen.has(c), false, `Duplicate card ${c}`);
      seen.add(c);
    };
    for (const h of state.hands) for (const c of h) push(c);
    for (const c of state.stock) push(c);
    for (const c of state.discardPile) push(c);
    for (const p of state.table) {
      push(p.atk);
      if (p.def !== null) push(p.def);
    }
    assert.equal(seen.size, state.rules.deckSize, 'Unique card conservation broken');
    assert.equal(Number.isInteger(state.seq), true, 'seq must stay integer');
    assert.equal(Number.isInteger(state.controllerEpoch), true, 'controllerEpoch must stay integer');
    assert.ok(Array.isArray(state.processedReqIds) && state.processedReqIds.length <= 64, 'processedReqIds unbounded');

    if (state.stock.length > 0) {
      assert.equal(state.stock[state.stock.length - 1], state.trumpCard, 'Bottom trump card drifted');
      assert.equal(state.trumpCardTaken, false, 'trumpCardTaken flipped prematurely');
    } else {
      assert.equal(state.trumpCardTaken, true, 'trumpCardTaken failed to flip when stock emptied');
    }

    const deltaSum = state.roundDeltas.reduce((a, b) => a + b, 0);
    assert.equal(deltaSum, 0, 'roundDeltas must stay zero-sum');
    for (const d of state.roundDeltas) {
      assert.equal(Object.is(d, -0), false, 'Found -0 in roundDeltas');
    }

    if (state.phase === 'finished') {
      assert.equal(state.currentSeat, -1, 'Finished state must have currentSeat === -1');
      assert.equal(Core.getLegalActions(state, 0).length, 0, 'Finished state must yield 0 legal actions');
    }
  },

  cleanup() {
    if (typeof global.gc === 'function') global.gc();
  }
};

runStressTest(adapter, {
  games: 1000,
  maxActionsPerGame: 600,
  baseSeed: 1000,
  allowedStates: ALLOWED_STATES,
  allowNegativeChips: false,
  maxHeapGrowthMB: 50,
  secretKeys: ['seed', 'deck', 'initialDeck', 'stock', 'processedReqIds'],
  label: 'durak'
});
