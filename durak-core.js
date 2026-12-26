/*
 * Durak (Дурак) Core Rules Engine, Fair Visibility Filter, Record Codec & 10 Classic Puzzles.
 * Supports 2-4 players, Podkidnoy (Throw-in) & Perevodnoy (Transfer), 36-card (6-A) & 52-card (2-A),
 * First-Discard-5 cap toggle, and Neighbors-only vs All-seat throw-in toggle.
 * Pure JS, zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = (typeof require === 'function' && typeof module !== 'undefined')
    ? require('./poker-cards.js')
    : root.PokerCards;

  const SUIT_CODES = PC.SUIT_CODES;   // ['C', 'D', 'H', 'S']
  const SUIT_SYMBOLS = PC.SUIT_SYMBOLS;
  const FACE_LABELS = PC.FACE_LABELS; // ['A','2','3','4','5','6','7','8','9','10','J','Q','K']

  const FACES_36 = [5, 6, 7, 8, 9, 10, 11, 12, 0]; // 6,7,8,9,10,J,Q,K,A
  const FACES_52 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0]; // 2..A

  const DEFAULT_RULES = {
    playerCount: 4,
    variant: 'podkidnoy',    // 'podkidnoy' | 'perevodnoy'
    deckSize: 36,            // 36 | 52
    firstDiscard5: true,     // Classic Russian rule: first successful discard capped at 5 attacks
    throwInMode: 'neighbors' // 'neighbors' | 'all'
  };

  function suitOf(id) { return (id / 13) | 0; }
  function faceOf(id) { return id % 13; }
  function makeCard(suit, face) { return suit * 13 + face; }
  function cardCode(id) { return PC.cardCode(id); }
  function cardLabel(id) { return PC.cardLabel(id); }
  function parseCard(str) { return PC.parseCard(str); }

  function normalizeZero(n) { return n === 0 ? 0 : n; }

  function normalizeRules(input) {
    const r = input || {};
    const rawPc = r.playerCount;
    const pc = (rawPc === null || rawPc === '' || typeof rawPc === 'boolean') ? NaN : Number(rawPc);
    const rawDs = r.deckSize;
    const ds = (rawDs === null || rawDs === '' || typeof rawDs === 'boolean') ? NaN : Number(rawDs);
    return {
      playerCount: (Number.isInteger(pc) && pc >= 2 && pc <= 4) ? pc : DEFAULT_RULES.playerCount,
      variant: r.variant === 'perevodnoy' ? 'perevodnoy' : 'podkidnoy',
      deckSize: ds === 52 ? 52 : 36,
      firstDiscard5: r.firstDiscard5 !== undefined ? Boolean(r.firstDiscard5) : DEFAULT_RULES.firstDiscard5,
      throwInMode: r.throwInMode === 'all' ? 'all' : 'neighbors'
    };
  }

  function facesForDeck(deckSize) {
    return deckSize === 52 ? FACES_52 : FACES_36;
  }

  function buildDeckIds(deckSize) {
    const faces = facesForDeck(deckSize);
    const out = [];
    for (let s = 0; s < 4; s++) {
      for (let i = 0; i < faces.length; i++) out.push(makeCard(s, faces[i]));
    }
    return out;
  }

  function rankValue(cardId, deckSize) {
    if (cardId < 0 || cardId > 51) return -1;
    const f = faceOf(cardId);
    if (deckSize === 52) {
      return f === 0 ? 12 : f - 1;
    }
    return f === 0 ? 8 : (f >= 5 ? f - 5 : -1);
  }

  function maxRankForDeck(deckSize) {
    return deckSize === 52 ? 12 : 8;
  }

  function canBeat(attackCard, defenseCard, trumpSuit, deckSize) {
    if (attackCard === defenseCard || attackCard < 0 || defenseCard < 0) return false;
    const as = suitOf(attackCard);
    const ds = suitOf(defenseCard);
    if (ds === as) return rankValue(defenseCard, deckSize) > rankValue(attackCard, deckSize);
    return ds === trumpSuit;
  }

  function mulberry32(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleArray(arr, rng) {
    const copy = arr.slice();
    const r = rng || Math.random;
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function sortHand(hand, trumpSuit, deckSize, mode) {
    const copy = hand.slice();
    if (mode === 'rank') {
      copy.sort((a, b) => {
        const ta = suitOf(a) === trumpSuit ? 1 : 0;
        const tb = suitOf(b) === trumpSuit ? 1 : 0;
        if (ta !== tb) return ta - tb;
        const ra = rankValue(a, deckSize);
        const rb = rankValue(b, deckSize);
        if (ra !== rb) return ra - rb;
        return suitOf(a) - suitOf(b);
      });
    } else {
      // Group by suit, placing trump suit on the right for intuitive access
      copy.sort((a, b) => {
        const sa = suitOf(a);
        const sb = suitOf(b);
        const ta = sa === trumpSuit ? 4 : sa;
        const tb = sb === trumpSuit ? 4 : sb;
        if (ta !== tb) return ta - tb;
        return rankValue(a, deckSize) - rankValue(b, deckSize);
      });
    }
    return copy;
  }

  function cloneState(s) {
    return {
      rules: Object.assign({}, s.rules),
      seed: s.seed,
      initialDeck: s.initialDeck.slice(),
      initialMatchScores: s.initialMatchScores.slice(),
      hands: s.hands.map(h => h.slice()),
      stock: s.stock.slice(),
      discardPile: s.discardPile.slice(),
      table: s.table.map(p => ({ atk: p.atk, def: p.def })),
      trumpCard: s.trumpCard,
      trumpSuit: s.trumpSuit,
      trumpCardTaken: s.trumpCardTaken,
      trumpCardHolder: s.trumpCardHolder,
      phase: s.phase, // 'attack_lead' | 'defend' | 'throw_in' | 'take_throw_in' | 'finished'
      attacker: s.attacker,
      defender: s.defender,
      currentSeat: s.currentSeat,
      defenderStartHandSize: s.defenderStartHandSize,
      firstDiscardDone: s.firstDiscardDone,
      boutNumber: s.boutNumber,
      passedThrowers: s.passedThrowers.slice(),
      boutContributors: s.boutContributors.slice(),
      knownCards: s.knownCards.map(k => k.slice()),
      escaped: s.escaped.slice(),
      escapedOrder: s.escapedOrder.slice(),
      durakSeat: s.durakSeat,
      isDraw: s.isDraw,
      roundDeltas: s.roundDeltas.slice(),
      moveHistory: s.moveHistory.map(m => Object.assign({}, m)),
      lastBoutOutcome: s.lastBoutOutcome, // null | 'beaten' | 'take'
      lastActionSummary: s.lastActionSummary ? Object.assign({}, s.lastActionSummary) : null,
      puzzleId: s.puzzleId || null,
      seq: Number.isInteger(s.seq) ? s.seq : 0,
      controllerEpoch: Number.isInteger(s.controllerEpoch) ? s.controllerEpoch : 0,
      processedReqIds: Array.isArray(s.processedReqIds) ? s.processedReqIds.slice(-64) : []
    };
  }

  function addUnique(arr, card) {
    if (card >= 0 && !arr.includes(card)) arr.push(card);
  }

  function removeOne(arr, card) {
    const idx = arr.indexOf(card);
    if (idx !== -1) arr.splice(idx, 1);
  }

  function handCountOf(state, seat) {
    if (Array.isArray(state.handCounts)) return state.handCounts[seat];
    return state.hands[seat] ? state.hands[seat].length : 0;
  }

  function activeSeatsWithCards(state) {
    const out = [];
    for (let i = 0; i < state.rules.playerCount; i++) {
      if (!state.escaped[i] && handCountOf(state, i) > 0) out.push(i);
    }
    return out;
  }

  function nonEscapedSeats(state) {
    const out = [];
    for (let i = 0; i < state.rules.playerCount; i++) {
      if (!state.escaped[i]) out.push(i);
    }
    return out;
  }

  function nextActiveSeat(state, fromSeat, requireCards) {
    const n = state.rules.playerCount;
    for (let step = 1; step <= n; step++) {
      const s = (fromSeat + step) % n;
      if (state.escaped[s]) continue;
      if (requireCards && handCountOf(state, s) === 0) continue;
      return s;
    }
    return -1;
  }

  function prevActiveSeat(state, fromSeat, requireCards) {
    const n = state.rules.playerCount;
    for (let step = 1; step <= n; step++) {
      const s = (fromSeat - step + n) % n;
      if (state.escaped[s]) continue;
      if (requireCards && handCountOf(state, s) === 0) continue;
      return s;
    }
    return -1;
  }

  function tableRanks(table) {
    const set = new Set();
    for (let i = 0; i < table.length; i++) {
      set.add(faceOf(table[i].atk));
      if (table[i].def !== null) set.add(faceOf(table[i].def));
    }
    return set;
  }

  function maxAttackLimit(state) {
    return (state.rules.firstDiscard5 && !state.firstDiscardDone) ? 5 : 6;
  }

  function boutAttackCap(state) {
    return Math.min(maxAttackLimit(state), state.defenderStartHandSize);
  }

  function hasUnbeaten(table) {
    for (let i = 0; i < table.length; i++) {
      if (table[i].def === null) return true;
    }
    return false;
  }

  function findLowestTrumpOpener(hands, trumpSuit, deckSize) {
    let bestSeat = -1;
    let bestRank = Infinity;
    for (let s = 0; s < hands.length; s++) {
      for (let i = 0; i < hands[s].length; i++) {
        const c = hands[s][i];
        if (suitOf(c) === trumpSuit) {
          const rv = rankValue(c, deckSize);
          if (rv < bestRank) {
            bestRank = rv;
            bestSeat = s;
          }
        }
      }
    }
    return bestSeat >= 0 ? bestSeat : 0;
  }

  function createGame(opts) {
    const o = opts || {};
    const rules = normalizeRules(o.rules);
    const n = rules.playerCount;
    const seed = (o.seed != null ? (o.seed >>> 0) : ((Math.random() * 0xffffffff) >>> 0)) || 1;
    let deck;
    if (Array.isArray(o.deck) && o.deck.length === rules.deckSize) {
      deck = o.deck.slice();
    } else {
      deck = shuffleArray(buildDeckIds(rules.deckSize), mulberry32(seed));
    }

    // Validate exact deck conservation
    const seen = new Set(deck);
    if (deck.length !== rules.deckSize || seen.size !== rules.deckSize) {
      throw new Error('Invalid deck conservation for deckSize ' + rules.deckSize);
    }

    const hands = Array.from({ length: n }, () => []);
    let cursor = 0;
    for (let round = 0; round < 6; round++) {
      for (let s = 0; s < n; s++) {
        hands[s].push(deck[cursor++]);
      }
    }
    const stock = deck.slice(cursor);
    const trumpCard = stock.length > 0 ? stock[stock.length - 1] : (o.trumpCard != null ? o.trumpCard : deck[deck.length - 1]);
    const trumpSuit = o.trumpSuit != null ? o.trumpSuit : suitOf(trumpCard);
    const opener = (Number.isInteger(o.attacker) && o.attacker >= 0 && o.attacker < n)
      ? o.attacker
      : findLowestTrumpOpener(hands, trumpSuit, rules.deckSize);
    const defender = (opener + 1) % n;
    const initScores = Array.isArray(o.initialMatchScores) && o.initialMatchScores.length === n
      ? o.initialMatchScores.map(v => (v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))) ? normalizeZero(Math.trunc(Number(v))) : 0)
      : new Array(n).fill(0);

    return {
      rules,
      seed,
      initialDeck: deck.slice(),
      initialMatchScores: initScores,
      hands,
      stock,
      discardPile: [],
      table: [],
      trumpCard,
      trumpSuit,
      trumpCardTaken: stock.length === 0,
      trumpCardHolder: -1,
      phase: 'attack_lead',
      attacker: opener,
      defender,
      currentSeat: opener,
      defenderStartHandSize: hands[defender].length,
      firstDiscardDone: false,
      boutNumber: 1,
      passedThrowers: [],
      boutContributors: [],
      knownCards: Array.from({ length: n }, () => []),
      escaped: new Array(n).fill(false),
      escapedOrder: [],
      durakSeat: -1,
      isDraw: false,
      roundDeltas: new Array(n).fill(0),
      moveHistory: [],
      lastBoutOutcome: null,
      lastActionSummary: null,
      puzzleId: o.puzzleId || null,
      seq: 0,
      controllerEpoch: 0,
      processedReqIds: []
    };
  }

  function getEligibleThrowerSeats(state) {
    const n = state.rules.playerCount;
    const def = state.defender;
    const valid = new Set();
    for (let s = 0; s < n; s++) {
      if (s !== def && !state.escaped[s] && handCountOf(state, s) > 0) valid.add(s);
    }
    let allowed;
    if (state.rules.throwInMode === 'all' || valid.size <= 2) {
      allowed = valid;
    } else {
      allowed = new Set();
      if (valid.has(state.attacker)) allowed.add(state.attacker);
      const cw = nextActiveSeat(state, def, true);
      const ccw = prevActiveSeat(state, def, true);
      if (cw !== -1 && valid.has(cw)) allowed.add(cw);
      if (ccw !== -1 && valid.has(ccw)) allowed.add(ccw);
      // In 4P neighbors mode, exclude seat directly opposite defender when both neighbors are distinct active seats
      // Note: if attacker was neither cw nor ccw (rare post-transfer), allowed may have 3; keep strictly attacker + cw/ccw nearest to def.
      if (allowed.size > 2) {
        const trimmed = new Set();
        if (cw !== -1 && valid.has(cw)) trimmed.add(cw);
        if (ccw !== -1 && valid.has(ccw)) trimmed.add(ccw);
        if (trimmed.size > 0) allowed = trimmed;
      }
    }
    const order = [];
    if (allowed.has(state.attacker)) order.push(state.attacker);
    for (let step = 1; step < n; step++) {
      const s = (def + step) % n;
      if (s !== state.attacker && allowed.has(s)) order.push(s);
    }
    return order;
  }

  function canSeatThrowInCard(state, seat, card) {
    if (state.phase !== 'throw_in' && state.phase !== 'take_throw_in') return false;
    if (seat === state.defender || state.escaped[seat]) return false;
    if (state.table.length >= boutAttackCap(state)) return false;
    const ranks = tableRanks(state.table);
    return ranks.has(faceOf(card));
  }

  function seatHasThrowInCard(state, seat) {
    if (state.table.length >= boutAttackCap(state)) return false;
    const ranks = tableRanks(state.table);
    const hand = state.hands[seat];
    for (let i = 0; i < hand.length; i++) {
      if (ranks.has(faceOf(hand[i]))) return true;
    }
    return false;
  }

  function findNextActiveThrower(state, startAfterSeat, includeStart) {
    const eligible = getEligibleThrowerSeats(state);
    if (eligible.length === 0 || state.table.length >= boutAttackCap(state)) return -1;
    // Order eligible starting at startAfterSeat
    const idx = eligible.indexOf(startAfterSeat);
    const ordered = idx === -1
      ? eligible
      : (includeStart
        ? eligible.slice(idx).concat(eligible.slice(0, idx))
        : eligible.slice(idx + 1).concat(eligible.slice(0, idx + 1)));
    for (let i = 0; i < ordered.length; i++) {
      const s = ordered[i];
      if (state.passedThrowers.includes(s)) continue;
      if (seatHasThrowInCard(state, s)) return s;
    }
    return -1;
  }

  function canTransferWithCard(state, card) {
    if (state.phase !== 'defend') return false;
    if (state.rules.variant !== 'perevodnoy') return false;
    if (state.table.length === 0) return false;
    if (state.table.some(p => p.def !== null)) return false;
    const targetFace = faceOf(state.table[0].atk);
    if (faceOf(card) !== targetFace) return false;
    if (!state.table.every(p => faceOf(p.atk) === targetFace)) return false;
    if (state.table.length + 1 > maxAttackLimit(state)) return false;
    const nextDef = nextActiveSeat(state, state.defender, true);
    if (nextDef === -1 || nextDef === state.defender) return false;
    if (handCountOf(state, nextDef) < state.table.length + 1) return false;
    return true;
  }

  function getLegalActions(state, seatOpt) {
    if (state.phase === 'finished') return [];
    const seat = seatOpt !== undefined ? seatOpt : state.currentSeat;
    if (seat !== state.currentSeat) return [];
    const hand = state.hands[seat] || [];
    const actions = [];

    if (state.phase === 'attack_lead') {
      for (let i = 0; i < hand.length; i++) {
        actions.push({ type: 'attack', seat, card: hand[i] });
      }
      return actions;
    }

    if (state.phase === 'defend') {
      // Legal defenses for each unbeaten attack slot
      for (let ai = 0; ai < state.table.length; ai++) {
        if (state.table[ai].def !== null) continue;
        const atk = state.table[ai].atk;
        for (let i = 0; i < hand.length; i++) {
          if (canBeat(atk, hand[i], state.trumpSuit, state.rules.deckSize)) {
            actions.push({ type: 'defend', seat, attackIndex: ai, card: hand[i] });
          }
        }
      }
      // Legal transfers in Perevodnoy
      if (state.rules.variant === 'perevodnoy') {
        for (let i = 0; i < hand.length; i++) {
          if (canTransferWithCard(state, hand[i])) {
            actions.push({ type: 'transfer', seat, card: hand[i] });
          }
        }
      }
      actions.push({ type: 'take', seat });
      return actions;
    }

    if (state.phase === 'throw_in' || state.phase === 'take_throw_in') {
      if (state.table.length < boutAttackCap(state) && getEligibleThrowerSeats(state).includes(seat)) {
        const ranks = tableRanks(state.table);
        for (let i = 0; i < hand.length; i++) {
          if (ranks.has(faceOf(hand[i]))) {
            actions.push({ type: 'throw_in', seat, card: hand[i] });
          }
        }
      }
      actions.push({ type: 'pass', seat });
      return actions;
    }

    return actions;
  }

  function isActionLegal(state, action) {
    if (!action || typeof action !== 'object') return false;
    const legal = getLegalActions(state, action.seat);
    return legal.some(a =>
      a.type === action.type &&
      a.seat === action.seat &&
      (a.card === undefined || a.card === action.card) &&
      (a.attackIndex === undefined || a.attackIndex === action.attackIndex)
    );
  }

  function refillHands(state) {
    const n = state.rules.playerCount;
    const def = state.defender;
    const order = [];
    if (!state.escaped[state.attacker] && state.attacker !== def) order.push(state.attacker);
    for (let i = 0; i < state.boutContributors.length; i++) {
      const s = state.boutContributors[i];
      if (s !== def && !state.escaped[s] && !order.includes(s)) order.push(s);
    }
    for (let step = 1; step < n; step++) {
      const s = (state.attacker + step) % n;
      if (s !== def && !state.escaped[s] && !order.includes(s)) order.push(s);
    }
    if (!state.escaped[def]) order.push(def);

    for (let i = 0; i < order.length; i++) {
      const s = order[i];
      while (state.hands[s].length < 6 && state.stock.length > 0) {
        const drawn = state.stock.shift();
        state.hands[s].push(drawn);
        if (state.stock.length === 0 && !state.trumpCardTaken && drawn === state.trumpCard) {
          state.trumpCardTaken = true;
          state.trumpCardHolder = s;
          // Public memory: everyone sees who drew the face-up bottom trump card!
          addUnique(state.knownCards[s], drawn);
        }
      }
    }
  }

  function finalizeGameIfOver(state) {
    const n = state.rules.playerCount;
    if (state.stock.length === 0) {
      for (let s = 0; s < n; s++) {
        if (!state.escaped[s] && state.hands[s].length === 0) {
          state.escaped[s] = true;
          state.escapedOrder.push(s);
        }
      }
    }
    const remaining = [];
    for (let s = 0; s < n; s++) {
      if (!state.escaped[s]) remaining.push(s);
    }
    if (remaining.length <= 1) {
      state.phase = 'finished';
      state.currentSeat = -1;
      if (remaining.length === 0) {
        state.isDraw = true;
        state.durakSeat = -1;
        state.roundDeltas = new Array(n).fill(0);
      } else {
        const d = remaining[0];
        state.isDraw = false;
        state.durakSeat = d;
        const deltas = new Array(n).fill(0);
        for (let s = 0; s < n; s++) {
          deltas[s] = s === d ? normalizeZero(-(n - 1)) : 1;
        }
        state.roundDeltas = deltas;
      }
      return true;
    }
    return false;
  }

  function resolveBout(state, outcome) {
    const oldDef = state.defender;
    const cardsOnTable = [];
    for (let i = 0; i < state.table.length; i++) {
      cardsOnTable.push(state.table[i].atk);
      if (state.table[i].def !== null) cardsOnTable.push(state.table[i].def);
    }
    state.table = [];

    if (outcome === 'beaten') {
      for (let i = 0; i < cardsOnTable.length; i++) state.discardPile.push(cardsOnTable[i]);
      state.firstDiscardDone = true;
      state.lastBoutOutcome = 'beaten';
    } else {
      for (let i = 0; i < cardsOnTable.length; i++) {
        state.hands[oldDef].push(cardsOnTable[i]);
        addUnique(state.knownCards[oldDef], cardsOnTable[i]);
      }
      state.lastBoutOutcome = 'take';
    }

    // Refill strictly: primary attacker -> other attackers clockwise -> defender last
    refillHands(state);

    if (finalizeGameIfOver(state)) return;

    // Determine next bout roles
    let nextAtk;
    if (outcome === 'beaten') {
      nextAtk = (!state.escaped[oldDef] && state.hands[oldDef].length > 0)
        ? oldDef
        : nextActiveSeat(state, oldDef, true);
    } else {
      nextAtk = nextActiveSeat(state, oldDef, true);
    }
    const nextDef = nextActiveSeat(state, nextAtk, true);

    state.attacker = nextAtk;
    state.defender = nextDef;
    state.currentSeat = nextAtk;
    state.defenderStartHandSize = state.hands[nextDef].length;
    state.phase = 'attack_lead';
    state.passedThrowers = [];
    state.boutContributors = [];
    state.boutNumber++;
  }

  function applyAction(state, action, opts) {
    // Idempotency, ordering & epoch checks MUST precede terminal/legality checks (KNOWN_BUGS #2, #3, #9, #15)
    if (action && typeof action === 'object') {
      if (typeof action.reqId === 'string' && action.reqId.length > 0 &&
          Array.isArray(state.processedReqIds) && state.processedReqIds.includes(action.reqId)) {
        return state;
      }
      if (action.seq !== undefined && (!Number.isInteger(action.seq) || action.seq < (state.seq || 0))) {
        return state;
      }
      if (action.controllerEpoch !== undefined && (!Number.isInteger(action.controllerEpoch) || action.controllerEpoch < (state.controllerEpoch || 0))) {
        return state;
      }
    }
    if (!isActionLegal(state, action)) {
      throw new Error('Illegal Durak action: ' + JSON.stringify(action) + ' in phase ' + state.phase);
    }
    const next = (opts && opts.mutate) ? state : cloneState(state);
    next.seq = (Number.isInteger(next.seq) ? next.seq : 0) + 1;
    if (typeof action.reqId === 'string' && action.reqId.length > 0) {
      if (!Array.isArray(next.processedReqIds)) next.processedReqIds = [];
      next.processedReqIds.push(action.reqId);
      if (next.processedReqIds.length > 64) next.processedReqIds.splice(0, next.processedReqIds.length - 64);
    }
    const seat = action.seat;
    const rec = Object.assign({ bout: next.boutNumber }, action);

    if (action.type === 'attack') {
      removeOne(next.hands[seat], action.card);
      removeOne(next.knownCards[seat], action.card);
      next.table.push({ atk: action.card, def: null });
      next.boutContributors = [seat];
      next.passedThrowers = [];
      next.phase = 'defend';
      next.currentSeat = next.defender;
      next.lastActionSummary = { type: 'attack', seat, card: action.card };
      next.moveHistory.push(rec);
      return next;
    }

    if (action.type === 'defend') {
      removeOne(next.hands[seat], action.card);
      removeOne(next.knownCards[seat], action.card);
      next.table[action.attackIndex].def = action.card;
      next.lastActionSummary = { type: 'defend', seat, card: action.card, attackCard: next.table[action.attackIndex].atk };
      next.moveHistory.push(rec);

      if (!hasUnbeaten(next.table)) {
        // Defender covered everything! Check if defender ran out or cap hit or nobody can throw in.
        if (next.hands[next.defender].length === 0 || next.table.length >= boutAttackCap(next)) {
          resolveBout(next, 'beaten');
        } else {
          next.phase = 'throw_in';
          next.passedThrowers = [];
          const nextT = findNextActiveThrower(next, next.attacker, true);
          if (nextT === -1) resolveBout(next, 'beaten');
          else next.currentSeat = nextT;
        }
      }
      return next;
    }

    if (action.type === 'transfer') {
      removeOne(next.hands[seat], action.card);
      removeOne(next.knownCards[seat], action.card);
      next.table.push({ atk: action.card, def: null });
      if (!next.boutContributors.includes(seat)) next.boutContributors.push(seat);
      const nextDef = nextActiveSeat(next, seat, true);
      next.attacker = seat;
      next.defender = nextDef;
      next.defenderStartHandSize = next.hands[nextDef].length;
      next.currentSeat = nextDef;
      next.passedThrowers = [];
      next.phase = 'defend';
      next.lastActionSummary = { type: 'transfer', seat, card: action.card, toSeat: nextDef };
      next.moveHistory.push(rec);
      return next;
    }

    if (action.type === 'take') {
      next.phase = 'take_throw_in';
      next.passedThrowers = [];
      next.lastActionSummary = { type: 'take', seat };
      next.moveHistory.push(rec);
      const nextT = findNextActiveThrower(next, next.attacker, true);
      if (nextT === -1) resolveBout(next, 'take');
      else next.currentSeat = nextT;
      return next;
    }

    if (action.type === 'throw_in') {
      removeOne(next.hands[seat], action.card);
      removeOne(next.knownCards[seat], action.card);
      next.table.push({ atk: action.card, def: null });
      if (!next.boutContributors.includes(seat)) next.boutContributors.push(seat);
      next.passedThrowers = [];
      next.lastActionSummary = { type: 'throw_in', seat, card: action.card };
      next.moveHistory.push(rec);

      if (next.phase === 'throw_in') {
        next.phase = 'defend';
        next.currentSeat = next.defender;
      } else {
        // take_throw_in: keep asking starting with same seat if cap not reached
        const nextT = findNextActiveThrower(next, seat, true);
        if (nextT === -1) resolveBout(next, 'take');
        else next.currentSeat = nextT;
      }
      return next;
    }

    if (action.type === 'pass') {
      addUnique(next.passedThrowers, seat);
      next.lastActionSummary = { type: 'pass', seat };
      next.moveHistory.push(rec);
      const nextT = findNextActiveThrower(next, seat, false);
      if (nextT === -1) {
        resolveBout(next, next.phase === 'throw_in' ? 'beaten' : 'take');
      } else {
        next.currentSeat = nextT;
      }
      return next;
    }

    return next;
  }

  // Strictly filtered visible state: ZERO opponent hidden cards and ZERO stock order!
  function getVisibleState(state, viewerSeat) {
    const n = state.rules.playerCount;
    const hands = [];
    for (let s = 0; s < n; s++) {
      hands.push(s === viewerSeat ? state.hands[s].slice() : []);
    }
    const isFinished = state.phase === 'finished';
    return {
      rules: Object.assign({}, state.rules),
      viewerSeat,
      hands: isFinished ? state.hands.map(h => h.slice()) : hands,
      handCounts: state.hands.map(h => h.length),
      stockCount: state.stock.length,
      discardPile: state.discardPile.slice(),
      table: state.table.map(p => ({ atk: p.atk, def: p.def })),
      trumpCard: state.trumpCard,
      trumpSuit: state.trumpSuit,
      trumpCardTaken: state.trumpCardTaken,
      trumpCardHolder: state.trumpCardHolder,
      phase: state.phase,
      attacker: state.attacker,
      defender: state.defender,
      currentSeat: state.currentSeat,
      defenderStartHandSize: state.defenderStartHandSize,
      boutCap: boutAttackCap(state),
      maxAttackLimit: maxAttackLimit(state),
      firstDiscardDone: state.firstDiscardDone,
      boutNumber: state.boutNumber,
      passedThrowers: state.passedThrowers.slice(),
      knownCards: state.knownCards.map(k => k.slice()),
      escaped: state.escaped.slice(),
      escapedOrder: state.escapedOrder.slice(),
      durakSeat: state.durakSeat,
      isDraw: state.isDraw,
      roundDeltas: state.roundDeltas.slice(),
      lastBoutOutcome: state.lastBoutOutcome,
      lastActionSummary: state.lastActionSummary ? Object.assign({}, state.lastActionSummary) : null,
      moveHistory: state.moveHistory.map(m => Object.assign({}, m)),
      puzzleId: state.puzzleId || null,
      seq: Number.isInteger(state.seq) ? state.seq : 0,
      controllerEpoch: Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0
    };
  }

  // ---- DURAK-RECORD v1 Codec ----
  function encodeRecord(state) {
    const r = state.rules;
    const lines = [
      'DURAK-RECORD v1',
      'RULES ' + JSON.stringify(r),
      'TRUMP ' + cardCode(state.trumpCard),
      'DECK ' + state.initialDeck.map(cardCode).join(','),
      'SCORES ' + state.initialMatchScores.join(',')
    ];
    if (state.puzzleId) lines.push('PUZZLE ' + state.puzzleId);
    for (let i = 0; i < state.moveHistory.length; i++) {
      const m = state.moveHistory[i];
      if (m.type === 'attack') lines.push('A ' + m.seat + ' ' + cardCode(m.card));
      else if (m.type === 'throw_in') lines.push('T ' + m.seat + ' ' + cardCode(m.card));
      else if (m.type === 'defend') lines.push('D ' + m.seat + ' ' + m.attackIndex + ' ' + cardCode(m.card));
      else if (m.type === 'transfer') lines.push('X ' + m.seat + ' ' + cardCode(m.card));
      else if (m.type === 'take') lines.push('K ' + m.seat);
      else if (m.type === 'pass') lines.push('P ' + m.seat);
    }
    return lines.join('\n');
  }

  function decodeRecord(text) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length || lines[0] !== 'DURAK-RECORD v1') {
      throw new Error('Missing DURAK-RECORD v1 header');
    }
    let rules = null, deck = null, scores = null, trumpCard = null, puzzleId = null;
    const actions = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('RULES ')) {
        let parsedRules;
        try {
          parsedRules = JSON.parse(line.slice(6));
        } catch {
          throw new Error('Malformed RULES JSON in record');
        }
        rules = normalizeRules(parsedRules);
      } else if (line.startsWith('DECK ')) {
        deck = line.slice(5).split(',').map(c => parseCard(c));
        if (deck.some(c => c < 0)) throw new Error('Invalid card in DECK');
      } else if (line.startsWith('SCORES ')) {
        scores = line.slice(7).split(',').map(v => (v !== '' && Number.isFinite(Number(v))) ? normalizeZero(Math.trunc(Number(v))) : 0);
      } else if (line.startsWith('TRUMP ')) {
        trumpCard = parseCard(line.slice(6));
      } else if (line.startsWith('PUZZLE ')) {
        puzzleId = line.slice(7).trim();
      } else {
        const parts = line.split(/\s+/);
        const op = parts[0];
        const seat = Number(parts[1]);
        if (op === 'A') actions.push({ type: 'attack', seat, card: parseCard(parts[2]) });
        else if (op === 'T') actions.push({ type: 'throw_in', seat, card: parseCard(parts[2]) });
        else if (op === 'D') actions.push({ type: 'defend', seat, attackIndex: Number(parts[2]), card: parseCard(parts[3]) });
        else if (op === 'X') actions.push({ type: 'transfer', seat, card: parseCard(parts[2]) });
        else if (op === 'K') actions.push({ type: 'take', seat });
        else if (op === 'P') actions.push({ type: 'pass', seat });
        else throw new Error('Unknown record op: ' + line);
      }
    }
    if (!rules || !deck) throw new Error('Incomplete record metadata');

    let state;
    if (puzzleId && PUZZLE_MAP.has(puzzleId)) {
      state = buildPuzzleState(puzzleId);
    } else {
      state = createGame({ rules, deck, trumpCard, initialMatchScores: scores });
    }
    for (let i = 0; i < actions.length; i++) {
      state = applyAction(state, actions[i]);
    }
    return state;
  }

  // ---- Puzzle Helper: guarantees ZERO duplicate cards and exact deck conservation ----
  function buildPuzzleDeck(deckSize, usedCards) {
    const full = buildDeckIds(deckSize);
    const usedSet = new Set();
    for (let i = 0; i < usedCards.length; i++) {
      const c = usedCards[i];
      if (c < 0 || usedSet.has(c) || !full.includes(c)) {
        throw new Error('Duplicate or invalid puzzle card: ' + cardCode(c) + ' (' + c + ')');
      }
      usedSet.add(c);
    }
    const rest = full.filter(c => !usedSet.has(c));
    return { usedSet, rest };
  }

  const c = str => parseCard(str);

  // 10 Curated Classic Durak Puzzles covering Defense, Strategic Take, Pair Throw-in,
  // Transfer / Perevodnoy Chains, Known-Card Endgame Squeeze, No-Feed-Trump, First-5 & 52-card!
  const PUZZLES = [
    {
      id: 'p1-first-defense',
      title: { en: 'Minimal Defense', 'zh-TW': '最小合法防守', ru: 'Минимальная защита' },
      desc: { en: 'Beat ♠8 cheaply without wasting your ♦ trump.', 'zh-TW': '別急著交 ♦ 王牌，用同花色最小牌擋住 ♠8。', ru: 'Побейте ♠8 без траты козыря ♦.' },
      hint: { en: 'Play ♠9 instead of ♦6.', 'zh-TW': '出 ♠9 而不是 ♦6。', ru: 'Сыграйте ♠9 вместо ♦6.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'D10',
      hands: [['S9', 'SQ', 'D6', 'C7', 'H8', 'CA'], ['S10', 'HJ', 'CQ', 'HK', 'C9', 'DA']],
      discard: [],
      table: [{ atk: 'S8', def: null }],
      phase: 'defend',
      attacker: 1,
      defender: 0,
      knownCards: [[], []],
      expectedTypes: ['defend'],
      recommendedCards: ['S9']
    },
    {
      id: 'p2-strategic-take',
      title: { en: 'Strategic Take', 'zh-TW': '策略性全收', ru: 'Стратегический приём' },
      desc: { en: 'The deck is still rich. Saving your ♥A trump beats defending ♣K.', 'zh-TW': '牌庫還很厚，保留 ♥A 王牌而選擇全收更划算。', ru: 'В колоде ещё много карт — лучше взять, сохранив козырного ♥A.' },
      hint: { en: 'Take ♣K to keep ♥A for endgame control.', 'zh-TW': '宣告全收，留下 ♥A 主宰殘局。', ru: 'Возьмите карту, чтобы сохранить ♥A.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'H7',
      hands: [['HA', 'C6', 'D7', 'S8', 'S9', 'D8'], ['CQ', 'CJ', 'S10', 'D9', 'DQ', 'DK']],
      discard: ['C8', 'C9', 'C10', 'C7'],
      table: [{ atk: 'CK', def: null }],
      phase: 'defend',
      attacker: 1,
      defender: 0,
      knownCards: [[], []],
      expectedTypes: ['take'],
      recommendedCards: []
    },
    {
      id: 'p3-pair-throwin',
      title: { en: 'Pair Lead Trap', 'zh-TW': '成對點數壓制', ru: 'Атака с пары' },
      desc: { en: 'Lead from your pair of 7s to follow up with a throw-in.', 'zh-TW': '從對子 7 起攻，逼守方連扛兩張或吞牌。', ru: 'Начните с пары семёрок для подкидывания.' },
      hint: { en: 'Lead ♣7 or ♠7 (keep ♥ trump).', 'zh-TW': '先攻 ♣7 或 ♠7，保留紅心王牌。', ru: 'Зайдите с ♣7 или ♠7.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'H6',
      hands: [['C7', 'S7', 'HK', 'D9', 'CQ', 'SA'], ['C8', 'D8', 'S9', 'S10', 'DJ', 'HA']],
      discard: [],
      table: [],
      phase: 'attack_lead',
      attacker: 0,
      defender: 1,
      knownCards: [[], []],
      expectedTypes: ['attack'],
      recommendedCards: ['C7', 'S7']
    },
    {
      id: 'p4-transfer-counter',
      title: { en: 'Perevodnoy Transfer', 'zh-TW': '轉嫁杜拉克反殺', ru: 'Переводной дурак' },
      desc: { en: 'Transfer the 7♣ attack directly to the next seat with 7♦!', 'zh-TW': '趁還沒蓋牌，用 7♦ 把攻擊整包轉嫁給下一家！', ru: 'Переведите 7♣ на следующего игрока с помощью 7♦!' },
      hint: { en: 'Use 7♦ as a Transfer instead of defending.', 'zh-TW': '點選 7♦ 並執行「轉嫁」。', ru: 'Сыграйте 7♦ как перевод.' },
      rules: { playerCount: 3, variant: 'perevodnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'S10',
      hands: [['D7', 'H9', 'CJ', 'S6', 'HQ', 'DA'], ['C8', 'C9', 'D8', 'D9', 'H8', 'S7'], ['H6', 'D6', 'C10', 'S8', 'HJ', 'CK']],
      discard: [],
      table: [{ atk: 'C7', def: null }],
      phase: 'defend',
      attacker: 2,
      defender: 0,
      knownCards: [[], [], []],
      expectedTypes: ['transfer'],
      recommendedCards: ['D7']
    },
    {
      id: 'p5-triple-transfer',
      title: { en: 'Double-Attack Transfer', 'zh-TW': '連環轉嫁', ru: 'Двойной перевод' },
      desc: { en: 'Two 9s face you. Transfer both + your 9♠ to seat 2!', 'zh-TW': '場上有兩張 9，打出 9♠ 將三張攻牌一起甩鍋！', ru: 'На столе две девятки — переведите все три на соседа!' },
      hint: { en: 'Transfer with ♠9 (next seat has enough cards).', 'zh-TW': '用 ♠9 轉嫁給下一家承受 3 張攻擊。', ru: 'Переведите с помощью ♠9.' },
      rules: { playerCount: 3, variant: 'perevodnoy', deckSize: 36, firstDiscard5: false, throwInMode: 'neighbors' },
      trumpCard: 'C6',
      hands: [['S9', 'HA', 'DA', 'SQ', 'H10', 'DK'], ['C10', 'D10', 'S10', 'HQ', 'DQ', 'HK'], ['C7', 'D7', 'S7', 'H7', 'S8', 'H8']],
      discard: [],
      table: [{ atk: 'H9', def: null }, { atk: 'D9', def: null }],
      phase: 'defend',
      attacker: 2,
      defender: 0,
      knownCards: [[], [], []],
      expectedTypes: ['transfer'],
      recommendedCards: ['S9']
    },
    {
      id: 'p6-known-card-squeeze',
      title: { en: 'Known-Card Squeeze', 'zh-TW': '殘局記牌壓制', ru: 'Дожим по запомненным картам' },
      desc: { en: 'Stock empty! Opponent swallowed ♣9 and ♦10. Lead the card they cannot beat.', 'zh-TW': '牌庫已空！對手先前吞下 ♣9、♦10，打出她無解的牌強制收牌脫身。', ru: 'Колода пуста! Соперник брал ♣9 и ♦10 — атакуйте безнадёжной картой.' },
      hint: { en: 'Lead ♥K or ♠K — beats ♣9 and ♦10 with no trump left!', 'zh-TW': '攻 ♥K 或 ♠K，對手手上全無同花大牌與王牌！', ru: 'Атакуйте ♥K или ♠K.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'SA',
      trumpTaken: true,
      hands: [['HK', 'C6'], ['C9', 'D10']],
      discard: [], // Auto-fill rest as discarded to guarantee empty stock
      emptyStock: true,
      table: [],
      phase: 'attack_lead',
      attacker: 0,
      defender: 1,
      knownCards: [[], ['C9', 'D10']],
      expectedTypes: ['attack'],
      recommendedCards: ['HK']
    },
    {
      id: 'p7-no-feed-trump',
      title: { en: 'Never Feed a Trump', 'zh-TW': '禁送王牌補刀', ru: 'Не отдавай козырь' },
      desc: { en: 'Defender is taking! Pile on the non-trump 8, NOT your trump 8.', 'zh-TW': '守方已喊全收！丟非王牌 8 塞手牌，千萬別送王牌 8。', ru: 'Защитник берёт — подкиньте некозырную 8, а не козырь!' },
      hint: { en: 'Throw in ♦8, never ♠8 (trump).', 'zh-TW': '加攻 ♦8，絕對別丟王牌 ♠8。', ru: 'Подкиньте ♦8.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'S6',
      hands: [['D8', 'S8', 'CQ', 'HK', 'D10', 'C9'], ['C7', 'H7', 'H9', 'DA', 'CA', 'HQ']],
      discard: [],
      table: [{ atk: 'C8', def: null }],
      phase: 'take_throw_in',
      attacker: 0,
      defender: 1,
      knownCards: [[], []],
      expectedTypes: ['throw_in'],
      recommendedCards: ['D8']
    },
    {
      id: 'p8-endgame-win',
      title: { en: 'Exact Escape', 'zh-TW': '精確脫身', ru: 'Точный выход' },
      desc: { en: 'Empty stock, 1 card each on table. Win cleanly by covering with ♠A.', 'zh-TW': '最後殘局，用 ♠A 蓋下並清空手牌直接脫身！', ru: 'Побейте ♠K тузом ♠A и выйдите из игры.' },
      hint: { en: 'Defend with ♠A to escape immediately.', 'zh-TW': '出 ♠A 擋下直接獲勝。', ru: 'Покройте ♠A.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'D6',
      trumpTaken: true,
      hands: [['SA'], ['C7', 'H7']],
      emptyStock: true,
      table: [{ atk: 'SK', def: null }],
      phase: 'defend',
      attacker: 1,
      defender: 0,
      knownCards: [[], ['C7', 'H7']],
      expectedTypes: ['defend'],
      recommendedCards: ['SA']
    },
    {
      id: 'p9-first-five-cap',
      title: { en: 'First-Discard-5 Cap', 'zh-TW': '首輪限五節奏', ru: 'Правило пяти карт' },
      desc: { en: 'First bout before any discard: throw in your cheap 9 so the bout hits the 5-card limit.', 'zh-TW': '首輪尚無棄牌上限 5 張；補丟非王牌 9 直接逼到首輪上限。', ru: 'Первый отбой ограничен 5 картами — подкиньте 9.' },
      hint: { en: 'Throw in ♣9 (keep ♥A trump).', 'zh-TW': '加攻 ♣9 壓迫守方，保留 ♥A。', ru: 'Подкиньте ♣9.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 36, firstDiscard5: true, throwInMode: 'neighbors' },
      trumpCard: 'H6',
      hands: [['C9', 'HA', 'SK', 'DA', 'SQ', 'CQ'], ['S10', 'HJ', 'H10', 'D8', 'S7', 'D6']],
      discard: [],
      table: [
        { atk: 'D9', def: 'D10' },
        { atk: 'S9', def: 'SJ' },
        { atk: 'C10', def: 'CA' },
        { atk: 'DJ', def: 'DQ' }
      ],
      phase: 'throw_in',
      attacker: 0,
      defender: 1,
      firstDiscardDone: false,
      knownCards: [[], []],
      expectedTypes: ['throw_in'],
      recommendedCards: ['C9']
    },
    {
      id: 'p10-52-card-duel',
      title: { en: '52-Card Low Lead', 'zh-TW': '52 張大局小牌起攻', ru: 'Колода 52 карты' },
      desc: { en: 'Full 52-card deck: shed your tiny 2s from a pair while holding high trumps.', 'zh-TW': '52 張變體中，從對子 2 起攻保留大牌與王牌。', ru: 'В колоде 52 карты заходите с пары двоек.' },
      hint: { en: 'Lead ♣2 or ♦2.', 'zh-TW': '先攻 ♣2 或 ♦2。', ru: 'Зайдите с ♣2 или ♦2.' },
      rules: { playerCount: 2, variant: 'podkidnoy', deckSize: 52, firstDiscard5: false, throwInMode: 'neighbors' },
      trumpCard: 'H4',
      hands: [['C2', 'D2', 'S5', 'HK', 'HA', 'CQ'], ['C7', 'D8', 'S9', 'H6', 'HJ', 'DK']],
      discard: [],
      table: [],
      phase: 'attack_lead',
      attacker: 0,
      defender: 1,
      knownCards: [[], []],
      expectedTypes: ['attack'],
      recommendedCards: ['C2', 'D2']
    }
  ];

  const PUZZLE_MAP = new Map(PUZZLES.map(p => [p.id, p]));

  function buildPuzzleState(puzzleId) {
    const p = PUZZLE_MAP.get(puzzleId);
    if (!p) throw new Error('Unknown puzzle: ' + puzzleId);
    const rules = normalizeRules(p.rules);
    const used = [];
    const hands = p.hands.map(arr => arr.map(s => { const id = c(s); used.push(id); return id; }));
    const table = p.table.map(pair => {
      const a = c(pair.atk);
      used.push(a);
      const d = pair.def ? c(pair.def) : null;
      if (d !== null) used.push(d);
      return { atk: a, def: d };
    });
    const discard = (p.discard || []).map(s => { const id = c(s); used.push(id); return id; });
    const trumpCard = c(p.trumpCard);
    if (!p.trumpTaken) used.push(trumpCard);

    const { rest } = buildPuzzleDeck(rules.deckSize, used);
    let stock;
    if (p.emptyStock) {
      for (let i = 0; i < rest.length; i++) discard.push(rest[i]);
      stock = [];
    } else {
      stock = rest.slice();
      if (!p.trumpTaken) stock.push(trumpCard);
    }

    const knownCards = (p.knownCards || []).map(arr => arr.map(s => c(s)));
    while (knownCards.length < rules.playerCount) knownCards.push([]);
    const n = rules.playerCount;
    const defStartHand = hands[p.defender].length + table.filter(pair => pair.def !== null).length;

    const st = {
      rules,
      seed: 1,
      initialDeck: buildDeckIds(rules.deckSize),
      initialMatchScores: new Array(n).fill(0),
      hands,
      stock,
      discardPile: discard,
      table,
      trumpCard,
      trumpSuit: suitOf(trumpCard),
      trumpCardTaken: Boolean(p.trumpTaken || stock.length === 0),
      trumpCardHolder: -1,
      phase: p.phase,
      attacker: p.attacker,
      defender: p.defender,
      currentSeat: p.phase === 'defend' ? p.defender : p.attacker,
      defenderStartHandSize: Math.max(defStartHand, table.length),
      firstDiscardDone: Boolean(p.firstDiscardDone),
      boutNumber: p.firstDiscardDone ? 2 : 1,
      passedThrowers: [],
      boutContributors: p.table.length > 0 ? [p.attacker] : [],
      knownCards,
      escaped: new Array(n).fill(false),
      escapedOrder: [],
      durakSeat: -1,
      isDraw: false,
      roundDeltas: new Array(n).fill(0),
      moveHistory: [],
      lastBoutOutcome: null,
      lastActionSummary: null,
      puzzleId: p.id,
      seq: 0,
      controllerEpoch: 0,
      processedReqIds: []
    };
    return st;
  }

  function validateAllPuzzles() {
    for (const p of PUZZLES) {
      const s = buildPuzzleState(p.id);
      const total = s.hands.reduce((acc, h) => acc + h.length, 0) +
        s.stock.length + s.discardPile.length +
        s.table.reduce((acc, pair) => acc + 1 + (pair.def !== null ? 1 : 0), 0);
      if (total !== s.rules.deckSize) {
        throw new Error('Puzzle ' + p.id + ' failed card conservation: ' + total + ' vs ' + s.rules.deckSize);
      }
    }
    return true;
  }

  const api = {
    SUIT_CODES,
    SUIT_SYMBOLS,
    FACE_LABELS,
    FACES_36,
    FACES_52,
    DEFAULT_RULES,
    suitOf,
    faceOf,
    makeCard,
    cardCode,
    cardLabel,
    parseCard,
    normalizeZero,
    normalizeRules,
    facesForDeck,
    buildDeckIds,
    rankValue,
    maxRankForDeck,
    canBeat,
    mulberry32,
    shuffleArray,
    sortHand,
    cloneState,
    tableRanks,
    maxAttackLimit,
    boutAttackCap,
    hasUnbeaten,
    nextActiveSeat,
    prevActiveSeat,
    activeSeatsWithCards,
    nonEscapedSeats,
    getEligibleThrowerSeats,
    canTransferWithCard,
    canSeatThrowInCard,
    findLowestTrumpOpener,
    createGame,
    getLegalActions,
    isActionLegal,
    applyAction,
    getVisibleState,
    encodeRecord,
    decodeRecord,
    PUZZLES,
    buildPuzzleState,
    validateAllPuzzles
  };

  root.DurakCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
