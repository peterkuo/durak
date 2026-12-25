// Gate 5: Mental Poker 257-bit SRA (deckSize 36 & 52) + Bottom Trump Mode B + Anti-Tamper + Spectator Filtering + P2P Handover
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MP = require('../mental-poker.js');
const P2P = require('../p2p-net.js');

for (const deckSize of [36, 52]) {
  const playerIds = ['p0', 'p1', 'p2', 'p3'];
  const session = MP.runFullProtocol(playerIds, { deckSize, handSize: 6 });

  // Mode A: private 6-card deal per player
  const hands = session.dealHands();
  const seen = new Set();
  for (const pid of playerIds) {
    assert.equal(hands[pid].length, 6, `Each player must get 6 cards (${deckSize})`);
    for (const c of hands[pid]) {
      assert.ok(c >= 0 && c < deckSize);
      assert.equal(seen.has(c), false, 'Duplicate dealt card!');
      seen.add(c);
    }
  }

  // Mode B: flip bottom trump card publicly right after deal
  const bottom = session.flipBottomTrump();
  assert.ok(bottom && bottom.isBottomTrump === true);
  assert.equal(seen.has(bottom.card), false, 'Bottom trump must not collide with dealt hands!');
  assert.equal(bottom.slot, deckSize - 1, 'Bottom trump must be the very last stock slot!');

  // Sequential refill draws: bottom trump MUST be the literal LAST card drawn!
  const expectedStockCount = deckSize - playerIds.length * 6;
  const drawn = [];
  while (true) {
    const d = session.drawNextPrivateCard(playerIds[0]);
    if (!d) break;
    drawn.push(d);
  }
  assert.equal(drawn.length, expectedStockCount, `Stock draw count mismatch for deckSize=${deckSize}`);
  const lastDraw = drawn[drawn.length - 1];
  assert.equal(lastDraw.slot, bottom.slot, 'Bottom trump slot must be drawn last!');
  assert.equal(lastDraw.card, bottom.card, 'Bottom trump card value must match!');
  assert.equal(lastDraw.wasPublicTrump, true);

  for (let i = 0; i < drawn.length - 1; i++) {
    assert.equal(drawn[i].wasPublicTrump, false);
    assert.equal(seen.has(drawn[i].card), false, 'Duplicate stock card!');
    seen.add(drawn[i].card);
  }
  seen.add(bottom.card);
  assert.equal(seen.size, deckSize, `Total conserved SRA cards must equal ${deckSize}`);

  // Single-slot key isolation check: releasing slot 0 key does not leak slot 1 key
  const k0 = MP.releaseSlotKey(session.participants[0], 0);
  const k1 = MP.releaseSlotKey(session.participants[0], 1);
  assert.notEqual(k0.d, k1.d, 'Per-card slot keys must be independent!');

  // Post-round proof verification
  const proof = session.buildProofBundle();
  const res = MP.verifyProofBundle(proof);
  assert.equal(res.ok, true, 'Valid SRA proof rejected: ' + res.errors.join('; '));
  assert.equal(res.deckOrder.length, deckSize);

  // Tamper Test 1: swap two cards in shuffle transcript
  const badShuffle = structuredClone(proof);
  badShuffle.shuffleTranscript[1][0] = badShuffle.shuffleTranscript[1][1];
  assert.equal(MP.verifyProofBundle(badShuffle).ok, false, 'Tampered shuffle must be rejected!');

  // Tamper Test 2: forged key in relock
  const badKey = structuredClone(proof);
  badKey.participants[0].cardKeys[0].d = badKey.participants[0].cardKeys[1].d;
  assert.equal(MP.verifyProofBundle(badKey).ok, false, 'Forged card key must be rejected!');

  // Tamper Test 3: prime mismatch
  const badPrime = structuredClone(proof);
  badPrime.primeHex = '0' + badPrime.primeHex.slice(1);
  assert.equal(MP.verifyProofBundle(badPrime).ok, false, 'Wrong prime must be rejected!');

  // Handover export/import remaining keys when player leaves voluntarily
  const unrevealed = session.plan.publicStock.slice(0, 3);
  const bundle = MP.exportRemainingKeys(session.participants[1], unrevealed);
  assert.equal(Object.keys(bundle.keys).length, unrevealed.length);
  const freshP = MP.createParticipantState('p1-ai', deckSize);
  MP.importSeatKeys(freshP, bundle);
  assert.equal(freshP.cardKeys[unrevealed[0]].d, session.participants[1].cardKeys[unrevealed[0]].d);
}

// Spectator sanitizer never leaks private keys, hands, or handover bundles
assert.equal(MP.sanitizeForSpectator({ type: 'mp_card_key', scope: 'private', d: 'abc' }), null);
assert.equal(MP.sanitizeForSpectator({ type: 'mp_hand_private', cards: [1, 2] }), null);
assert.equal(MP.sanitizeForSpectator({ type: 'mp_key_handover', keys: {} }), null);
assert.ok(MP.sanitizeForSpectator({ type: 'mp_card_key', scope: 'public', d: 'abc' }));
assert.ok(MP.sanitizeForSpectator({ type: 'state_sync', handCounts: [6, 6] }));

// P2P prefix & reconnect window checks
assert.equal(P2P.PEER_PREFIX, 'taione-drk-');
assert.equal(P2P.MAX_SPECTATORS, 8);
assert.ok(P2P.RECONNECT_WINDOW_MS >= 60000 && P2P.RECONNECT_WINDOW_MS <= 120000);
assert.equal(P2P.normalizeRoomCode('ab-12!cd'), 'AB12');

console.log('PASS crypto-p2p: SRA-36/52 ModeA+BottomTrump=OK, last-draw-verified=OK, 3-tampers-rejected=OK, handover=OK, spectator-sanitized=OK, prefix=taione-drk-');
