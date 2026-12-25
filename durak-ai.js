/*
 * Durak (Дурак) Fair-Vision Human-Ceiling AI (Lv.1-Lv.6) & Real-Time Evaluator.
 * Strictly operates on visibleState ONLY (own hand, public bottom trump card,
 * discard pile, table, and publicly memorized knownCards swallowed by opponents).
 * Features zero-alloc CRN (Common Random Numbers) worlds pre-drawn outside candidate loops,
 * strategic take evaluation, Perevodnoy transfer optimization, no-feed-trump rule,
 * and exact endgame minimax when stock is empty and opponent cards are known.
 * MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const Core = (typeof require === 'function' && typeof module !== 'undefined')
    ? require('./durak-core.js')
    : root.DurakCore;

  function suitOf(c) { return (c / 13) | 0; }
  function faceOf(c) { return c % 13; }

  function cardPower(card, trumpSuit, deckSize, stockCount) {
    const rv = Core.rankValue(card, deckSize);
    if (suitOf(card) !== trumpSuit) return rv;
    const baseBonus = deckSize === 52 ? 14 : 10;
    const endgameShift = stockCount <= 0 ? -2.5 : (stockCount <= 6 ? -1 : 0);
    return rv + baseBonus + endgameShift;
  }

  function countFacesInHand(hand) {
    const counts = new Int8Array(13);
    for (let i = 0; i < hand.length; i++) counts[faceOf(hand[i])]++;
    return counts;
  }

  function countTrumpsInHand(hand, trumpSuit) {
    let t = 0;
    for (let i = 0; i < hand.length; i++) if (suitOf(hand[i]) === trumpSuit) t++;
    return t;
  }

  function buildUnseenPool(vis, viewerSeat) {
    const full = Core.buildDeckIds(vis.rules.deckSize);
    const seen = new Uint8Array(52);
    const myHand = vis.hands[viewerSeat] || [];
    for (let i = 0; i < myHand.length; i++) seen[myHand[i]] = 1;
    for (let i = 0; i < vis.discardPile.length; i++) seen[vis.discardPile[i]] = 1;
    for (let i = 0; i < vis.table.length; i++) {
      seen[vis.table[i].atk] = 1;
      if (vis.table[i].def !== null) seen[vis.table[i].def] = 1;
    }
    if (!vis.trumpCardTaken && vis.stockCount > 0 && vis.trumpCard >= 0) {
      seen[vis.trumpCard] = 1;
    }
    for (let s = 0; s < vis.rules.playerCount; s++) {
      if (s === viewerSeat) continue;
      const kc = vis.knownCards[s] || [];
      for (let i = 0; i < kc.length; i++) seen[kc[i]] = 1;
    }
    const pool = [];
    for (let i = 0; i < full.length; i++) {
      const c = full[i];
      if (!seen[c]) pool.push(c);
    }
    return pool;
  }

  function sampleWorldFromPool(vis, viewerSeat, pool, rng) {
    const n = vis.rules.playerCount;
    const shuffled = pool.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    let idx = 0;
    const hands = [];
    for (let s = 0; s < n; s++) {
      if (s === viewerSeat) {
        hands.push((vis.hands[s] || []).slice());
      } else {
        const h = (vis.knownCards[s] || []).slice();
        const need = Math.max(0, vis.handCounts[s] - h.length);
        for (let k = 0; k < need && idx < shuffled.length; k++) h.push(shuffled[idx++]);
        hands.push(h);
      }
    }
    const needStock = Math.max(0, vis.stockCount - ((!vis.trumpCardTaken && vis.stockCount > 0) ? 1 : 0));
    const stock = [];
    for (let k = 0; k < needStock && idx < shuffled.length; k++) stock.push(shuffled[idx++]);
    if (!vis.trumpCardTaken && vis.stockCount > 0 && vis.trumpCard >= 0) stock.push(vis.trumpCard);

    return {
      rules: Object.assign({}, vis.rules),
      seed: 1,
      initialDeck: [],
      initialMatchScores: new Array(n).fill(0),
      hands,
      stock,
      discardPile: vis.discardPile.slice(),
      table: vis.table.map(p => ({ atk: p.atk, def: p.def })),
      trumpCard: vis.trumpCard,
      trumpSuit: vis.trumpSuit,
      trumpCardTaken: vis.trumpCardTaken,
      trumpCardHolder: vis.trumpCardHolder,
      phase: vis.phase,
      attacker: vis.attacker,
      defender: vis.defender,
      currentSeat: vis.currentSeat,
      defenderStartHandSize: vis.defenderStartHandSize,
      firstDiscardDone: vis.firstDiscardDone,
      boutNumber: vis.boutNumber,
      passedThrowers: vis.passedThrowers.slice(),
      boutContributors: [vis.attacker],
      knownCards: vis.knownCards.map(k => k.slice()),
      escaped: vis.escaped.slice(),
      escapedOrder: vis.escapedOrder.slice(),
      durakSeat: vis.durakSeat,
      isDraw: vis.isDraw,
      roundDeltas: vis.roundDeltas.slice(),
      moveHistory: [],
      lastBoutOutcome: vis.lastBoutOutcome,
      lastActionSummary: null
    };
  }

  // Estimate cheapest greedy cost for defender to cover ALL unbeaten table attacks
  function estimateMinCoverCost(hand, table, trumpSuit, deckSize, stockCount) {
    const unbeaten = [];
    for (let i = 0; i < table.length; i++) {
      if (table[i].def === null) unbeaten.push(table[i].atk);
    }
    if (unbeaten.length === 0) return { possible: true, cost: 0, trumpsSpent: 0, highTrumpSpent: false };
    const used = new Uint8Array(hand.length);
    const maxR = Core.maxRankForDeck(deckSize);
    let cost = 0;
    let trumpsSpent = 0;
    let highTrumpSpent = false;

    // Cover hardest attacks (trumps / highest rank) first
    unbeaten.sort((a, b) => cardPower(b, trumpSuit, deckSize, stockCount) - cardPower(a, trumpSuit, deckSize, stockCount));

    for (let u = 0; u < unbeaten.length; u++) {
      const atk = unbeaten[u];
      let bestIdx = -1;
      let bestPow = Infinity;
      for (let i = 0; i < hand.length; i++) {
        if (used[i]) continue;
        if (Core.canBeat(atk, hand[i], trumpSuit, deckSize)) {
          const pw = cardPower(hand[i], trumpSuit, deckSize, stockCount);
          if (pw < bestPow) {
            bestPow = pw;
            bestIdx = i;
          }
        }
      }
      if (bestIdx === -1) return { possible: false, cost: Infinity, trumpsSpent: 0, highTrumpSpent: false };
      used[bestIdx] = 1;
      cost += bestPow;
      if (suitOf(hand[bestIdx]) === trumpSuit) {
        trumpsSpent++;
        if (Core.rankValue(hand[bestIdx], deckSize) >= maxR - 2) highTrumpSpent = true;
      }
    }
    return { possible: true, cost, trumpsSpent, highTrumpSpent };
  }

  function actionKey(a) {
    if (a.type === 'defend') return 'D:' + a.attackIndex + ':' + a.card;
    if (a.card !== undefined) return a.type[0].toUpperCase() + ':' + a.card;
    return a.type[0].toUpperCase();
  }

  // Context-rich tactical heuristic score for every legal action (strictly fair visibleState!)
  function heuristicScoreAction(vis, action, seat) {
    const hand = vis.hands[seat] || [];
    const trump = vis.trumpSuit;
    const ds = vis.rules.deckSize;
    const maxR = Core.maxRankForDeck(ds);
    const sc = vis.stockCount;
    const counts = countFacesInHand(hand);
    const trumpCount = countTrumpsInHand(hand, trump);
    const defSeat = vis.defender;
    const defKnown = (defSeat >= 0 && defSeat !== seat) ? (vis.knownCards[defSeat] || []) : [];
    const defCount = defSeat >= 0 ? vis.handCounts[defSeat] : 6;
    const allDefKnown = defKnown.length > 0 && defKnown.length === defCount;

    if (action.type === 'attack') {
      const c = action.card;
      const isT = suitOf(c) === trump;
      const rv = Core.rankValue(c, ds);
      const mult = counts[faceOf(c)];
      let score = 20 - cardPower(c, trump, ds, sc) * 1.45;

      // Pair / triple lead bonus (multi-throw-in trap!)
      if (mult >= 2) score += (mult - 1) * (isT ? 1.2 : 3.4);

      // Avoid leading trump early unless hand is all trumps
      if (isT && sc > 0 && trumpCount < hand.length) score -= 9.5;
      // Avoid leading Ace / King naked early
      if (!isT && rv >= maxR - 1 && mult === 1 && sc >= 6) score -= 3.2;

      // Known-card killer squeeze!
      if (defKnown.length > 0) {
        let canAnyKnownBeat = false;
        for (let i = 0; i < defKnown.length; i++) {
          if (Core.canBeat(c, defKnown[i], trump, ds)) { canAnyKnownBeat = true; break; }
        }
        if (allDefKnown && !canAnyKnownBeat) {
          score += 26; // Guaranteed forced take!
        } else if (!canAnyKnownBeat && defKnown.length >= defCount - 1) {
          score += 8;
        }
      }
      // If defender has only 1-2 cards left in endgame, prefer strong attack
      if (sc === 0 && defCount <= 2) {
        score += isT ? 2.5 : rv * 0.45;
      }
      // Empty own hand endgame boost
      if (sc === 0 && hand.length === 1) score += 24;
      return { score, tag: (allDefKnown && defKnown.length > 0 && !defKnown.some(kc => Core.canBeat(c, kc, trump, ds))) ? 'squeeze' : (mult >= 2 ? 'pair_lead' : (isT ? 'trump_lead' : 'low_lead')) };
    }

    if (action.type === 'defend') {
      const c = action.card;
      const isT = suitOf(c) === trump;
      const rv = Core.rankValue(c, ds);
      const pw = cardPower(c, trump, ds, sc);
      let score = 22 - pw * 1.5;

      // Reward keeping same-suit defense over spending a trump
      if (!isT) score += 4.2;
      // Reward covering with a rank already on the table (no new throw-in exposure!)
      const tRanks = Core.tableRanks(vis.table);
      if (tRanks.has(faceOf(c))) score += 2.6;
      // Slight penalty for breaking a pair when alternatives exist
      if (counts[faceOf(c)] >= 2 && !tRanks.has(faceOf(c))) score -= 1.4;
      // Severe penalty early/mid if burning a high trump (Q/K/A) when deck still rich
      if (isT && sc >= 4) {
        if (rv >= maxR) score -= 15.5;       // Ace of trump
        else if (rv === maxR - 1) score -= 11; // King of trump
        else if (rv === maxR - 2) score -= 6.5; // Queen of trump
      }
      // Slight penalty if spending a trump on a single low non-trump attack early
      const atkCard = vis.table[action.attackIndex].atk;
      if (isT && suitOf(atkCard) !== trump && Core.rankValue(atkCard, ds) <= 2 && sc >= 10) {
        score -= 3.0;
      }
      // Bonus if winning/emptying hand in endgame
      if (sc === 0 && hand.length === 1) score += 120;
      else if (sc === 0 && hand.length === 2) score += 18;
      // Avoid leaving unbeaten slots hanging if possible: defending highest attack first is fine
      return { score, tag: isT ? 'trump_defend' : 'cheap_defend' };
    }

    if (action.type === 'transfer') {
      const c = action.card;
      const isT = suitOf(c) === trump;
      const nextDef = Core.nextActiveSeat(vis, seat, true);
      let score = 26 - cardPower(c, trump, ds, sc) * 0.45;
      if (isT && sc > 0) score -= 4.5;
      if (nextDef >= 0 && vis.handCounts[nextDef] <= 3) score += 6.0;
      // Transferring multiple cards at once is devastating!
      score += (vis.table.length - 1) * 5.5;
      if (sc === 0 && hand.length === 1) score += 130;
      return { score, tag: 'transfer' };
    }

    if (action.type === 'take') {
      const cover = estimateMinCoverCost(hand, vis.table, trump, ds, sc);
      if (!cover.possible) return { score: 10, tag: 'forced_take' };
      // Calculate strategic value of taking vs burning trumps/high cards!
      let takeVal = 0;
      if (sc <= 0) {
        // Endgame: avoid taking unless hand is already tiny and table holds trumps
        let tblTrumps = 0;
        for (let i = 0; i < vis.table.length; i++) {
          if (suitOf(vis.table[i].atk) === trump) tblTrumps++;
          if (vis.table[i].def !== null && suitOf(vis.table[i].def) === trump) tblTrumps++;
        }
        takeVal = -18 + tblTrumps * 5 - vis.table.length * 4;
      } else {
        // Rich stock phase: compare burning high trumps vs absorbing useful cards
        let tableQuality = 0;
        for (let i = 0; i < vis.table.length; i++) {
          const a = vis.table[i].atk;
          tableQuality += suitOf(a) === trump ? 7.5 : (Core.rankValue(a, ds) >= maxR - 2 ? 3.2 : -1.8);
          if (vis.table[i].def !== null) {
            const d = vis.table[i].def;
            tableQuality += suitOf(d) === trump ? 6.5 : (Core.rankValue(d, ds) >= maxR - 2 ? 2.4 : -2.2);
          }
        }
        const deckFactor = Math.min(1.5, sc / 10);
        // Score relative to defend (~10-20 range when cheap, negative when burning Ace trump!)
        takeVal = (cover.cost - 17) * deckFactor + tableQuality * 0.45 - (hand.length >= 7 ? (hand.length - 6) * 5.0 : 0);
        if (cover.highTrumpSpent && sc >= 6) takeVal += 10.5;
        if (cover.trumpsSpent >= 2 && sc >= 8) takeVal += 9.0;
        // Never eagerly take 4+ junk cards if defense is cheap
        if (cover.trumpsSpent === 0 && vis.table.length >= 2) takeVal -= 10;
      }
      return { score: takeVal, tag: takeVal > 6 ? 'strategic_take' : 'take' };
    }

    if (action.type === 'throw_in') {
      const c = action.card;
      const isT = suitOf(c) === trump;
      const rv = Core.rankValue(c, ds);
      const isTakePhase = vis.phase === 'take_throw_in';

      if (isTakePhase) {
        // Classic Durak iron law: NEVER feed a trump or high Ace into a taking defender early/mid!
        if (isT) {
          if (sc === 0 && hand.length === 1) return { score: 60, tag: 'escape_win' };
          return { score: -26 - rv * 1.2, tag: 'bad_feed_trump' };
        }
        if (rv >= maxR && sc >= 4) return { score: -8, tag: 'keep_ace' };
        if (rv >= maxR - 1 && sc >= 8) return { score: -3.5, tag: 'keep_king' };
        return { score: 16 - rv * 1.1, tag: 'pile_on' };
      } else {
        // Normal throw_in (defender covered everything so far)
        if (isT) {
          if (sc === 0 && hand.length === 1) return { score: 65, tag: 'escape_win' };
          if (sc === 0 && defCount <= 2) return { score: 6, tag: 'endgame_press' };
          return { score: -16 - rv, tag: 'save_trump' };
        }
        if (rv >= maxR && sc >= 6) return { score: -6, tag: 'save_ace' };
        // Strong bonus for shedding low non-trump junk to squeeze defender!
        return { score: 14 - rv * 1.25 + (defCount <= 3 ? 4 : 0), tag: 'throw_in' };
      }
    }

    // pass
    return { score: 0, tag: 'pass' };
  }

  function tableRankMask(table) {
    let mask = 0;
    for (let i = 0; i < table.length; i++) {
      mask |= 1 << faceOf(table[i].atk);
      if (table[i].def !== null) mask |= 1 << faceOf(table[i].def);
    }
    return mask;
  }

  // Ultra-fast flat state clone for CRN rollouts (skips moveHistory/initialDeck/metadata)
  function fastCloneState(s) {
    const n = s.hands.length;
    const hands = new Array(n);
    const knownCards = new Array(n);
    for (let i = 0; i < n; i++) {
      hands[i] = s.hands[i].slice();
      knownCards[i] = s.knownCards[i].slice();
    }
    const tlen = s.table.length;
    const table = new Array(tlen);
    for (let i = 0; i < tlen; i++) table[i] = { atk: s.table[i].atk, def: s.table[i].def };
    return {
      rules: s.rules,
      seed: 1,
      initialDeck: [],
      initialMatchScores: [],
      hands,
      stock: s.stock.slice(),
      discardPile: s.discardPile.slice(),
      table,
      trumpCard: s.trumpCard,
      trumpSuit: s.trumpSuit,
      trumpCardTaken: s.trumpCardTaken,
      trumpCardHolder: s.trumpCardHolder,
      phase: s.phase,
      attacker: s.attacker,
      defender: s.defender,
      currentSeat: s.currentSeat,
      defenderStartHandSize: s.defenderStartHandSize,
      firstDiscardDone: s.firstDiscardDone,
      boutNumber: s.boutNumber,
      passedThrowers: s.passedThrowers.slice(),
      boutContributors: s.boutContributors.slice(),
      knownCards,
      escaped: s.escaped.slice(),
      escapedOrder: s.escapedOrder.slice(),
      durakSeat: s.durakSeat,
      isDraw: s.isDraw,
      roundDeltas: s.roundDeltas.slice(),
      moveHistory: [],
      lastBoutOutcome: s.lastBoutOutcome,
      lastActionSummary: null
    };
  }

  // Zero-alloc fast rollout player (operates purely on simulated world state)
  function fastRolloutPick(simState, seat, rng) {
    const legal = Core.getLegalActions(simState, seat);
    if (legal.length === 1) return legal[0];
    const hand = simState.hands[seat];
    const trump = simState.trumpSuit;
    const ds = simState.rules.deckSize;
    const sc = simState.stock.length;
    const maxR = Core.maxRankForDeck(ds);

    let best = legal[0];
    let bestScore = -1e9;
    const phase = simState.phase;
    const mask = (phase === 'throw_in' || phase === 'take_throw_in' || phase === 'defend') ? tableRankMask(simState.table) : 0;

    for (let i = 0; i < legal.length; i++) {
      const a = legal[i];
      let s = 0;
      if (a.type === 'attack') {
        const isT = suitOf(a.card) === trump;
        s = 20 - cardPower(a.card, trump, ds, sc) * 1.3 - (isT && sc > 0 ? 8 : 0);
      } else if (a.type === 'defend') {
        const isT = suitOf(a.card) === trump;
        const pw = cardPower(a.card, trump, ds, sc);
        s = 22 - pw * 1.4 + (isT ? -4 : 3) + (((mask >>> faceOf(a.card)) & 1) ? 2.5 : 0);
        if (isT && sc >= 6 && Core.rankValue(a.card, ds) >= maxR - 1) s -= 12;
        if (sc === 0 && hand.length === 1) s += 100;
      } else if (a.type === 'transfer') {
        s = 25 - cardPower(a.card, trump, ds, sc) * 0.4 + (simState.table.length - 1) * 4;
      } else if (a.type === 'take') {
        const cover = estimateMinCoverCost(hand, simState.table, trump, ds, sc);
        if (!cover.possible) s = 10;
        else if (sc <= 0) s = -20;
        else s = (cover.cost - 17) * Math.min(1.4, sc / 10) + (cover.highTrumpSpent && sc >= 6 ? 10 : 0);
      } else if (a.type === 'throw_in') {
        const isT = suitOf(a.card) === trump;
        if (isT) s = (sc === 0 && hand.length === 1) ? 50 : -22;
        else {
          const rv = Core.rankValue(a.card, ds);
          s = (rv >= maxR && sc >= 5) ? -6 : (13 - rv * 1.2);
        }
      } else {
        s = 0;
      }
      if (rng) s += (rng() - 0.5) * 0.25;
      if (s > bestScore) { bestScore = s; best = a; }
    }
    return best;
  }

  function evaluateWorldPosition(simState, seat) {
    if (simState.phase === 'finished') {
      if (simState.isDraw) return 0.5;
      if (simState.durakSeat === seat) return 0.0;
      return 1.0;
    }
    if (simState.escaped[seat]) return 1.0;
    const n = simState.rules.playerCount;
    const trump = simState.trumpSuit;
    const ds = simState.rules.deckSize;
    const sc = simState.stock.length;

    const powerOf = s => {
      const h = simState.hands[s];
      let sum = 0;
      for (let i = 0; i < h.length; i++) sum += cardPower(h[i], trump, ds, sc);
      const countPenalty = sc <= 0 ? h.length * 11 : Math.max(0, h.length - 6) * 5.5 + h.length * 1.2;
      return sum - countPenalty;
    };

    const myPow = powerOf(seat);
    let oppSum = 0, oppCount = 0;
    for (let s = 0; s < n; s++) {
      if (s === seat || simState.escaped[s]) continue;
      oppSum += powerOf(s);
      oppCount++;
    }
    if (oppCount === 0) return 1.0;
    const diff = myPow - oppSum / oppCount;
    return 1 / (1 + Math.exp(-diff / 18));
  }

  // Exact endgame minimax with hard node budget guard
  function exactEndgameValue(simState, rootSeat, depth, maxDepth, budget) {
    if (budget && budget.nodes++ > 1800) return evaluateWorldPosition(simState, rootSeat);
    if (simState.phase === 'finished' || simState.escaped[rootSeat]) {
      if (simState.isDraw) return 0.5;
      if (simState.escaped[rootSeat] || simState.durakSeat !== rootSeat) return 1.0;
      return 0.0;
    }
    if (depth >= maxDepth) return evaluateWorldPosition(simState, rootSeat);

    const cur = simState.currentSeat;
    const legal = Core.getLegalActions(simState, cur);
    const isMax = cur === rootSeat;
    let best = isMax ? -Infinity : Infinity;
    for (let i = 0; i < legal.length; i++) {
      const child = Core.applyAction(simState, legal[i]);
      const val = exactEndgameValue(child, rootSeat, depth + 1, maxDepth, budget);
      if (isMax) {
        if (val > best) best = val;
        if (best >= 1.0) return 1.0;
      } else {
        if (val < best) best = val;
        if (best <= 0.0) return 0.0;
      }
    }
    return best;
  }

  function rankActions(vis, seat, level, opts) {
    const o = opts || {};
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    const legal = Core.getLegalActions(vis, seat);
    if (legal.length === 0) return [];
    const seedVal = (o.seed != null ? o.seed : ((vis.moveHistory.length * 7919) + (vis.boutNumber * 131) + (seat * 37) + 17)) >>> 0;
    const rng = o.rng || Core.mulberry32(seedVal);

    // Compute heuristic base for every legal action
    const scored = legal.map(action => {
      const h = heuristicScoreAction(vis, action, seat);
      return { action, key: actionKey(action), hScore: h.score, tag: h.tag, score: h.score, winProb: 0.5 };
    });

    // Fast path for single legal move
    if (scored.length === 1) {
      scored[0].winProb = 0.5;
      return scored;
    }

    // L1: High-noise novice (still strictly legal!)
    if (lvl === 1) {
      for (const item of scored) {
        // Big jitter + weaker distinction
        item.score = item.hScore * 0.25 + (rng() - 0.5) * 32;
        item.winProb = 1 / (1 + Math.exp(-item.hScore / 14));
      }
      scored.sort((a, b) => b.score - a.score);
      return scored;
    }

    // L2: Moderate-noise casual
    if (lvl === 2) {
      for (const item of scored) {
        item.score = item.hScore * 0.65 + (rng() - 0.5) * 16;
        item.winProb = 1 / (1 + Math.exp(-item.hScore / 12));
      }
      scored.sort((a, b) => b.score - a.score);
      return scored;
    }

    // L3: Clean zero-noise tactical heuristic (0% feeding trumps, strategic take, transfers!)
    if (lvl === 3) {
      for (const item of scored) {
        item.score = item.hScore + (rng() - 0.5) * 0.2;
        item.winProb = 1 / (1 + Math.exp(-item.hScore / 10));
      }
      scored.sort((a, b) => b.score - a.score);
      return scored;
    }

    // L4-L6: Pre-draw CRN worlds OUTSIDE candidate loop (zero-noise comparison across actions!)
    const pool = buildUnseenPool(vis, seat);
    const totalCardsRemaining = vis.stockCount + vis.handCounts.reduce((a, b) => a + b, 0);
    const useExactEndgame = lvl >= 6 && vis.stockCount === 0 && pool.length === 0 && totalCardsRemaining <= 10;

    // Candidate pruning for crisp speed on large hands
    scored.sort((a, b) => b.hScore - a.hScore);
    const maxCandidates = lvl === 4 ? 5 : (lvl === 5 ? 6 : 8);
    const candidates = scored.slice(0, Math.min(maxCandidates, scored.length));

    if (useExactEndgame) {
      const world = sampleWorldFromPool(vis, seat, pool, rng);
      for (const item of candidates) {
        const after = Core.applyAction(world, item.action);
        const ex = exactEndgameValue(after, seat, 0, 12, { nodes: 0 });
        item.winProb = ex;
        item.score = ex * 100 + item.hScore * 0.25;
      }
      candidates.sort((a, b) => b.score - a.score);
      return candidates.concat(scored.slice(candidates.length));
    }

    const worldsCount = lvl === 4 ? 10 : (lvl === 5 ? 24 : (o.worlds || 44));
    const startBout = vis.boutNumber;
    const maxBouts = vis.stockCount === 0 ? 99 : (vis.stockCount <= 6 ? 2 : 1);
    const horizon = vis.stockCount === 0 ? (lvl === 4 ? 18 : (lvl === 5 ? 28 : 42)) : (lvl === 4 ? 8 : (lvl === 5 ? 12 : 16));
    const crnSeed = (seedVal ^ 0x9e3779b9) >>> 0;
    const worldRng = Core.mulberry32(crnSeed);

    // Count unseen copies of each face for L6 throw-in-risk awareness
    const unseenFace = new Int8Array(13);
    if (lvl >= 6 && vis.stockCount >= 0) {
      for (let i = 0; i < pool.length; i++) unseenFace[faceOf(pool[i])]++;
    }

    // Pre-draw all worlds ONCE outside candidate loop!
    const worlds = new Array(worldsCount);
    for (let w = 0; w < worldsCount; w++) {
      worlds[w] = sampleWorldFromPool(vis, seat, pool, worldRng);
    }
    const rolloutSeedBase = (seedVal ^ 0x517cc1b7) >>> 0;

    for (let ci = 0; ci < candidates.length; ci++) {
      const item = candidates[ci];
      let sum = 0;
      for (let w = 0; w < worldsCount; w++) {
        const sim = fastCloneState(worlds[w]);
        Core.applyAction(sim, item.action, { mutate: true });
        const rr = Core.mulberry32((rolloutSeedBase + w * 4099) >>> 0);
        let plies = 0;
        while (sim.phase !== 'finished' && !sim.escaped[seat] && plies < horizon && (sim.boutNumber - startBout) < maxBouts) {
          const act = fastRolloutPick(sim, sim.currentSeat, rr);
          Core.applyAction(sim, act, { mutate: true });
          plies++;
        }
        sum += evaluateWorldPosition(sim, seat);
      }
      const ev = sum / worldsCount;
      item.winProb = ev;
      let bonus = 0;
      if (lvl >= 6 && item.action.type === 'defend') {
        // Grandmaster awareness: slight preference against exposing ranks with many unseen throw-in copies
        bonus -= unseenFace[faceOf(item.action.card)] * 0.65;
      }
      const wEv = vis.stockCount === 0
        ? (lvl === 4 ? 65 : (lvl === 5 ? 88 : 112))
        : (lvl === 4 ? 42 : (lvl === 5 ? 56 : 72));
      const wHeur = vis.stockCount === 0
        ? (lvl === 4 ? 0.8 : (lvl === 5 ? 0.5 : 0.35))
        : (lvl === 4 ? 1.0 : (lvl === 5 ? 1.05 : 1.0));
      item.score = ev * wEv + item.hScore * wHeur + bonus;
    }

    candidates.sort((a, b) => b.score - a.score);
    // Keep non-evaluated lower candidates below evaluated ones
    const rest = scored.slice(candidates.length);
    for (const r of rest) {
      r.winProb = Math.min(0.45, Math.max(0.05, 1 / (1 + Math.exp(-r.hScore / 10))));
      r.score = r.hScore * 0.45;
    }
    return candidates.concat(rest);
  }

  function chooseAction(vis, level, opts) {
    const seat = (opts && opts.seat !== undefined) ? opts.seat : vis.currentSeat;
    const ranked = rankActions(vis, seat, level, opts);
    return ranked.length > 0 ? ranked[0].action : null;
  }

  // Real-time evaluation ("◎ Eval") with opponent-level scaling in solo mode
  function evaluateActions(vis, opts) {
    const o = opts || {};
    const seat = o.seat !== undefined ? o.seat : vis.currentSeat;
    if (seat < 0 || vis.phase === 'finished' || vis.currentSeat !== seat) {
      return { seat, winRate: 0.5, top: [], summaryTag: 'waiting' };
    }
    const ranked = rankActions(vis, seat, 6, { worlds: o.worlds || 48, seed: o.seed });
    // Gentle solo-mode win probability display adjustment (preserves ranking & never hides blunders)
    const oppLvl = Number(o.opponentLevel) || 6;
    const shift = (6 - oppLvl) * 0.045;
    const top = ranked.slice(0, 5).map(item => ({
      action: item.action,
      tag: item.tag,
      winProb: Math.max(0.02, Math.min(0.99, item.winProb + (item.hScore < -10 ? -0.1 : shift))),
      hScore: Number(item.hScore.toFixed(1)),
      score: Number(item.score.toFixed(1))
    }));
    const bestWin = top.length > 0 ? top[0].winProb : 0.5;
    return {
      seat,
      winRate: bestWin,
      top,
      summaryTag: top.length > 0 ? top[0].tag : 'ok'
    };
  }

  const api = {
    cardPower,
    estimateMinCoverCost,
    heuristicScoreAction,
    buildUnseenPool,
    sampleWorldFromPool,
    rankActions,
    chooseAction,
    evaluateActions
  };

  root.DurakAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
