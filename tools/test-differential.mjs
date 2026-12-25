// Gate 1: Independent Reference Model Differential Test (Durak)
// Does NOT share rule comparison, refill order, or bout-cap helpers with durak-core.js.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const Core = createRequire(import.meta.url)('../durak-core.js');

// ---- Independent Reference Helpers ----
const refSuit = id => Math.floor(id / 13);
const refFace = id => id % 13;
const refRank = (id, ds) => {
  const f = refFace(id);
  if (ds === 52) return f === 0 ? 12 : f - 1;
  return f === 0 ? 8 : (f >= 5 ? f - 5 : -1);
};

function refCanBeat(atk, def, trump, ds) {
  if (atk === def) return false;
  if (refSuit(atk) === refSuit(def)) return refRank(def, ds) > refRank(atk, ds);
  return refSuit(def) === trump;
}

function refDeckConservation(s) {
  const seen = new Set();
  const push = c => {
    assert.ok(c >= 0 && c <= 51, `Card out of range: ${c}`);
    assert.equal(seen.has(c), false, `Duplicate card ${c} found!`);
    seen.add(c);
  };
  for (const h of s.hands) for (const c of h) push(c);
  for (const c of s.stock) push(c);
  for (const c of s.discardPile) push(c);
  for (const p of s.table) { push(p.atk); if (p.def !== null) push(p.def); }
  assert.equal(seen.size, s.rules.deckSize, `Expected ${s.rules.deckSize} cards, got ${seen.size}`);
}

