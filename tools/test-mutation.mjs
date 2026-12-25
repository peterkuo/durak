// Gate 4: Isolated Targeted Mutation Testing (12 P0/P1 Mutants, require 100% KILLED)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const dir = dirname(fileURLToPath(import.meta.url));
const pcSrc = readFileSync(resolve(dir, '../poker-cards.js'), 'utf8');
const coreSrc = readFileSync(resolve(dir, '../durak-core.js'), 'utf8');
const aiSrc = readFileSync(resolve(dir, '../durak-ai.js'), 'utf8');

function loadMutated(mutCore, mutAi) {
  const ctx = { console, Math, Set, Map, Uint8Array, Int8Array, Array, Object, Number, String, JSON, Error, RegExp, Infinity, NaN, isNaN, parseInt, parseFloat, require: undefined, module: undefined };
  ctx.globalThis = ctx;
  runInNewContext(pcSrc, ctx);
  runInNewContext(mutCore ? mutCore(coreSrc) : coreSrc, ctx);
  runInNewContext(mutAi ? mutAi(aiSrc) : aiSrc, ctx);
  return { Core: ctx.DurakCore, AI: ctx.DurakAI };
}

function runSuite({ Core, AI }) {
  // 1. Trump comparison check
  assert.equal(Core.canBeat(Core.parseCard('SK'), Core.parseCard('D6'), 1, 36), true);
  assert.equal(Core.canBeat(Core.parseCard('D7'), Core.parseCard('SA'), 1, 36), false); // non-trump cannot beat trump!
  // 2. Same-suit rank order (Ace > King > 10 > 6)
  assert.equal(Core.canBeat(Core.parseCard('CK'), Core.parseCard('CA'), 3, 36), true);
  assert.equal(Core.canBeat(Core.parseCard('C7'), Core.parseCard('C6'), 3, 36), false);
  // 3. First-Discard-5 cap
  const p9 = Core.buildPuzzleState('p9-first-five-cap');
  assert.equal(Core.boutAttackCap(p9), 5);
  // 4. Bottom trump tracking
  const g0 = Core.createGame({ rules: { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' }, seed: 7 });
  assert.equal(g0.stock[g0.stock.length - 1], g0.trumpCard);
  // 5. Refill order: main attacker first -> defender last when stock tight
  {
    let st = Core.createGame({ rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: false, throwInMode: 'neighbors' }, seed: 22 });
    // Trim stock to 1 card for targeted test
    const topCard = st.stock[0];
    st.discardPile.push(...st.stock.slice(1, st.stock.length - 1));
    st.stock = [topCard];
    st.trumpCard = topCard;
    st.trumpCardTaken = false;
    st.hands[st.attacker] = st.hands[st.attacker].slice(0, 5);
    const atk = st.attacker, def = st.defender;
    const defBeater = st.hands[def].find(c => Core.canBeat(st.hands[atk][0], c, st.trumpSuit, 36));
    if (defBeater) {
      const a0 = st.hands[atk][0];
      st = Core.applyAction(st, { type: 'attack', seat: atk, card: a0 });
      st = Core.applyAction(st, { type: 'defend', seat: def, attackIndex: 0, card: defBeater });
      if (st.phase === 'throw_in') st = Core.applyAction(st, { type: 'pass', seat: st.currentSeat });
      assert.equal(st.hands[atk].includes(topCard), true, 'Main attacker must get last card first!');
    }
  }
  // 6. Transfer rank & variant check
  const p4 = Core.buildPuzzleState('p4-transfer-counter');
  assert.equal(Core.getLegalActions(p4, p4.currentSeat).some(a => a.type === 'transfer'), true);
  // 7. Neighbors throw-in exclusion in 4P
  {
    const st4 = Core.createGame({ rules: { playerCount: 4, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' }, seed: 101 });
    st4.attacker = 0; st4.defender = 1; st4.currentSeat = 0;
    const eligible = Core.getEligibleThrowerSeats(st4);
    assert.equal(eligible.includes(3), false, 'Opposite seat 3 must not throw in under neighbors mode');
    assert.equal(eligible.includes(0), true);
    assert.equal(eligible.includes(2), true);
  }
  // 8. VisibleState zero leakage
  const vis = Core.getVisibleState(g0, g0.currentSeat);
  for (let s = 0; s < 4; s++) {
    if (s !== g0.currentSeat) assert.equal(vis.hands[s].length, 0);
  }
  // 9. AI must NOT feed trump on take (p7)
  const p7 = Core.buildPuzzleState('p7-no-feed-trump');
  const a7 = AI.chooseAction(Core.getVisibleState(p7, 0), 6, { seat: 0, worlds: 24 });
  assert.equal(a7.type, 'throw_in');
  assert.equal(Core.cardCode(a7.card), 'D8');
  // 10. AI known-card squeeze heuristic (p6 at L3 where exact minimax isn't masking heuristic bug!)
  const p6 = Core.buildPuzzleState('p6-known-card-squeeze');
  const a6 = AI.chooseAction(Core.getVisibleState(p6, 0), 3, { seat: 0 });
  assert.equal(Core.cardCode(a6.card), 'HK');
  // 11. Zero-sum no -0
  assert.equal(Object.is(Core.normalizeZero(-0), 0), true);
  // 12. Draw detection when both last players empty hands on final bout
  {
    const sd = Core.buildPuzzleState('p8-endgame-win');
    sd.hands[1] = []; // Attacker already emptied hand attacking with SK!
    const done = Core.applyAction(sd, { type: 'defend', seat: 0, attackIndex: 0, card: Core.parseCard('SA') });
    assert.equal(done.phase, 'finished');
    assert.equal(done.isDraw, true);
    assert.equal(done.durakSeat, -1);
  }
}

// Verify baseline passes 100%
runSuite(loadMutated(null, null));

const MUTANTS = [
  ['M1_wrong_same_suit_beat', s => s.replace('return rankValue(defenseCard, deckSize) > rankValue(attackCard, deckSize);', 'return rankValue(defenseCard, deckSize) < rankValue(attackCard, deckSize);'), null],
  ['M2_non_trump_beats_trump', s => s.replace('return ds === trumpSuit;', 'return true;'), null],
  ['M3_break_first_discard_5', s => s.replace('return (state.rules.firstDiscard5 && !state.firstDiscardDone) ? 5 : 6;', 'return 6;'), null],
  ['M4_wrong_trump_card_pos', s => s.replace('const trumpCard = stock.length > 0 ? stock[stock.length - 1]', 'const trumpCard = stock.length > 0 ? stock[0]'), null],
  ['M5_refill_defender_first', s => s.replace('if (!state.escaped[state.attacker] && state.attacker !== def) order.push(state.attacker);', 'if (!state.escaped[def]) order.push(def);'), null],
  ['M6_break_transfer_variant', s => s.replace("if (state.rules.variant !== 'perevodnoy') return false;", 'return false;'), null],
  ['M7_break_neighbors_filter', s => s.replace("if (state.rules.throwInMode === 'all' || valid.size <= 2) {", 'if (true) {'), null],
  ['M8_leak_opponent_hand', s => s.replace('hands.push(s === viewerSeat ? state.hands[s].slice() : []);', 'hands.push(state.hands[s].slice());'), null],
  ['M9_ai_feed_trump_on_take', null, s => s.replace('return { score: -26 - rv * 1.2, tag: \'bad_feed_trump\' };', 'return { score: 80, tag: \'bad_feed_trump\' };')],
  ['M10_ai_ignore_known_squeeze', null, s => s.replace('if (defKnown.length > 0) {', 'if (false) {')],
  ['M11_allow_neg_zero', s => s.replace('function normalizeZero(n) { return n === 0 ? 0 : n; }', 'function normalizeZero(n) { return n === 0 ? -0 : n; }'), null],
  ['M12_break_draw_detection', s => s.replace('if (remaining.length === 0) {', 'if (false) {'), null]
];

let killed = 0;
for (const [name, mCore, mAi] of MUTANTS) {
  let caught = false;
  try {
    runSuite(loadMutated(mCore, mAi));
  } catch {
    caught = true;
    killed++;
  }
  if (!caught) {
    console.error('SURVIVED MUTANT:', name);
    process.exitCode = 1;
  }
}

assert.equal(killed, MUTANTS.length, `Only killed ${killed}/${MUTANTS.length} mutants!`);
console.log(`PASS mutation: ${killed}/${MUTANTS.length} (100% KILLED)`);