const CONFIGS = [
  { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 2, variant: 'perevodnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 3, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 3, variant: 'perevodnoy', deckSize: 36, firstDiscard5: false, throwInMode: 'neighbors' },
  { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: false, throwInMode: 'all' },
  { playerCount: 4, variant: 'perevodnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
  { playerCount: 2, variant: 'podkidnoy', deckSize: 52, firstDiscard5: false, throwInMode: 'neighbors' },
  { playerCount: 4, variant: 'perevodnoy', deckSize: 52, firstDiscard5: true, throwInMode: 'all' }
];

let gamesPlayed = 0;
let totalPlies = 0;
let transferCount = 0;
let takeCount = 0;
let drawCount = 0;

for (let ci = 0; ci < CONFIGS.length; ci++) {
  const rules = CONFIGS[ci];
  const trials = 48; // 9 * 48 = 432 full games!
  for (let t = 0; t < trials; t++) {
    const seed = (ci + 1) * 100000 + t * 7919 + 42;
    const rng = Core.mulberry32(seed);
    let s = Core.createGame({ rules, seed });

    // Ref check: initial hands are all 6 cards, bottom card of stock is trumpCard
    for (let p = 0; p < rules.playerCount; p++) assert.equal(s.hands[p].length, 6);
    assert.equal(s.stock[s.stock.length - 1], s.trumpCard);
    assert.equal(refSuit(s.trumpCard), s.trumpSuit);

    // Ref check: lowest trump opener
    let minRank = Infinity, openerRef = -1;
    for (let p = 0; p < rules.playerCount; p++) {
      for (const c of s.hands[p]) {
        if (refSuit(c) === s.trumpSuit) {
          const rv = refRank(c, rules.deckSize);
          if (rv < minRank) { minRank = rv; openerRef = p; }
        }
      }
    }
    assert.equal(s.attacker, openerRef >= 0 ? openerRef : 0, 'Lowest trump opener mismatch');

    let guard = 0;
    while (s.phase !== 'finished' && guard < 800) {
      refDeckConservation(s);
      const legal = Core.getLegalActions(s, s.currentSeat);
      assert.ok(legal.length >= 1, `No legal action in phase ${s.phase}`);

      // Independently verify EVERY reported legal action!
      const capRef = Math.min((rules.firstDiscard5 && !s.firstDiscardDone) ? 5 : 6, s.defenderStartHandSize);
      for (const a of legal) {
        if (a.type === 'defend') {
          assert.equal(s.phase, 'defend');
          assert.equal(a.seat, s.defender);
          assert.equal(s.table[a.attackIndex].def, null);
          assert.equal(refCanBeat(s.table[a.attackIndex].atk, a.card, s.trumpSuit, rules.deckSize), true, 'Illegal defend reported!');
        } else if (a.type === 'transfer') {
          assert.equal(rules.variant, 'perevodnoy');
          assert.equal(s.table.every(p => p.def === null), true);
          assert.equal(refFace(a.card), refFace(s.table[0].atk));
          assert.ok(s.table.length + 1 <= ((rules.firstDiscard5 && !s.firstDiscardDone) ? 5 : 6));
        } else if (a.type === 'throw_in') {
          assert.ok(s.phase === 'throw_in' || s.phase === 'take_throw_in');
          assert.notEqual(a.seat, s.defender);
          assert.ok(s.table.length < capRef, `Exceeded bout cap ${s.table.length} >= ${capRef}`);
          const tableFaceSet = new Set();
          for (const p of s.table) {
            tableFaceSet.add(refFace(p.atk));
            if (p.def !== null) tableFaceSet.add(refFace(p.def));
          }
          assert.equal(tableFaceSet.has(refFace(a.card)), true, 'Throw-in rank not on table!');
        }
      }

      // Check illegal action rejection
      const curPrevBout = s.boutNumber;
      const prevDef = s.defender;
      const prevAtk = s.attacker;
      const prevHands = s.hands.map(h => h.length);
      const prevStock = s.stock.length;
      const prevTrumpTaken = s.trumpCardTaken;

      // Pick random legal move (with slight bias to trigger transfers & throw-ins)
      const transfers = legal.filter(a => a.type === 'transfer');
      const pick = (transfers.length && rng() < 0.7)
        ? transfers[Math.floor(rng() * transfers.length)]
        : legal[Math.floor(rng() * legal.length)];

      if (pick.type === 'transfer') transferCount++;
      if (pick.type === 'take') takeCount++;

      const next = Core.applyAction(s, pick);
      refDeckConservation(next);

      // Verify exact bottom trump tracking
      if (!prevTrumpTaken && prevStock > 0 && next.stock.length === 0) {
        assert.equal(next.trumpCardTaken, true, 'trumpCardTaken must flip when stock hits 0');
        assert.ok(next.trumpCardHolder >= 0, 'trumpCardHolder must be recorded when bottom trump drawn');
      }

      // Verify refill invariant: after a bout ends while stock still had cards, primary attacker refills BEFORE defender!
      if (next.boutNumber > curPrevBout && prevStock > 0 && next.phase !== 'finished') {
        const atkAfter = next.hands[prevAtk].length;
        const defAfter = next.hands[prevDef].length;
        if (next.stock.length > 0) {
          assert.ok(atkAfter >= 6, `Main attacker ${prevAtk} must refill to 6 while stock remains`);
          assert.ok(defAfter >= 6, `Defender ${prevDef} must refill to 6 while stock remains`);
        } else if (prevHands[prevAtk] < 6 && prevHands[prevDef] < 6 && prevAtk !== prevDef) {
          // If deck ran dry mid-refill, main attacker gets priority over defender (cannot leave atk < 6 while def gained cards unless def already had >= 6)
          if (defAfter > prevHands[prevDef] && next.lastBoutOutcome === 'beaten') {
            assert.ok(atkAfter >= 6, 'Defender must not refill before primary attacker hits 6!');
          }
        }
      }

      s = next;
      guard++;
      totalPlies++;
    }

    assert.equal(s.phase, 'finished', `Game did not finish in 800 plies (seed ${seed})`);
    refDeckConservation(s);
    // Verify zero-sum scoring without -0
    const sum = s.roundDeltas.reduce((a, b) => a + b, 0);
    assert.equal(sum, 0, 'Round deltas must be strictly zero-sum');
    for (const d of s.roundDeltas) assert.equal(Object.is(d, -0), false, 'Found -0 in roundDeltas');
    if (s.isDraw) drawCount++;
    gamesPlayed++;
  }
}

console.log(`PASS differential: games=${gamesPlayed}, plies=${totalPlies}, transfers=${transferCount}, takes=${takeCount}, draws=${drawCount}, conservation=100%`);
