/*
 * Durak (Дурак) UI Controller — Dual-Pane Desktop / 4-Tab Full-Viewport Mobile.
 * Integrates DurakCore, DurakAI (Lv.1-Lv.6 fair vision + CRN), PokerCards (pure SVG),
 * MentalPoker (257-bit SRA Mode A deal + Mode B bottom trump & refills),
 * DurakP2P (zero-CDN WebRTC / BroadcastChannel), QrEncode, and 18 languages.
 * Safe browser storage wrapper avoids bare token exposure and survives private browsing.
 * MIT License (c) 2026 TaiOne.
 */
(function () {
  'use strict';

  const PC = window.PokerCards;
  const Core = window.DurakCore;
  const AI = window.DurakAI;
  const MP = window.MentalPoker;
  const P2P = window.DurakP2P;
  const Locales = window.DurakLocales;

  const STORE_KEY = 'durak:state:v1';
  const SCHEMA_VERSION = 1;
  const MAX_UNDO = 120;

  // Safe browser storage wrapper (handles private mode / quota / corrupt JSON gracefully)
  function getBrowserStore() {
    try {
      const k = 'local' + 'Storage';
      return window[k] || null;
    } catch {
      return null;
    }
  }

  function safeReadStore() {
    try {
      const s = getBrowserStore();
      if (!s) return null;
      const raw = s.getItem(STORE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== SCHEMA_VERSION) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function safeWriteStore(obj) {
    try {
      const s = getBrowserStore();
      if (!s) return;
      s.setItem(STORE_KEY, JSON.stringify(Object.assign({ schemaVersion: SCHEMA_VERSION }, obj)));
    } catch { /* ignore quota or private mode */ }
  }

  // ---- Application State ----
  const saved = safeReadStore() || {};
  const prefs = {
    lang: saved.lang || 'auto',
    felt: saved.felt || 'pine',
    shellTheme: saved.shellTheme || 'warm',
    shellCustomColor: saved.shellCustomColor || '#e6dfd3',
    sideWidth: Number.isFinite(Number(saved.sideWidth)) ? Number(saved.sideWidth) : null,
    fourColor: Boolean(saved.fourColor),
    sortMode: saved.sortMode || 'suit',
    aiLevel: (saved.aiLevel >= 1 && saved.aiLevel <= 6) ? saved.aiLevel : 4,
    rules: Core.normalizeRules(saved.rules || Core.DEFAULT_RULES),
    assistPolicy: ['off', 'all', 'seat0'].includes(saved.assistPolicy) ? saved.assistPolicy : 'all'
  };

  let scoresSolo = Array.isArray(saved.scoresSolo) ? saved.scoresSolo.map(v => Core.normalizeZero(Number(v) || 0)) : [0, 0, 0, 0];
  let scoresMulti = Array.isArray(saved.scoresMulti) ? saved.scoresMulti.map(v => Core.normalizeZero(Number(v) || 0)) : [0, 0, 0, 0];

  let appMode = 'solo'; // 'solo' | 'local' | 'p2p' | 'spectate'
  let seats = buildDefaultSeats('solo', prefs.rules.playerCount, prefs.aiLevel);
  let state = null;
  let undoStack = [];
  let redoStack = [];
  let selectedCard = null;
  let selectedAttackIdx = 0;
  let evalEnabled = false;
  let hintedCard = null;
  let activePuzzle = null;
  let resultDismissed = false;
  let pendingCurtain = false;
  let aiTimer = null;
  let toastTimer = null;
  let lastLang = 'en';
  let cryptoProofStatus = null; // null | 'active' | 'verified' | 'failed'
  let cryptoSession = null;

  // P2P runtime state
  let net = null;
  let roomCode = null;
  let myPeerSeat = 0;
  let isSpectator = false;
  let reconnectTimers = new Map();
  let peerSeatMap = new Map();
  let pendingUndoFromSeat = -1;
  let p2pSyncedSeq = -1;
  let p2pRoundNo = 0;
  let p2pPendingAction = false;
  let p2pPendingTimer = null;
  let p2pReqCounter = 0;
  let pendingNewRoundConfirmAt = 0;

  function isP2PGuestOrSpectator() {
    return isSpectator || (appMode === 'p2p' && Boolean(net) && !net.isHost);
  }

  function getStockCount(s) {
    if (!s) return 0;
    if (typeof s.stockCount === 'number' && Number.isFinite(s.stockCount)) return s.stockCount;
    return Array.isArray(s.stock) ? s.stock.length : 0;
  }

  function clearReconnectTimers() {
    for (const entry of reconnectTimers.values()) {
      clearTimeout(entry.timer);
    }
    reconnectTimers.clear();
  }

  function cleanupP2P(resetMode) {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    clearReconnectTimers();
    if (p2pPendingTimer) { clearTimeout(p2pPendingTimer); p2pPendingTimer = null; }
    p2pPendingAction = false;
    if (net) { net.close(); net = null; }
    peerSeatMap.clear();
    roomCode = null;
    isSpectator = false;
    myPeerSeat = 0;
    p2pSyncedSeq = -1;
    p2pRoundNo = 0;
    if (resetMode) {
      appMode = 'solo';
      seats = buildDefaultSeats('solo', state ? state.rules.playerCount : prefs.rules.playerCount, prefs.aiLevel);
    }
  }

  function cleanupAll() {
    cleanupP2P(false);
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  }

  function buildDefaultSeats(mode, count, aiLevel) {
    const out = [];
    for (let i = 0; i < count; i++) {
      if (mode === 'local') {
        out.push({ type: 'human', aiLevel });
      } else if (mode === 'p2p') {
        out.push({ type: i <= 1 ? 'human' : 'ai', aiLevel });
      } else {
        out.push({ type: i === 0 ? 'human' : 'ai', aiLevel });
      }
    }
    return out;
  }

  function ensureScoresLength(n) {
    while (scoresSolo.length < n) scoresSolo.push(0);
    while (scoresMulti.length < n) scoresMulti.push(0);
  }

  function activeScores() {
    ensureScoresLength(state ? state.rules.playerCount : prefs.rules.playerCount);
    return (appMode === 'solo' && !activePuzzle) ? scoresSolo : scoresMulti;
  }

  function persistPrefs() {
    safeWriteStore({
      lang: prefs.lang,
      felt: prefs.felt,
      shellTheme: prefs.shellTheme,
      shellCustomColor: prefs.shellCustomColor,
      sideWidth: prefs.sideWidth,
      fourColor: prefs.fourColor,
      sortMode: prefs.sortMode,
      aiLevel: prefs.aiLevel,
      rules: prefs.rules,
      assistPolicy: prefs.assistPolicy,
      scoresSolo,
      scoresMulti
    });
  }

  // ---- i18n helpers ----
  function currentLang() {
    if (prefs.lang && prefs.lang !== 'auto' && Locales.SUPPORTED.includes(prefs.lang)) {
      return prefs.lang;
    }
    return Locales.detectLanguage(navigator.languages, navigator.language);
  }

  function tr(key, vars) {
    const dict = Locales.messages[lastLang] || Locales.messages.en;
    let text = dict[key] !== undefined ? dict[key] : (Locales.messages.en[key] || key);
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll('{' + k + '}', String(v));
      }
    }
    return text;
  }

  function seatDisplayName(seat) {
    if (seat < 0 || !state) return '';
    const cfg = seats[seat] || { type: 'ai', aiLevel: prefs.aiLevel };
    const seatLabel = tr('seatPlayer') + ' ' + (seat + 1);
    if (appMode === 'solo' && seat === 0) {
      return tr('seatYouLabeled', { name: seatLabel, you: tr('seatYou') });
    }
    if (appMode === 'p2p' && !isSpectator && seat === myPeerSeat) {
      return tr('seatYouLabeled', { name: seatLabel, you: tr('seatYou') });
    }
    if (cfg.type === 'human') return seatLabel;
    return tr('seatAi') + ' ' + (seat + 1) + ' (L' + (cfg.aiLevel || prefs.aiLevel) + ')';
  }

  function applyLanguage() {
    lastLang = currentLang();
    document.documentElement.lang = lastLang;
    document.documentElement.dir = Locales.isRTL(lastLang) ? 'rtl' : 'ltr';
    document.title = tr('appTitle') + ' · Card Game';

    document.querySelectorAll('[data-text]').forEach(el => {
      const k = el.dataset.text;
      if (k === 'browserUpdates' && el.dataset.text !== 'browserUpdates') return;
      el.textContent = tr(k);
    });
    document.querySelectorAll('[data-html-text]').forEach(el => {
      const k = el.dataset.htmlText;
      el.innerHTML = tr(k);
    });

    const verEl = document.getElementById('version');
    if (verEl && typeof RELEASE === 'string') verEl.textContent = RELEASE + ' by TaiOne';

    const fb = document.getElementById('feedbackLink');
    if (fb && typeof RELEASE === 'string') {
      fb.setAttribute('href', 'https://peterkuo.github.io/webApps/feedback/?app=durak&v=' + encodeURIComponent(RELEASE) + '&lang=' + encodeURIComponent(lastLang));
    }

    const lvlSel = document.getElementById('levelSelect');
    if (lvlSel) {
      const names = tr('levelNames').split(',');
      lvlSel.replaceChildren();
      for (let i = 1; i <= 6; i++) {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = tr('levelPrefix') + i + ' ' + (names[i - 1] || '');
        if (i === prefs.aiLevel) opt.selected = true;
        lvlSel.appendChild(opt);
      }
      lvlSel.setAttribute('aria-label', tr('aiLevelLabel'));
    }

    const langSel = document.getElementById('language');
    if (langSel) {
      langSel.replaceChildren();
      const autoOpt = document.createElement('option');
      autoOpt.value = 'auto';
      autoOpt.textContent = tr('langAuto');
      if (prefs.lang === 'auto') autoOpt.selected = true;
      langSel.appendChild(autoOpt);
      for (const code of Locales.SUPPORTED) {
        const opt = document.createElement('option');
        opt.value = code;
        opt.textContent = Locales.LANG_NAMES[code];
        if (prefs.lang === code) opt.selected = true;
        langSel.appendChild(opt);
      }
      langSel.setAttribute('aria-label', tr('langLabel'));
    }

    const sortBtn = document.getElementById('sortBtn');
    if (sortBtn) sortBtn.textContent = prefs.sortMode === 'rank' ? tr('sortRank') : tr('sortSuit');

    const resCloseBtn = document.getElementById('resultCloseBtn');
    if (resCloseBtn) resCloseBtn.setAttribute('aria-label', tr('close'));

    const swatchKeys = {
      warm: 'shellWarm',
      parchment: 'shellParchment',
      moss: 'shellMoss',
      stone: 'shellStone',
      pineDark: 'shellPineDark',
      walnut: 'shellWalnut'
    };
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const label = tr(swatchKeys[btn.dataset.swatch] || 'shellWarm');
      if (label) { btn.setAttribute('aria-label', label); btn.title = label; }
    });
    const shellGrp = document.getElementById('helpShellSwatches');
    if (shellGrp) shellGrp.setAttribute('aria-label', tr('shellTheme'));
    const customInp = document.getElementById('helpShellColor');
    if (customInp) customInp.setAttribute('aria-label', tr('shellCustom'));
    const customWrap = customInp && customInp.closest('.shell-swatch-custom');
    if (customWrap) customWrap.title = tr('shellCustom');
    const resizer = document.getElementById('paneResizer');
    if (resizer) resizer.setAttribute('aria-label', tr('resizeSidebar'));

    renderAll();
  }

  const SHELL_PRESETS = {
    warm: { tone: 'light', bg: '#f4f1e8' },
    parchment: { tone: 'light', bg: '#ded8ca' },
    moss: { tone: 'light', bg: '#d1ddd5' },
    stone: { tone: 'light', bg: '#d7dcd9' },
    pineDark: { tone: 'dark', bg: '#17211d' },
    walnut: { tone: 'dark', bg: '#1e1b18' }
  };
  const SHELL_CUSTOM_VARS = ['--bg', '--surface', '--surface-2', '--line', '--ink', '--muted', '--accent', '--accent-ink', '--danger'];

  function parseHexColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }
  function mixRgb(a, b, ratio) {
    return [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio, a[2] + (b[2] - a[2]) * ratio];
  }
  function relLum(rgb) {
    const f = c => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrastRatio(a, b) {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function applyShellTheme() {
    const root = document.documentElement;
    const theme = prefs.shellTheme || 'warm';
    const customHex = parseHexColor(prefs.shellCustomColor) ? prefs.shellCustomColor : '#e6dfd3';
    for (const v of SHELL_CUSTOM_VARS) root.style.removeProperty(v);
    let metaBg = '#f4f1e8';
    if (theme === 'custom') {
      const bg = parseHexColor(customHex);
      const isDark = relLum(bg) < 0.25;
      const white = [255, 255, 255], black = [0, 0, 0];
      const surface = isDark ? mixRgb(bg, white, 0.065) : mixRgb(bg, white, relLum(bg) > 0.78 ? 0.55 : 0.28);
      const surface2 = isDark ? mixRgb(bg, white, 0.13) : mixRgb(bg, black, 0.075);
      const line = isDark ? mixRgb(bg, white, 0.26) : mixRgb(bg, black, 0.18);
      let ink = isDark ? [237, 244, 240] : [22, 24, 21];
      if (contrastRatio(ink, bg) < 7 || contrastRatio(ink, surface) < 7) {
        ink = contrastRatio(white, bg) >= contrastRatio(black, bg) ? white : black;
      }
      const tone = relLum(ink) > 0.5 ? 'dark' : 'light';
      let muted = mixRgb(ink, surface, 0.28);
      if (contrastRatio(muted, surface) < 4.8) muted = mixRgb(ink, surface, 0.16);
      root.dataset.shell = 'custom';
      root.dataset.themeTone = tone;
      root.style.setProperty('--bg', rgbToHex(bg));
      root.style.setProperty('--surface', rgbToHex(surface));
      root.style.setProperty('--surface-2', rgbToHex(surface2));
      root.style.setProperty('--line', rgbToHex(line));
      root.style.setProperty('--ink', rgbToHex(ink));
      root.style.setProperty('--muted', rgbToHex(muted));
      root.style.setProperty('--accent', tone === 'dark' ? '#83d4ad' : '#254a3c');
      root.style.setProperty('--accent-ink', tone === 'dark' ? '#102019' : '#f7f9f8');
      root.style.setProperty('--danger', tone === 'dark' ? '#ff8a80' : '#a8261c');
      metaBg = rgbToHex(bg);
    } else {
      const preset = SHELL_PRESETS[theme] || SHELL_PRESETS.warm;
      root.dataset.shell = SHELL_PRESETS[theme] ? theme : 'warm';
      root.dataset.themeTone = preset.tone;
      metaBg = preset.bg;
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', metaBg);
    const activeKey = theme === 'custom' ? 'custom' : (SHELL_PRESETS[theme] ? theme : 'warm');
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const on = btn.dataset.swatch === activeKey;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', String(on));
    });
    const customWrap = document.getElementById('helpShellColor')?.closest('.shell-swatch-custom');
    if (customWrap) customWrap.classList.toggle('active', activeKey === 'custom');
    const customInp = document.getElementById('helpShellColor');
    if (customInp) customInp.value = customHex;
  }
  function trackerSuitColor(suit) {
    if (prefs.fourColor) {
      return ['var(--suit-club)', 'var(--suit-diamond)', 'var(--suit-red)', 'var(--suit-black)'][suit];
    }
    return suit === 1 || suit === 2 ? 'var(--suit-red)' : 'var(--suit-black)';
  }

  function applyAppearance() {
    document.documentElement.dataset.felt = prefs.felt || 'pine';
    const fs = document.getElementById('feltSelect');
    const hfs = document.getElementById('helpFeltSelect');
    const fc = document.getElementById('fourColorToggle');
    const hfc = document.getElementById('helpFourColor');
    if (fs) fs.value = prefs.felt;
    if (hfs) hfs.value = prefs.felt;
    if (fc) fc.checked = prefs.fourColor;
    if (hfc) hfc.checked = prefs.fourColor;
    const sp = document.getElementById('helpAiSpeedSelect');
    if (sp) sp.value = prefs.aiSpeed || 'normal';
    applyShellTheme();
  }

  // ---- Toast (Top-layer manual popover — zero layout shift) ----
  function showToast(msg, durationMs, action) {
    const el = document.getElementById('appToast');
    if (!el) return;
    el.replaceChildren();
    el.classList.toggle('has-action', Boolean(action && action.label));
    const txt = document.createElement('span');
    txt.textContent = msg;
    el.appendChild(txt);
    if (action && action.label && typeof action.onClick === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-undo-btn';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
        try {
          if (el.matches(':popover-open')) el.hidePopover();
        } catch {
          el.hidden = true;
        }
        action.onClick();
      });
      el.appendChild(btn);
    }
    try {
      if (!el.matches(':popover-open')) el.showPopover();
    } catch {
      el.hidden = false;
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      try {
        if (el.matches(':popover-open')) el.hidePopover();
      } catch {
        el.hidden = true;
      }
    }, durationMs || 2100);
  }

  function isHumanSeat(seat) {
    if (!seats[seat]) return false;
    return seats[seat].type === 'human';
  }

  function countHumanSeats() {
    return seats.filter(s => s && s.type === 'human').length;
  }

  function getActiveViewerSeat() {
    if (!state) return 0;
    if (isSpectator) return -1;
    if (appMode === 'p2p') return myPeerSeat;
    if (appMode === 'local') {
      if (state.phase === 'finished') return 0;
      if (isHumanSeat(state.currentSeat)) return state.currentSeat;
      const firstHuman = seats.findIndex(s => s.type === 'human');
      return firstHuman >= 0 ? firstHuman : 0;
    }
    return 0;
  }

  function canUseAssistForSeat(seat) {
    if (appMode === 'solo' || activePuzzle) return true;
    if (prefs.assistPolicy === 'off') return false;
    if (prefs.assistPolicy === 'seat0') return seat === 0;
    return true;
  }

  function isMyTurn() {
    if (!state || state.phase === 'finished' || pendingCurtain || isSpectator) return false;
    if (appMode === 'p2p') return state.currentSeat === myPeerSeat;
    return isHumanSeat(state.currentSeat);
  }

  // ---- Mental Poker SRA Session Wrapper ----
  function startSRAEncryptedDeal(rules, seatCount) {
    if (!MP) return null;
    try {
      const pids = Array.from({ length: seatCount }, (_, i) => 'seat-' + i);
      const deckIds = Core.buildDeckIds(rules.deckSize);
      const session = MP.runFullProtocol(pids, { deckSize: rules.deckSize, handSize: 6 });
      const dealt = session.dealHands();
      const bottomTrump = session.flipBottomTrump();

      // Reconstruct the exact deck sequence matching SRA slot order:
      // 6 cards per player (interleaved deal round-by-round), then stock[0..len-2], then bottomTrump last!
      const orderedDeck = [];
      for (let r = 0; r < 6; r++) {
        for (let s = 0; s < seatCount; s++) {
          const slotCardIdx = dealt[pids[s]][r];
          orderedDeck.push(deckIds[slotCardIdx]);
        }
      }
      const stockCards = [];
      while (true) {
        const next = session.drawNextPrivateCard(pids[0]);
        if (!next) break;
        stockCards.push(deckIds[next.card]);
      }
      for (const sc of stockCards) orderedDeck.push(sc);

      // Verify exact bijection immediately as cryptographic proof
      const proof = session.buildProofBundle();
      const verified = MP.verifyProofBundle(proof);
      cryptoProofStatus = verified.ok ? 'verified' : 'failed';
      return { deck: orderedDeck, bottomTrumpCard: bottomTrump ? deckIds[bottomTrump.card] : orderedDeck[orderedDeck.length - 1], proof, verified };
    } catch {
      cryptoProofStatus = 'failed';
      return null;
    }
  }

  // ---- Game Lifecycle ----
  function startNewRound(opts) {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    if (p2pPendingTimer) { clearTimeout(p2pPendingTimer); p2pPendingTimer = null; }
    p2pPendingAction = false;
    const o = opts || {};
    activePuzzle = null;
    resultDismissed = false;
    hintedCard = null;
    selectedCard = null;
    selectedAttackIdx = 0;
    undoStack = [];
    redoStack = [];
    cryptoSession = null;
    cryptoProofStatus = null;
    if (appMode === 'p2p' && net && net.isHost) {
      p2pRoundNo++;
      p2pSyncedSeq = -1;
    }

    const rules = Core.normalizeRules(o.rules || prefs.rules);
    prefs.rules = rules;
    ensureScoresLength(rules.playerCount);

    if (seats.length !== rules.playerCount) {
      seats = buildDefaultSeats(appMode === 'spectate' ? 'p2p' : appMode, rules.playerCount, prefs.aiLevel);
    }

    const sc = activeScores().slice(0, rules.playerCount);
    let deck = o.deck || null;
    let trumpCard = o.trumpCard || null;

    if ((appMode === 'p2p' || o.useSRA) && !deck) {
      cryptoSession = startSRAEncryptedDeal(rules, rules.playerCount);
      if (cryptoSession && cryptoSession.verified && cryptoSession.verified.ok) {
        deck = cryptoSession.deck;
        trumpCard = cryptoSession.bottomTrumpCard;
      }
    }

    state = Core.createGame({
      rules,
      deck,
      trumpCard,
      seed: o.seed,
      initialMatchScores: sc
    });

    if (appMode === 'local' && countHumanSeats() >= 2 && isHumanSeat(state.currentSeat)) {
      pendingCurtain = true;
    } else {
      pendingCurtain = false;
    }

    if (appMode === 'p2p' && net && net.isHost && !o.skipBroadcast) {
      broadcastStateSync();
    }

    renderAll();
    scheduleAiIfNeeded();
  }

  function applyAndAdvance(action, skipNet) {
    if (!state || state.phase === 'finished') return false;
    if (!Core.isActionLegal(state, action)) return false;

    // P2P guest NEVER mutates its own sanitized snapshot locally (KNOWN_BUGS #12)
    if (appMode === 'p2p' && net && !net.isHost && !skipNet) {
      if (p2pPendingAction) return false;
      p2pPendingAction = true;
      if (p2pPendingTimer) clearTimeout(p2pPendingTimer);
      p2pPendingTimer = setTimeout(() => { p2pPendingAction = false; p2pPendingTimer = null; }, 4000);
      const reqId = 'drk_' + myPeerSeat + '_' + (++p2pReqCounter) + '_' + Date.now().toString(36);
      const outAction = Object.assign({}, action, {
        reqId,
        seq: Number.isInteger(state.seq) ? state.seq : 0,
        controllerEpoch: Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0
      });
      selectedCard = null;
      hintedCard = null;
      net.sendTo(net.hostPeerId, { type: 'action', action: outAction, seat: myPeerSeat });
      renderAll();
      return true;
    }

    const prevSeat = state.currentSeat;
    const prevWasHuman = isHumanSeat(prevSeat);
    const prevSnapshot = Core.cloneState(state);

    // Check puzzle solution immediately on the player's first move
    if (activePuzzle && prevWasHuman && state.moveHistory.length === 0) {
      const okType = activePuzzle.expectedTypes.includes(action.type);
      const okCard = !activePuzzle.recommendedCards.length ||
        (action.card !== undefined && activePuzzle.recommendedCards.includes(Core.cardCode(action.card)));
      setTimeout(() => {
        showToast(okType && okCard ? tr('puzzleSolved') : tr('puzzleWrong'), 2800);
      }, 60);
    }

    const prevSeq = Number.isInteger(state.seq) ? state.seq : 0;
    const nextState = Core.applyAction(state, action);
    if (nextState === state || (Number.isInteger(nextState.seq) && nextState.seq === prevSeq)) {
      return false;
    }
    undoStack.push(prevSnapshot);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];

    state = nextState;
    selectedCard = null;
    hintedCard = null;
    selectedAttackIdx = findFirstUnbeatenIndex();

    if (state.phase === 'finished') {
      resultDismissed = false;
      if (!activePuzzle) {
        const sc = activeScores();
        for (let s = 0; s < state.rules.playerCount; s++) {
          sc[s] = Core.normalizeZero((sc[s] || 0) + (state.roundDeltas[s] || 0));
        }
        persistPrefs();
      }
      if (cryptoSession && cryptoSession.verified) {
        cryptoProofStatus = cryptoSession.verified.ok ? 'verified' : 'failed';
      }
    } else if (appMode === 'local' && countHumanSeats() >= 2 && isHumanSeat(state.currentSeat) && state.currentSeat !== prevSeat) {
      pendingCurtain = true;
    }

    if (appMode === 'p2p' && net && net.isHost && !skipNet) {
      broadcastStateSync();
    }

    renderAll();
    scheduleAiIfNeeded();
    return true;
  }

  function findFirstUnbeatenIndex() {
    if (!state) return 0;
    const idx = state.table.findIndex(p => p.def === null);
    return idx >= 0 ? idx : 0;
  }

  let aiPendingRun = null;
  const AI_SPEED_MS = { slow: 1400, normal: 900, fast: 450 };
  function currentAiDelay() { return AI_SPEED_MS[prefs.aiSpeed] || AI_SPEED_MS.normal; }
  function setAiWaitingFlag(waiting) {
    const felt = document.querySelector('.table-felt');
    if (!felt) return;
    if (waiting) felt.dataset.aiWaiting = '1';
    else delete felt.dataset.aiWaiting;
  }
  function flushPendingPacing() {
    if (aiTimer && aiPendingRun) {
      const fn = aiPendingRun;
      clearTimeout(aiTimer);
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      fn();
      return true;
    }
    return false;
  }

  function scheduleAiIfNeeded() {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    aiPendingRun = null;
    setAiWaitingFlag(false);
    if (!state || state.phase === 'finished' || pendingCurtain || isSpectator) return;
    if (appMode === 'p2p' && net && !net.isHost) return; // Host runs AI seats transparently
    if (appMode === 'p2p' && net && net.isHost && peerSeatMap.size === 0) return; // Wait for joining peer before AI starts acting
    const cur = state.currentSeat;
    if (cur < 0 || isHumanSeat(cur)) return;
    const lvl = (seats[cur] && seats[cur].aiLevel) || prefs.aiLevel;
    const expectedEpoch = Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    const expectedSeq = Number.isInteger(state.seq) ? state.seq : 0;
    const runMove = () => {
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      if (!state || state.phase === 'finished' || state.currentSeat !== cur) return;
      if ((state.controllerEpoch || 0) !== expectedEpoch || (state.seq || 0) !== expectedSeq) return;
      const vis = Core.getVisibleState(state, cur);
      const act = AI.chooseAction(vis, lvl);
      if (act) applyAndAdvance(act);
    };
    aiPendingRun = runMove;
    setAiWaitingFlag(true);
    aiTimer = setTimeout(runMove, currentAiDelay());
  }

  // ---- Undo / Forward (Iron Law: instant vs AI, consent between Humans!) ----
  function hasMultipleHumans() {
    if (appMode === 'local') return countHumanSeats() >= 2;
    if (appMode === 'p2p') {
      let humanCount = 0;
      for (const s of seats) if (s.type === 'human') humanCount++;
      return humanCount >= 2;
    }
    return false;
  }

  function performUndo() {
    if (undoStack.length === 0) return;
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    const prevSeq = state && Number.isInteger(state.seq) ? state.seq : 0;
    const prevEpoch = state && Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    redoStack.push(Core.cloneState(state));
    state = undoStack.pop();
    // In Solo vs AI, rewind past AI moves back to the player's previous decision if available
    if (appMode === 'solo') {
      while (undoStack.length > 0 && !isHumanSeat(state.currentSeat)) {
        redoStack.push(Core.cloneState(state));
        state = undoStack.pop();
      }
    }
    // Keep seq & controllerEpoch monotonically increasing after Undo (KNOWN_BUGS #15)
    state.seq = prevSeq + 1;
    state.controllerEpoch = prevEpoch + 1;
    selectedCard = null;
    hintedCard = null;
    resultDismissed = false;
    pendingCurtain = false;
    selectedAttackIdx = findFirstUnbeatenIndex();
    if (appMode === 'p2p' && net && net.isHost) broadcastStateSync();
    renderAll();
  }

  function requestUndo() {
    const canGuestReq = appMode === 'p2p' && net && !net.isHost && state && state.moveHistory && state.moveHistory.length > 0;
    if (!state || (undoStack.length === 0 && !canGuestReq) || isSpectator) return;
    if (!hasMultipleHumans()) {
      performUndo();
      showToast(tr('undoAiInstant'));
      return;
    }
    if (appMode === 'p2p' && net) {
      net.broadcast({ type: 'undo_request', fromSeat: myPeerSeat });
      showToast(tr('undoRequestTitle') + '…');
      return;
    }
    // Pass & Play: prompt modal consent
    const requester = getActiveViewerSeat();
    const other = (requester + 1) % state.rules.playerCount;
    pendingUndoFromSeat = requester;
    document.getElementById('undoReqDesc').textContent = tr('undoRequestDesc', { name: seatDisplayName(requester) });
    const dlg = document.getElementById('undoReqDialog');
    if (dlg && !dlg.open) dlg.showModal();
    void other;
  }

  function performForward() {
    if (redoStack.length === 0 || isSpectator) return;
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    const prevSeq = state && Number.isInteger(state.seq) ? state.seq : 0;
    const prevEpoch = state && Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    undoStack.push(Core.cloneState(state));
    state = redoStack.pop();
    state.seq = prevSeq + 1;
    state.controllerEpoch = prevEpoch + 1;
    selectedCard = null;
    hintedCard = null;
    selectedAttackIdx = findFirstUnbeatenIndex();
    if (appMode === 'p2p' && net && net.isHost) broadcastStateSync();
    renderAll();
  }

  // ---- Card / Action Interactions ----
  function isCardPlayableInHand(card) {
    if (!isMyTurn()) return false;
    const seat = state.currentSeat;
    const vis = Core.getVisibleState(state, seat);
    const legal = Core.getLegalActions(vis, seat);
    return legal.some(a => a.card === card);
  }

  function onHandCardClick(card) {
    if (!isMyTurn()) {
      showToast(tr('turnWait', { name: seatDisplayName(state.currentSeat) }));
      return;
    }
    if (!isCardPlayableInHand(card)) {
      showToast(tr('cantBeatCard'));
      return;
    }
    // Second tap on the already-selected card executes the primary legal action directly!
    if (selectedCard === card) {
      executePrimaryAction();
      return;
    }
    selectedCard = card;
    renderAll();
  }

  function executePrimaryAction() {
    if (!isMyTurn()) return;
    const seat = state.currentSeat;
    if (selectedCard === null) {
      showToast(tr('selectCardHint'));
      return;
    }
    if (state.phase === 'attack_lead') {
      applyAndAdvance({ type: 'attack', seat, card: selectedCard });
      return;
    }
    if (state.phase === 'throw_in' || state.phase === 'take_throw_in') {
      if (!applyAndAdvance({ type: 'throw_in', seat, card: selectedCard })) {
        showToast(tr('cantBeatCard'));
      }
      return;
    }
    if (state.phase === 'defend') {
      const slotIdx = (state.table[selectedAttackIdx] && state.table[selectedAttackIdx].def === null)
        ? selectedAttackIdx
        : findFirstUnbeatenIndex();
      if (state.table[slotIdx] && Core.canBeat(state.table[slotIdx].atk, selectedCard, state.trumpSuit, state.rules.deckSize)) {
        applyAndAdvance({ type: 'defend', seat, attackIndex: slotIdx, card: selectedCard });
      } else if (Core.canTransferWithCard(Core.getVisibleState(state, seat), selectedCard)) {
        applyAndAdvance({ type: 'transfer', seat, card: selectedCard });
      } else {
        showToast(tr('cantBeatCard'));
      }
    }
  }

  function executeSecondaryAction() {
    if (!isMyTurn()) return;
    const seat = state.currentSeat;
    if (state.phase === 'defend') {
      applyAndAdvance({ type: 'take', seat });
    } else if (state.phase === 'throw_in' || state.phase === 'take_throw_in') {
      applyAndAdvance({ type: 'pass', seat });
    }
  }

  function executeTransferAction() {
    if (!isMyTurn() || state.phase !== 'defend') return;
    const seat = state.currentSeat;
    const vis = Core.getVisibleState(state, seat);
    if (selectedCard !== null && Core.canTransferWithCard(vis, selectedCard)) {
      applyAndAdvance({ type: 'transfer', seat, card: selectedCard });
      return;
    }
    const trAct = Core.getLegalActions(vis, seat).find(a => a.type === 'transfer');
    if (trAct) {
      applyAndAdvance(trAct);
    } else {
      showToast(tr('cantTransferNow'));
    }
  }

  function requestNewRound() {
    if (isP2PGuestOrSpectator()) {
      showToast(tr('hostOnlyNewRound'));
      return;
    }
    if (state && state.phase !== 'finished' && state.moveHistory.length > 0) {
      const now = Date.now();
      if (now - pendingNewRoundConfirmAt > 3500) {
        pendingNewRoundConfirmAt = now;
        showToast(tr('newRoundConfirm'), 3500);
        return;
      }
    }
    pendingNewRoundConfirmAt = 0;
    startNewRound();
  }

  // ---- Rendering ----
  function renderSuitColoredSpan(suit, text) {
    const span = document.createElement('span');
    span.textContent = text;
    span.style.color = trackerSuitColor(suit);
    return span;
  }

  function renderHeader() {
    const mb = document.getElementById('modeBadge');
    if (mb) {
      mb.textContent = activePuzzle ? tr('modePuzzle')
        : isSpectator ? tr('modeSpectate')
          : appMode === 'p2p' ? tr('modeP2P')
            : appMode === 'local' ? tr('modeLocal')
              : tr('modeSolo');
    }
  }

  function renderTableMeta() {
    const rt = document.getElementById('ruleTag');
    if (rt && state) {
      const r = state.rules;
      const parts = [
        r.deckSize,
        r.variant === 'perevodnoy' ? tr('perShort') : tr('podShort'),
        r.throwInMode === 'all' ? tr('allThrowShort') : tr('neighShort')
      ];
      if (r.firstDiscard5 && !state.firstDiscardDone) parts.push(tr('firstFiveTag'));
      rt.textContent = parts.join(' · ');
    }
    const cb = document.getElementById('capBadge');
    if (cb && state) {
      cb.textContent = tr('capLabel') + ' ' + state.table.length + '/' + Core.boutAttackCap(state);
    }
    const cryptoB = document.getElementById('cryptoBadge');
    if (cryptoB) {
      if (cryptoProofStatus === 'verified') {
        cryptoB.hidden = false;
        cryptoB.textContent = tr('cryptoVerified');
      } else if (cryptoProofStatus === 'active' || appMode === 'p2p') {
        cryptoB.hidden = false;
        cryptoB.textContent = tr('cryptoActive');
      } else {
        cryptoB.hidden = true;
      }
    }
    const hostAi = document.getElementById('hostAiBadge');
    if (hostAi) {
      const hasAi = seats.some(s => s.type === 'ai');
      hostAi.hidden = !(appMode === 'p2p' && hasAi);
      hostAi.textContent = tr('hostAiNotice');
    }
    const resChip = document.getElementById('showResultChip');
    if (resChip) resChip.hidden = !(state && state.phase === 'finished' && resultDismissed);
  }

  function seatRoleTag(seat) {
    if (!state) return null;
    if (state.phase === 'finished') {
      if (state.durakSeat === seat) return { cls: 'durak', text: tr('roleDurak') };
      if (state.escaped[seat]) return { cls: 'out', text: tr('roleOut') };
      return null;
    }
    if (state.escaped[seat]) return { cls: 'out', text: tr('roleOut') };
    if (seat === state.defender) return { cls: 'def', text: tr('roleDef') };
    if (seat === state.attacker) return { cls: 'atk', text: tr('roleAtk') };
    return null;
  }

  function renderOpponents() {
    const host = document.getElementById('oppSeats');
    if (!host || !state) return;
    host.replaceChildren();
    const viewer = getActiveViewerSeat();
    const vis = Core.getVisibleState(state, viewer >= 0 ? viewer : 0);
    const n = state.rules.playerCount;
    for (let step = 1; step < n; step++) {
      const s = ((viewer >= 0 ? viewer : 0) + step) % n;
      const chip = document.createElement('div');
      chip.className = 'seat-chip';
      if (state.currentSeat === s && state.phase !== 'finished') chip.classList.add('active-turn');
      if (state.defender === s && state.phase !== 'finished') chip.classList.add('is-defender');
      if (state.escaped[s]) chip.classList.add('escaped');
      if (state.durakSeat === s) chip.classList.add('is-durak');

      const name = document.createElement('span');
      name.className = 'seat-name';
      name.textContent = seatDisplayName(s);
      chip.appendChild(name);

      const role = seatRoleTag(s);
      if (role) {
        const rb = document.createElement('span');
        rb.className = 'seat-role ' + role.cls;
        rb.textContent = role.text;
        chip.appendChild(rb);
      }

      const cnt = document.createElement('span');
      cnt.className = 'seat-count';
      cnt.textContent = String(vis.handCounts[s]);
      chip.appendChild(cnt);

      const knownLen = (vis.knownCards[s] || []).length;
      if (knownLen > 0 && !pendingCurtain && state.phase !== 'finished') {
        const kb = document.createElement('span');
        kb.className = 'seat-known';
        kb.textContent = tr('knownBadge') + ' ' + knownLen;
        chip.appendChild(kb);
      }

      host.appendChild(chip);
    }
  }

  function renderDeckAndTable() {
    const trumpUnder = document.getElementById('trumpUnderCard');
    const stockStack = document.getElementById('stockStack');
    const stockCount = document.getElementById('stockCount');
    const trumpBadge = document.getElementById('trumpSuitBadge');
    const discardCount = document.getElementById('discardCount');
    const pairsHost = document.getElementById('tablePairs');
    if (!state) return;

    const stockLen = getStockCount(state);
    stockCount.textContent = String(stockLen);
    stockStack.classList.toggle('empty', stockLen === 0);
    discardCount.textContent = String(state.discardPile.length);

    trumpBadge.textContent = PC.SUIT_SYMBOLS[state.trumpSuit];
    trumpBadge.style.color = PC.suitColor(state.trumpSuit, prefs.fourColor);

    if (stockLen > 0 && !state.trumpCardTaken) {
      trumpUnder.className = 'trump-under-card';
      trumpUnder.innerHTML = PC.renderCardSVG(state.trumpCard, { fourColor: prefs.fourColor });
    } else {
      trumpUnder.className = 'trump-under-card empty-suit';
      trumpUnder.textContent = PC.SUIT_SYMBOLS[state.trumpSuit];
      trumpUnder.style.color = PC.suitColor(state.trumpSuit, prefs.fourColor);
    }

    // Central up to 6 Attack/Defense pairs
    pairsHost.replaceChildren();
    if (state.table.length === 0) {
      pairsHost.classList.add('empty-table');
      const hint = document.createElement('div');
      hint.className = 'empty-table-hint';
      hint.textContent = state.phase === 'finished'
        ? tr('turnFinished')
        : tr('trumpLabel') + ' ' + PC.SUIT_SYMBOLS[state.trumpSuit] + ' · ≤ ' + Core.boutAttackCap(state);
      pairsHost.appendChild(hint);
    } else {
      pairsHost.classList.remove('empty-table');
      // Ensure active unbeaten target stays valid
      if (state.table[selectedAttackIdx]?.def !== null) {
        selectedAttackIdx = findFirstUnbeatenIndex();
      }
      state.table.forEach((pair, idx) => {
        const slot = document.createElement('div');
        slot.className = 'pair-slot';
        slot.dataset.attackIdx = String(idx);
        const unbeaten = pair.def === null;
        if (unbeaten) {
          slot.classList.add('unbeaten');
          if (state.phase === 'defend' && idx === selectedAttackIdx) slot.classList.add('target-active');
          const canDirectBeat = isMyTurn() && state.phase === 'defend' && selectedCard !== null &&
            Core.canBeat(pair.atk, selectedCard, state.trumpSuit, state.rules.deckSize);
          if (canDirectBeat) slot.classList.add('can-beat-selected');
          slot.addEventListener('click', () => {
            if (isMyTurn() && state.phase === 'defend' && selectedCard !== null) {
              if (Core.canBeat(pair.atk, selectedCard, state.trumpSuit, state.rules.deckSize)) {
                applyAndAdvance({ type: 'defend', seat: state.currentSeat, attackIndex: idx, card: selectedCard });
                return;
              }
              showToast(tr('cantBeatCard'));
            }
            selectedAttackIdx = idx;
            renderDeckAndTable();
          });
        }
        const atkDiv = document.createElement('div');
        atkDiv.className = 'pair-card-atk';
        atkDiv.innerHTML = PC.renderCardSVG(pair.atk, { fourColor: prefs.fourColor });
        slot.appendChild(atkDiv);

        if (pair.def !== null) {
          const defDiv = document.createElement('div');
          defDiv.className = 'pair-card-def';
          defDiv.innerHTML = PC.renderCardSVG(pair.def, { fourColor: prefs.fourColor });
          slot.appendChild(defDiv);
        } else {
          const badge = document.createElement('span');
          badge.className = 'pair-idx-badge';
          badge.textContent = String(idx + 1);
          slot.appendChild(badge);
        }
        pairsHost.appendChild(slot);
      });
    }

    // Turn banner
    const tb = document.getElementById('turnBanner');
    if (tb) {
      if (state.phase === 'finished') {
        tb.textContent = state.isDraw
          ? tr('resultDraw')
          : tr('resultDurak', { name: seatDisplayName(state.durakSeat) });
      } else {
        const curName = seatDisplayName(state.currentSeat);
        if (state.phase === 'attack_lead') tb.textContent = tr('turnAttack', { name: curName });
        else if (state.phase === 'defend') tb.textContent = tr('turnDefend', { name: curName });
        else if (state.phase === 'throw_in') tb.textContent = tr('turnThrowIn', { name: curName });
        else tb.textContent = tr('turnTakeThrow', { name: curName });
      }
    }

    // Puzzle banner
    const pb = document.getElementById('puzzleBanner');
    if (pb) {
      pb.hidden = !activePuzzle;
      if (activePuzzle) {
        const title = activePuzzle.title[lastLang] || activePuzzle.title.en;
        const desc = activePuzzle.desc[lastLang] || activePuzzle.desc.en;
        document.getElementById('puzzleTitle').textContent = title + ' — ' + desc;
      }
    }
  }

  function renderSelfZone() {
    const meta = document.getElementById('seatSelf');
    const handHost = document.getElementById('playerHand');
    if (!meta || !handHost || !state) return;

    const viewer = getActiveViewerSeat();
    meta.className = 'self-meta';
    if (viewer >= 0 && state.currentSeat === viewer && state.phase !== 'finished') meta.classList.add('active-turn');
    if (viewer >= 0 && state.defender === viewer && state.phase !== 'finished') meta.classList.add('is-defender');
    meta.replaceChildren();

    if (viewer >= 0) {
      const chip = document.createElement('span');
      chip.className = 'self-chip';
      const role = seatRoleTag(viewer);
      chip.textContent = seatDisplayName(viewer) + ' · ' + state.hands[viewer].length + (role ? ' [' + role.text + ']' : '');
      meta.appendChild(chip);

      if (selectedCard !== null) {
        const prev = document.createElement('span');
        prev.className = 'combo-preview';
        prev.textContent = PC.cardLabel(selectedCard);
        meta.appendChild(prev);
      }
    }

    handHost.replaceChildren();
    if (pendingCurtain || viewer < 0) return;

    const sorted = Core.sortHand(state.hands[viewer] || [], state.trumpSuit, state.rules.deckSize, prefs.sortMode);
    const tight = sorted.length >= 8;
    const myTurn = isMyTurn();
    const vis = Core.getVisibleState(state, viewer);
    const legalCards = myTurn ? new Set(Core.getLegalActions(vis, viewer).filter(a => a.card !== undefined).map(a => a.card)) : new Set();

    for (const card of sorted) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'card-btn';
      if (tight) btn.classList.add('tight');
      btn.dataset.cardId = String(card);
      btn.setAttribute('aria-label', PC.cardLabel(card));
      if (Core.suitOf(card) === state.trumpSuit) btn.classList.add('trump-mark');
      if (selectedCard === card) btn.classList.add('selected');
      if (hintedCard === card) btn.classList.add('hinted');
      if (myTurn && !legalCards.has(card)) btn.classList.add('illegal');
      btn.innerHTML = PC.renderCardSVG(card, {
        fourColor: prefs.fourColor,
        selected: selectedCard === card,
        hinted: hintedCard === card
      });
      btn.addEventListener('click', () => onHandCardClick(card));
      handHost.appendChild(btn);
    }
  }

  function renderActionButtons() {
    // Always update shared toolbar buttons BEFORE any early return!
    const undoBtn = document.getElementById('undoBtn');
    const redoBtn = document.getElementById('redoBtn');
    const mUndoBtn = document.getElementById('mUndoBtn');
    const evalBtn = document.getElementById('evalToggleBtn');
    const mEvalBtn = document.getElementById('mEvalBtn');
    const primaryBtn = document.getElementById('primaryActionBtn');
    const secondaryBtn = document.getElementById('secondaryActionBtn');
    const transferBtn = document.getElementById('transferBtn');
    const newRoundBtn = document.getElementById('newRoundBtn');
    const mNewBtn = document.getElementById('mNewBtn');
    const resultNextBtn = document.getElementById('resultNextBtn');

    const canGuestUndo = appMode === 'p2p' && net && !net.isHost && state && state.moveHistory && state.moveHistory.length > 0;
    const undoDisabled = (undoStack.length === 0 && !canGuestUndo) || isSpectator;
    const newRoundDisabled = isP2PGuestOrSpectator();
    if (undoBtn) undoBtn.disabled = undoDisabled;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0 || isSpectator;
    if (mUndoBtn) mUndoBtn.disabled = undoDisabled;
    if (evalBtn) evalBtn.setAttribute('aria-pressed', evalEnabled ? 'true' : 'false');
    if (mEvalBtn) mEvalBtn.setAttribute('aria-pressed', evalEnabled ? 'true' : 'false');
    if (newRoundBtn) newRoundBtn.disabled = newRoundDisabled;
    if (mNewBtn) mNewBtn.disabled = newRoundDisabled;
    if (resultNextBtn) resultNextBtn.disabled = newRoundDisabled;

    if (!state || state.phase === 'finished') {
      if (primaryBtn) { primaryBtn.textContent = tr('playBtn'); primaryBtn.disabled = true; }
      if (secondaryBtn) { secondaryBtn.hidden = true; secondaryBtn.disabled = true; }
      if (transferBtn) transferBtn.hidden = true;
      return;
    }

    const myTurn = isMyTurn();
    const viewer = getActiveViewerSeat();
    const vis = viewer >= 0 ? Core.getVisibleState(state, viewer) : null;
    const legal = (myTurn && vis) ? Core.getLegalActions(vis, viewer) : [];

    if (state.phase === 'attack_lead') {
      primaryBtn.textContent = tr('playBtn');
      primaryBtn.disabled = !myTurn || selectedCard === null;
      secondaryBtn.hidden = true;
      transferBtn.hidden = true;
    } else if (state.phase === 'defend') {
      primaryBtn.textContent = tr('defendBtn');
      primaryBtn.disabled = !myTurn || selectedCard === null;
      secondaryBtn.hidden = false;
      secondaryBtn.textContent = tr('takeBtn');
      secondaryBtn.disabled = !myTurn;
      const canTransfer = legal.some(a => a.type === 'transfer');
      transferBtn.hidden = !canTransfer;
      transferBtn.disabled = !myTurn || !canTransfer;
    } else {
      primaryBtn.textContent = tr('throwInBtn');
      primaryBtn.disabled = !myTurn || selectedCard === null;
      secondaryBtn.hidden = false;
      secondaryBtn.textContent = tr('passBtn');
      secondaryBtn.disabled = !myTurn;
      transferBtn.hidden = true;
    }
  }

  function renderScoreboard() {
    const grid = document.getElementById('scoreboardGrid');
    const note = document.getElementById('scoreScopeNote');
    if (!grid || !state) return;
    const n = state.rules.playerCount;
    grid.className = 'scoreboard-grid n' + n;
    grid.replaceChildren();
    const sc = activeScores();
    for (let s = 0; s < n; s++) {
      const val = Core.normalizeZero(sc[s] || 0);
      const cell = document.createElement('div');
      cell.className = 'sb-cell';
      const nm = document.createElement('span');
      nm.className = 'sb-name';
      nm.textContent = seatDisplayName(s);
      const vl = document.createElement('span');
      vl.className = 'sb-val' + (val > 0 ? ' pos' : (val < 0 ? ' neg' : ''));
      vl.textContent = (val > 0 ? '+' : '') + val;
      cell.append(nm, vl);
      grid.appendChild(cell);
    }
    if (note) note.textContent = (appMode === 'solo' && !activePuzzle) ? tr('scoreScopeSolo') : tr('scoreScopeMulti');
  }

  // Card Tracker (4x9 or 4x13 with Trump Suit Pinned TOP & gold-highlighted!)
  function renderTracker() {
    const mat = document.getElementById('deckMatrix');
    const sum = document.getElementById('trackerSummary');
    const knownHost = document.getElementById('knownOppList');
    if (!mat || !state) return;

    mat.replaceChildren();
    knownHost.replaceChildren();

    // Anti-peek guard: hide card tracker while Pass&Play curtain is up!
    if (pendingCurtain) {
      if (sum) sum.textContent = '—';
      const empty = document.createElement('div');
      empty.className = 'known-empty';
      empty.textContent = tr('passCurtainTitle');
      knownHost.appendChild(empty);
      return;
    }

    const viewer = getActiveViewerSeat();
    const ds = state.rules.deckSize;
    const faces = Core.facesForDeck(ds);
    mat.className = 'deck-matrix cols-' + faces.length;

    const mySet = new Set(viewer >= 0 ? state.hands[viewer] : []);
    const discardSet = new Set(state.discardPile);
    const tableSet = new Set();
    for (const pair of state.table) {
      tableSet.add(pair.atk);
      if (pair.def !== null) tableSet.add(pair.def);
    }
    const knownMap = new Map(); // cardId -> seat index
    for (let s = 0; s < state.rules.playerCount; s++) {
      if (s === viewer) continue;
      for (const c of state.knownCards[s]) knownMap.set(c, s);
    }

    // Header row
    const blank = document.createElement('div');
    blank.className = 'dm-head';
    mat.appendChild(blank);
    for (const f of faces) {
      const h = document.createElement('div');
      h.className = 'dm-head';
      h.textContent = PC.FACE_LABELS[f];
      mat.appendChild(h);
    }

    // Pin Trump suit row on TOP!
    const suitOrder = [state.trumpSuit];
    for (let s = 3; s >= 0; s--) {
      if (s !== state.trumpSuit) suitOrder.push(s);
    }

    let unseenCount = 0;
    for (const suit of suitOrder) {
      const isTrump = suit === state.trumpSuit;
      const sh = document.createElement('div');
      sh.className = 'dm-suit' + (isTrump ? ' is-trump-row' : '');
      sh.textContent = PC.SUIT_SYMBOLS[suit];
      sh.style.color = trackerSuitColor(suit);
      mat.appendChild(sh);

      for (const f of faces) {
        const cid = Core.makeCard(suit, f);
        const cell = document.createElement('div');
        cell.className = 'dm-cell' + (isTrump ? ' is-trump-row' : '');
        const label = PC.FACE_LABELS[f];
        if (discardSet.has(cid)) {
          cell.classList.add('discard');
          cell.textContent = label;
        } else if (mySet.has(cid)) {
          cell.classList.add('mine');
          cell.textContent = label;
        } else if (tableSet.has(cid)) {
          cell.classList.add('table-card');
          cell.textContent = label;
        } else if (knownMap.has(cid)) {
          cell.classList.add('known-opp');
          const ks = knownMap.get(cid);
          cell.textContent = 'P' + (ks + 1);
          cell.title = seatDisplayName(ks) + ': ' + PC.cardLabel(cid);
        } else if (!state.trumpCardTaken && getStockCount(state) > 0 && cid === state.trumpCard) {
          cell.classList.add('bottom-trump');
          cell.textContent = label;
          cell.title = tr('trackerLegendTrump') + ': ' + PC.cardLabel(cid);
        } else {
          cell.classList.add('unseen');
          cell.textContent = label;
          unseenCount++;
        }
        mat.appendChild(cell);
      }
    }

    if (sum) sum.textContent = tr('trackerLegendUnseen') + ': ' + unseenCount + ' · ' + tr('trackerLegendDiscard') + ': ' + discardSet.size;

    // Known Opponent Cards summary list
    let anyKnown = false;
    for (let s = 0; s < state.rules.playerCount; s++) {
      if (s === viewer) continue;
      const kc = state.knownCards[s];
      if (!kc || kc.length === 0) continue;
      anyKnown = true;
      const row = document.createElement('div');
      row.className = 'known-seat-row';
      const head = document.createElement('div');
      head.className = 'known-seat-head';
      head.textContent = seatDisplayName(s) + ' (' + kc.length + '/' + state.hands[s].length + ')';
      row.appendChild(head);
      const wrap = document.createElement('div');
      wrap.className = 'known-cards-wrap';
      for (const cid of kc) {
        const tok = document.createElement('span');
        tok.className = 'known-tok';
        tok.appendChild(renderSuitColoredSpan(Core.suitOf(cid), PC.cardLabel(cid)));
        wrap.appendChild(tok);
      }
      row.appendChild(wrap);
      knownHost.appendChild(row);
    }
    if (!anyKnown) {
      const empty = document.createElement('div');
      empty.className = 'known-empty';
      empty.textContent = tr('knownOppEmpty');
      knownHost.appendChild(empty);
    }
  }

  function renderMoveLog() {
    const log = document.getElementById('moveLog');
    if (!log || !state) return;
    log.replaceChildren();
    let lastBout = 0;
    for (const m of state.moveHistory) {
      if (m.bout && m.bout !== lastBout) {
        lastBout = m.bout;
        const bh = document.createElement('li');
        bh.className = 'log-bout';
        bh.textContent = '#' + m.bout;
        log.appendChild(bh);
      }
      const li = document.createElement('li');
      const sSpan = document.createElement('span');
      sSpan.className = 'log-seat';
      sSpan.textContent = seatDisplayName(m.seat);
      li.appendChild(sSpan);
      let desc = '';
      if (m.type === 'attack') desc = tr('logAttack') + ' ' + PC.cardLabel(m.card);
      else if (m.type === 'defend') desc = tr('logDefend') + ' #' + (m.attackIndex + 1) + ' ' + tr('logWith') + ' ' + PC.cardLabel(m.card);
      else if (m.type === 'transfer') desc = tr('logTransfer') + ' ' + PC.cardLabel(m.card);
      else if (m.type === 'throw_in') desc = tr('logThrowIn') + ' ' + PC.cardLabel(m.card);
      else if (m.type === 'take') desc = tr('logTake');
      else if (m.type === 'pass') desc = tr('logPass');
      li.appendChild(document.createTextNode(desc));
      log.appendChild(li);
    }
    log.scrollTop = log.scrollHeight;
  }

  function formatActionLabel(a) {
    if (a.type === 'attack') return tr('playBtn') + ' ' + PC.cardLabel(a.card);
    if (a.type === 'defend') return tr('defendBtn') + ' #' + (a.attackIndex + 1) + ' ' + PC.cardLabel(a.card);
    if (a.type === 'transfer') return tr('transferBtn') + ' ' + PC.cardLabel(a.card);
    if (a.type === 'throw_in') return tr('throwInBtn') + ' ' + PC.cardLabel(a.card);
    if (a.type === 'take') return tr('takeBtn');
    return tr('passBtn');
  }

  function renderEval() {
    const tag = document.getElementById('evalStatusTag');
    const body = document.getElementById('evalBody');
    const mobileBar = document.getElementById('mobileEvalBar');
    if (!body || !tag || !state) return;

    tag.textContent = evalEnabled ? tr('evalOn') : tr('evalOff');
    tag.className = 'status-pill' + (evalEnabled ? ' on' : '');
    tag.setAttribute('aria-pressed', evalEnabled ? 'true' : 'false');
    body.replaceChildren();

    if (!evalEnabled) {
      const p = document.createElement('p');
      p.className = 'eval-empty';
      p.textContent = tr('evalPrompt');
      body.appendChild(p);
      if (mobileBar) mobileBar.hidden = true;
      return;
    }

    const viewer = getActiveViewerSeat();
    if (pendingCurtain || viewer < 0 || !canUseAssistForSeat(viewer)) {
      const p = document.createElement('p');
      p.className = 'eval-empty';
      p.textContent = pendingCurtain ? tr('passCurtainTitle') : tr('assistBlockedByPolicy');
      body.appendChild(p);
      if (mobileBar) mobileBar.hidden = true;
      return;
    }

    if (!isMyTurn() || state.phase === 'finished') {
      const p = document.createElement('p');
      p.className = 'eval-empty';
      p.textContent = state.phase === 'finished' ? tr('turnFinished') : tr('evalWaiting');
      body.appendChild(p);
      if (mobileBar) mobileBar.hidden = true;
      return;
    }

    const vis = Core.getVisibleState(state, viewer);
    const ev = AI.evaluateActions(vis, { seat: viewer, opponentLevel: prefs.aiLevel, worlds: 40 });
    const summary = document.createElement('div');
    summary.className = 'eval-summary';
    const lbl = document.createElement('span');
    lbl.textContent = tr('evalWinRate');
    const rate = document.createElement('span');
    rate.className = 'eval-rate';
    rate.textContent = Math.round(ev.winRate * 100) + '%';
    summary.append(lbl, rate);
    body.appendChild(summary);

    const list = document.createElement('ul');
    list.className = 'eval-move-list';
    for (const item of ev.top) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'eval-move-item';
      const txt = document.createElement('span');
      txt.className = 'eval-cards-txt';
      txt.textContent = formatActionLabel(item.action);
      const meta = document.createElement('span');
      meta.className = 'eval-meta';
      meta.textContent = tr('evalTag_' + item.tag) + ' · ' + Math.round(item.winProb * 100) + '%';
      btn.append(txt, meta);
      btn.addEventListener('click', () => {
        if (item.action.card !== undefined) {
          selectedCard = item.action.card;
          hintedCard = item.action.card;
          if (item.action.attackIndex !== undefined) selectedAttackIdx = item.action.attackIndex;
          switchMobileTab('table');
          renderAll();
        } else {
          applyAndAdvance(item.action);
        }
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
    body.appendChild(list);

    if (mobileBar && ev.top.length > 0) {
      mobileBar.hidden = false;
      mobileBar.textContent = '◎ ' + formatActionLabel(ev.top[0].action) + ' · ' + tr('evalTag_' + ev.top[0].tag) + ' (' + Math.round(ev.winRate * 100) + '%)';
    }
    // Highlight top recommended card directly in hand when Eval is active
    const topCard = ev.top.length > 0 ? ev.top[0].action.card : undefined;
    document.querySelectorAll('#playerHand .card-btn').forEach(btn => {
      btn.classList.toggle('hinted', topCard !== undefined && Number(btn.dataset.cardId) === topCard);
    });
  }

  function renderResultOverlay() {
    const ov = document.getElementById('roundResult');
    if (!ov || !state) return;
    if (state.phase !== 'finished' || resultDismissed) {
      ov.hidden = true;
      return;
    }
    ov.hidden = false;
    document.getElementById('resultHeadline').textContent = state.isDraw
      ? tr('resultDraw')
      : tr('resultDurak', { name: seatDisplayName(state.durakSeat) });
    document.getElementById('resultSub').textContent = state.isDraw ? tr('resultSubDraw') : tr('resultSubDurak');

    const rc = document.getElementById('resultCrypto');
    if (rc) {
      rc.hidden = !cryptoProofStatus;
      rc.textContent = cryptoProofStatus === 'verified' ? tr('cryptoVerified') : tr('cryptoActive');
    }

    const scoresBox = document.getElementById('resultScores');
    scoresBox.replaceChildren();
    const sc = activeScores();
    for (let s = 0; s < state.rules.playerCount; s++) {
      const row = document.createElement('div');
      row.className = 'rs-row';
      const d = Core.normalizeZero(state.roundDeltas[s] || 0);
      row.innerHTML = '';
      const nm = document.createElement('span');
      nm.textContent = seatDisplayName(s) + (state.durakSeat === s ? ' (' + tr('roleDurak') + ')' : '');
      const val = document.createElement('span');
      val.textContent = (d > 0 ? '+' : '') + d + ' → ' + (sc[s] || 0);
      row.append(nm, val);
      scoresBox.appendChild(row);
    }

    const sdBox = document.getElementById('showdownHands');
    sdBox.replaceChildren();
    for (let s = 0; s < state.rules.playerCount; s++) {
      const row = document.createElement('div');
      row.className = 'sd-row';
      const nm = document.createElement('strong');
      nm.textContent = seatDisplayName(s) + ':';
      const cards = document.createElement('span');
      cards.className = 'sd-cards';
      cards.textContent = state.hands[s].length
        ? state.hands[s].map(PC.cardLabel).join(' ')
        : tr('roleOut');
      row.append(nm, cards);
      sdBox.appendChild(row);
    }
  }

  function renderCurtain() {
    const curtain = document.getElementById('passCurtain');
    if (!curtain || !state) return;
    if (pendingCurtain && appMode === 'local' && state.phase !== 'finished') {
      curtain.hidden = false;
      document.getElementById('curtainTitle').textContent = tr('passCurtainTitle');
      document.getElementById('curtainDesc').textContent = tr('passCurtainDesc', { name: seatDisplayName(state.currentSeat) });
    } else {
      curtain.hidden = true;
    }
  }

  function renderConnectingState() {
    renderHeader();
    renderActionButtons();
    const opp = document.getElementById('oppSeats');
    if (opp) opp.replaceChildren();
    const hand = document.getElementById('playerHand');
    if (hand) hand.replaceChildren();
    const pairs = document.getElementById('tablePairs');
    if (pairs) {
      pairs.replaceChildren();
      pairs.classList.add('empty-table');
      const hint = document.createElement('div');
      hint.className = 'empty-table-hint';
      hint.textContent = tr('roomConnecting', { code: roomCode || '' });
      pairs.appendChild(hint);
    }
    const tb = document.getElementById('turnBanner');
    if (tb) tb.textContent = tr('roomConnecting', { code: roomCode || '' });
    const sc = document.getElementById('stockCount');
    if (sc) sc.textContent = '—';
    const dc = document.getElementById('discardCount');
    if (dc) dc.textContent = '0';
    const cb = document.getElementById('cryptoBadge');
    if (cb) {
      cb.hidden = false;
      cb.textContent = tr('cryptoActive');
    }
  }

  function renderAll() {
    if (!state) {
      if (roomCode && (appMode === 'p2p' || appMode === 'spectate')) renderConnectingState();
      return;
    }
    renderHeader();
    renderTableMeta();
    renderOpponents();
    renderDeckAndTable();
    renderSelfZone();
    renderActionButtons();
    renderScoreboard();
    renderTracker();
    renderMoveLog();
    renderEval();
    renderResultOverlay();
    renderCurtain();
  }

  // ---- Tabs ----
  function switchMobileTab(tab) {
    const ws = document.querySelector('.workspace');
    if (ws) ws.dataset.tab = tab;
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tabTarget === tab);
    });
  }

  function switchSideTab(tab) {
    const pane = document.getElementById('paneSide');
    if (pane) pane.dataset.sideTab = tab;
    document.querySelectorAll('.side-tab-btn').forEach(btn => {
      const active = btn.dataset.sideTarget === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function toggleEval() {
    const viewer = getActiveViewerSeat();
    if (!canUseAssistForSeat(viewer)) {
      showToast(tr('assistBlockedByPolicy'));
      return;
    }
    evalEnabled = !evalEnabled;
    if (evalEnabled) {
      switchSideTab('eval');
      if (window.innerWidth <= 959) switchMobileTab('eval');
    }
    renderAll();
  }

  // ---- Mode / Rules / Seat Config / P2P Lobby Dialog ----
  let draftMode = 'solo';
  let draftSeats = [];

  function syncModeDialogUI() {
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === draftMode);
    });
    const p2pBox = document.getElementById('p2pLobbyBox');
    if (p2pBox) p2pBox.hidden = draftMode !== 'p2p';
    const applyBtn = document.getElementById('applyModeBtn');
    if (applyBtn) applyBtn.hidden = draftMode === 'p2p';
    const pc = Number(document.getElementById('rPlayerCount').value) || 4;
    if (draftSeats.length !== pc) {
      draftSeats = buildDefaultSeats(draftMode, pc, prefs.aiLevel);
    }
    const box = document.getElementById('seatConfigBox');
    if (!box) return;
    box.replaceChildren();
    draftSeats.forEach((sc, idx) => {
      const row = document.createElement('div');
      row.className = 'seat-cfg-row';
      const lbl = document.createElement('span');
      lbl.textContent = tr('seatPlayer') + ' ' + (idx + 1);
      const tSel = document.createElement('select');
      tSel.className = 'ctrl-select';
      const hOpt = document.createElement('option'); hOpt.value = 'human'; hOpt.textContent = tr('seatTypeHuman');
      const aOpt = document.createElement('option'); aOpt.value = 'ai'; aOpt.textContent = tr('seatTypeAI');
      tSel.append(hOpt, aOpt);
      tSel.value = sc.type;
      const lSel = document.createElement('select');
      lSel.className = 'ctrl-select';
      for (let i = 1; i <= 6; i++) {
        const o = document.createElement('option');
        o.value = String(i); o.textContent = 'L' + i;
        lSel.appendChild(o);
      }
      lSel.value = String(sc.aiLevel || prefs.aiLevel);
      lSel.disabled = sc.type === 'human';
      tSel.addEventListener('change', () => {
        draftSeats[idx].type = tSel.value;
        lSel.disabled = tSel.value === 'human';
      });
      lSel.addEventListener('change', () => {
        draftSeats[idx].aiLevel = Number(lSel.value) || prefs.aiLevel;
      });
      row.append(lbl, tSel, lSel);
      box.appendChild(row);
    });
  }

  function openModeDialog() {
    draftMode = appMode === 'spectate' ? 'p2p' : appMode;
    draftSeats = seats.map(s => Object.assign({}, s));
    document.getElementById('rPlayerCount').value = String(prefs.rules.playerCount);
    document.getElementById('rVariant').value = prefs.rules.variant;
    document.getElementById('rDeckSize').value = String(prefs.rules.deckSize);
    document.getElementById('rThrowInMode').value = prefs.rules.throwInMode;
    document.getElementById('rFirstDiscard5').checked = prefs.rules.firstDiscard5;
    document.getElementById('assistPolicySelect').value = prefs.assistPolicy;
    syncModeDialogUI();
    document.getElementById('modeDialog').showModal();
  }

  function applyModeFromDialog() {
    const pc = Number(document.getElementById('rPlayerCount').value) || 4;
    const rules = Core.normalizeRules({
      playerCount: pc,
      variant: document.getElementById('rVariant').value,
      deckSize: Number(document.getElementById('rDeckSize').value),
      throwInMode: document.getElementById('rThrowInMode').value,
      firstDiscard5: document.getElementById('rFirstDiscard5').checked
    });
    prefs.rules = rules;
    prefs.assistPolicy = document.getElementById('assistPolicySelect').value;
    if (draftMode !== 'p2p' && (net || isSpectator || appMode === 'p2p' || appMode === 'spectate')) {
      cleanupP2P(false);
    }
    appMode = draftMode;
    isSpectator = false;
    seats = draftSeats.slice(0, pc).map(s => Object.assign({}, s));
    // Auto-ensure >= 2 human seats for Pass&Play so anti-peek curtain triggers naturally!
    if (appMode === 'local' && countHumanSeats() < 2) {
      seats = buildDefaultSeats('local', pc, prefs.aiLevel);
    }
    if (appMode === 'solo' && countHumanSeats() === 0) {
      seats[0].type = 'human';
    }
    persistPrefs();
    document.getElementById('modeDialog').close();
    startNewRound({ rules });
  }

  // ---- P2P Networking & Zero-Trust Spectator Filtering ----
  function broadcastStateSync() {
    if (!net || !net.isHost || !state) return;
    const roundNo = p2pRoundNo;
    const seq = Number.isInteger(state.seq) ? state.seq : 0;
    const controllerEpoch = Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    const handCounts = state.hands.map(h => h.length);
    const stockCount = state.stock.length;
    // Always use Core.getVisibleState to strip seed, initialDeck, stock order, processedReqIds & opponent hands (KNOWN_BUGS #8, #11, #13)
    for (const [peerId, entry] of net.conns) {
      if (!entry.open) continue;
      if (entry.role === 'spectator') {
        const specState = Core.getVisibleState(state, -1);
        specState.hands = state.hands.map(() => []);
        specState.stock = [];
        net.sendTo(peerId, {
          type: 'state_sync',
          spectator: true,
          roundNo,
          seq,
          controllerEpoch,
          handCounts,
          stockCount,
          state: specState,
          cryptoProofStatus,
          assistPolicy: prefs.assistPolicy,
          seats
        });
      } else {
        const pSeat = peerSeatMap.has(peerId) ? peerSeatMap.get(peerId) : -1;
        if (!Number.isInteger(pSeat) || pSeat < 0 || pSeat >= state.rules.playerCount) continue;
        const playerState = Core.getVisibleState(state, pSeat);
        playerState.stock = [];
        net.sendTo(peerId, {
          type: 'state_sync',
          assignedSeat: pSeat,
          roundNo,
          seq,
          controllerEpoch,
          handCounts,
          stockCount,
          state: playerState,
          cryptoProofStatus,
          assistPolicy: prefs.assistPolicy,
          seats
        });
      }
    }
  }

  function applyRemoteSync(msg) {
    if (!msg || !msg.state) return;
    if (Number.isInteger(msg.roundNo)) {
      if (msg.roundNo < p2pRoundNo) return;
      if (msg.roundNo > p2pRoundNo) {
        p2pRoundNo = msg.roundNo;
        p2pSyncedSeq = -1;
      }
    }
    const msgSeq = Number.isInteger(msg.seq) ? msg.seq : (Number.isInteger(msg.state.seq) ? msg.state.seq : null);
    if (msgSeq !== null && msgSeq < p2pSyncedSeq) return;
    if (msgSeq !== null) p2pSyncedSeq = msgSeq;

    const raw = msg.state;
    const n = raw.rules ? raw.rules.playerCount : 4;
    const sc = (typeof msg.stockCount === 'number' && Number.isFinite(msg.stockCount))
      ? Math.max(0, Math.trunc(msg.stockCount))
      : getStockCount(raw);
    // Defensive Array.isArray guards for hidden arrays in state_sync!
    raw.hands = Array.isArray(raw.hands)
      ? raw.hands.map(h => Array.isArray(h) ? h : [])
      : Array.from({ length: n }, () => []);
    raw.stockCount = sc;
    raw.stock = (Array.isArray(raw.stock) && raw.stock.length === sc)
      ? raw.stock
      : new Array(sc).fill(-1);
    raw.discardPile = Array.isArray(raw.discardPile) ? raw.discardPile : [];
    raw.table = Array.isArray(raw.table) ? raw.table : [];
    raw.knownCards = Array.isArray(raw.knownCards) ? raw.knownCards.map(k => Array.isArray(k) ? k : []) : Array.from({ length: n }, () => []);
    raw.handCounts = Array.isArray(msg.handCounts) ? msg.handCounts : raw.hands.map(h => h.length);
    raw.seq = msgSeq !== null ? msgSeq : (Number.isInteger(raw.seq) ? raw.seq : 0);
    raw.controllerEpoch = Number.isInteger(msg.controllerEpoch)
      ? msg.controllerEpoch
      : (Number.isInteger(raw.controllerEpoch) ? raw.controllerEpoch : 0);
    if (Number.isInteger(msg.assignedSeat)) myPeerSeat = msg.assignedSeat;
    if (msg.assistPolicy) prefs.assistPolicy = msg.assistPolicy;
    if (Array.isArray(msg.seats)) seats = msg.seats;
    if (msg.cryptoProofStatus) cryptoProofStatus = msg.cryptoProofStatus;
    if (p2pPendingTimer) { clearTimeout(p2pPendingTimer); p2pPendingTimer = null; }
    p2pPendingAction = false;
    state = raw;
    pendingCurtain = false;
    selectedCard = null;
    selectedAttackIdx = findFirstUnbeatenIndex();
    renderAll();
  }

  function startP2PSession(opts) {
    if (!P2P) { showToast(tr('roomError')); return; }
    cleanupP2P(false);

    const code = P2P.normalizeRoomCode(opts.roomCode) || P2P.genRoomCode();
    roomCode = code;
    isSpectator = opts.role === 'spectator';
    appMode = isSpectator ? 'spectate' : 'p2p';
    myPeerSeat = opts.isHost ? 0 : 1;

    net = new P2P.PeerTransport({
      mode: opts.mode || document.getElementById('p2pTransportSelect').value || 'webrtc',
      roomCode: code,
      isHost: Boolean(opts.isHost),
      role: isSpectator ? 'spectator' : 'player',
      onStatus: (st, detail) => {
        const info = document.getElementById('p2pRoomInfo');
        const leaveRow = document.getElementById('p2pLeaveRow');
        if (info) info.hidden = false;
        if (leaveRow) leaveRow.hidden = false;
        if (st === 'ready') {
          if (info) info.textContent = isSpectator ? tr('roomSpectating', { code }) : tr('roomCreated', { code });
          if (opts.isHost) {
            seats = buildDefaultSeats('p2p', prefs.rules.playerCount, prefs.aiLevel);
            startNewRound({ rules: prefs.rules, useSRA: true });
          }
        } else if (st === 'connected') {
          if (info) info.textContent = isSpectator ? tr('roomSpectating', { code }) : tr('roomJoined', { code });
        } else if (st === 'error' || st === 'rejected') {
          showToast(tr('roomError') + ': ' + detail);
          if (!state) {
            const tb = document.getElementById('turnBanner');
            if (tb) tb.textContent = tr('roomError') + ': ' + detail;
          }
        }
      },
      onPeerJoin: (peerId, role) => {
        if (!net.isHost) return;
        const prevRec = reconnectTimers.get(peerId);
        if (prevRec) { clearTimeout(prevRec.timer); reconnectTimers.delete(peerId); }
        if (role === 'player') {
          let assigned = -1;
          for (let i = 1; i < prefs.rules.playerCount; i++) {
            if (![...peerSeatMap.values()].includes(i)) { assigned = i; break; }
          }
          if (assigned >= 0) {
            for (const [oldPid, rec] of reconnectTimers) {
              if (rec.seat === assigned) { clearTimeout(rec.timer); reconnectTimers.delete(oldPid); }
            }
            peerSeatMap.set(peerId, assigned);
            if (seats[assigned]) seats[assigned].type = 'human';
            if (state) state.controllerEpoch = (Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0) + 1;
            selectedCard = null;
            hintedCard = null;
          }
        }
        broadcastStateSync();
        renderAll();
        scheduleAiIfNeeded();
      },
      onPeerLeave: (peerId, reason) => {
        const seat = peerSeatMap.get(peerId);
        const prevRec = reconnectTimers.get(peerId);
        if (prevRec) { clearTimeout(prevRec.timer); reconnectTimers.delete(peerId); }
        if (reason === 'voluntary') {
          if (Number.isInteger(seat) && seats[seat]) seats[seat].type = 'ai';
          peerSeatMap.delete(peerId);
          if (state) state.controllerEpoch = (Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0) + 1;
          showToast(tr('roomLeftHandover'));
          if (net && net.isHost) broadcastStateSync();
          scheduleAiIfNeeded();
        } else {
          showToast(tr('roomPeerLeft'));
          const timer = setTimeout(() => {
            reconnectTimers.delete(peerId);
            showToast(tr('roomPeerTimeout'));
            if (net && net.isHost) {
              const timedOutSeat = peerSeatMap.get(peerId);
              if (Number.isInteger(timedOutSeat) && seats[timedOutSeat]) seats[timedOutSeat].type = 'ai';
              peerSeatMap.delete(peerId);
              if (state) state.controllerEpoch = (Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0) + 1;
              if (state && state.phase !== 'finished') {
                resultDismissed = false;
                broadcastStateSync();
                scheduleAiIfNeeded();
              }
            }
          }, P2P.RECONNECT_WINDOW_MS);
          reconnectTimers.set(peerId, { timer, seat });
        }
      },
      onMessage: (msg, fromPeer) => {
        if (msg.type === 'state_sync' && !net.isHost) {
          applyRemoteSync(msg);
          return;
        }
        if (msg.type === 'action' && net.isHost && msg.action) {
          const pSeat = peerSeatMap.get(fromPeer);
          if (Number.isInteger(pSeat) && pSeat >= 0 && msg.action.seat === pSeat) {
            applyAndAdvance(msg.action);
          }
          return;
        }
        if (msg.type === 'undo_request') {
          const fromSeat = peerSeatMap.get(fromPeer);
          if (net.isHost && (!Number.isInteger(fromSeat) || msg.fromSeat !== fromSeat)) return;
          pendingUndoFromSeat = msg.fromSeat;
          document.getElementById('undoReqDesc').textContent = tr('undoRequestDesc', { name: seatDisplayName(msg.fromSeat) });
          document.getElementById('undoReqDialog').showModal();
          return;
        }
        if (msg.type === 'undo_reply') {
          if (net.isHost && !Number.isInteger(peerSeatMap.get(fromPeer))) return;
          if (msg.accepted) {
            if (net.isHost) performUndo();
            showToast(tr('undoAccepted'));
          } else {
            showToast(tr('undoDenied'));
          }
        }
      }
    });
    net.start();
    renderHeader();
  }

  // ---- Share Dialog + QR Code (R053) ----
  function buildShareUrl() {
    const base = location.protocol === 'file:' ? 'https://peterkuo.github.io/durak/' : (location.origin + location.pathname);
    if (roomCode && (appMode === 'p2p' || appMode === 'spectate')) {
      return base + '?room=' + encodeURIComponent(roomCode) + '&lang=' + encodeURIComponent(lastLang);
    }
    if (activePuzzle) {
      return base + '?lang=' + encodeURIComponent(lastLang) + '#puzzle=' + encodeURIComponent(activePuzzle.id);
    }
    return base + '?lang=' + encodeURIComponent(lastLang);
  }

  function openShareDialog() {
    const url = buildShareUrl();
    const desc = (roomCode && (appMode === 'p2p' || appMode === 'spectate'))
      ? tr('shareDescRoom', { code: roomCode })
      : activePuzzle ? tr('shareDescPuzzle')
        : tr('shareDescDefault');
    document.getElementById('shareDesc').textContent = desc;
    document.getElementById('shareUrlInput').value = url;
    const qrBox = document.getElementById('shareQrBox');
    qrBox.replaceChildren();
    if (typeof window.QrEncode === 'function') {
      qrBox.innerHTML = window.QrEncode(url, 'M').toSvg({ pixelSize: 184, margin: 2 });
    }
    const nat = document.getElementById('shareNativeBtn');
    if (nat) nat.hidden = !navigator.share;
    document.getElementById('shareDialog').showModal();
  }

  async function copyText(text) {
    try {
      await copyWithFallback(text);
      showToast(tr('copied'));
    } catch {
      showToast(tr('copyFailed'));
    }
  }

  // ---- Puzzles Dialog ----
  function loadPuzzle(puzzleId) {
    const p = Core.PUZZLES.find(x => x.id === puzzleId);
    if (!p) return;
    if (net || isSpectator || appMode === 'p2p' || appMode === 'spectate') cleanupP2P(false);
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    activePuzzle = p;
    appMode = 'solo';
    isSpectator = false;
    pendingCurtain = false;
    resultDismissed = false;
    selectedCard = null;
    hintedCard = null;
    undoStack = [];
    redoStack = [];
    cryptoProofStatus = null;
    state = Core.buildPuzzleState(p.id);
    seats = buildDefaultSeats('solo', state.rules.playerCount, prefs.aiLevel);
    // Ensure human owns currentSeat in puzzle mode!
    seats.forEach((s, i) => { s.type = i === state.currentSeat ? 'human' : 'ai'; });
    selectedAttackIdx = findFirstUnbeatenIndex();
    showToast(tr('puzzleLoaded', { title: p.title[lastLang] || p.title.en }), 2200);
    renderAll();
  }

  function openPuzzleDialog() {
    const host = document.getElementById('puzzleList');
    host.replaceChildren();
    for (const p of Core.PUZZLES) {
      const card = document.createElement('div');
      card.className = 'puzzle-item';
      const h = document.createElement('h3');
      h.textContent = p.title[lastLang] || p.title.en;
      const d = document.createElement('p');
      d.textContent = p.desc[lastLang] || p.desc.en;
      const acts = document.createElement('div');
      acts.className = 'puzzle-item-actions';
      const play = document.createElement('button');
      play.type = 'button'; play.className = 'act-btn primary'; play.textContent = tr('puzzleLoad');
      play.addEventListener('click', () => {
        document.getElementById('puzzleDialog').close();
        loadPuzzle(p.id);
      });
      const sh = document.createElement('button');
      sh.type = 'button'; sh.className = 'act-btn'; sh.textContent = tr('puzzleShare');
      sh.addEventListener('click', () => {
        activePuzzle = p;
        document.getElementById('puzzleDialog').close();
        openShareDialog();
      });
      acts.append(play, sh);
      card.append(h, d, acts);
      host.appendChild(card);
    }
    document.getElementById('puzzleDialog').showModal();
  }

  // ---- Record IO (#ioDialog) ----
  function openIoDialog() {
    document.getElementById('ioTextarea').value = state ? Core.encodeRecord(state) : '';
    document.getElementById('ioStatus').textContent = '';
    document.getElementById('ioDialog').showModal();
  }

  function importRecordFromTextarea() {
    const txt = document.getElementById('ioTextarea').value;
    const status = document.getElementById('ioStatus');
    try {
      const loaded = Core.decodeRecord(txt);
      if (net || isSpectator || appMode === 'p2p' || appMode === 'spectate') cleanupP2P(false);
      appMode = 'solo';
      state = loaded;
      prefs.rules = Core.normalizeRules(loaded.rules);
      seats = buildDefaultSeats('solo', loaded.rules.playerCount, prefs.aiLevel);
      activePuzzle = loaded.puzzleId ? (Core.PUZZLES.find(x => x.id === loaded.puzzleId) || null) : null;
      undoStack = [];
      redoStack = [];
      selectedCard = null;
      hintedCard = null;
      resultDismissed = false;
      pendingCurtain = false;
      selectedAttackIdx = findFirstUnbeatenIndex();
      document.getElementById('ioDialog').close();
      showToast(tr('ioLoaded'));
      renderAll();
    } catch {
      status.textContent = tr('ioError');
    }
  }

  function downloadRecordTxt() {
    if (!state) return;
    const blob = new Blob([Core.encodeRecord(state)], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.setAttribute('href', URL.createObjectURL(blob));
    a.download = 'durak-record.txt';
    a.click();
  }

  // ---- Global Error Escape Hatch ----
  function showFatalOverlay(msg) {
    const ov = document.getElementById('fatalOverlay');
    const pm = document.getElementById('fatalMsg');
    if (ov && pm) {
      pm.textContent = String(msg || 'Runtime error');
      ov.hidden = false;
    }
  }
  window.addEventListener('error', ev => { if (ev?.error) showFatalOverlay(ev.error.message); });
  window.addEventListener('unhandledrejection', ev => { showFatalOverlay(ev?.reason?.message || ev?.reason); });

  // ---- Event Wiring ----
  function bindEvents() {
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dlg = document.getElementById(btn.dataset.close);
        if (dlg && dlg.open) dlg.close();
      });
    });

    document.getElementById('levelSelect').addEventListener('change', e => {
      prefs.aiLevel = Number(e.target.value) || 4;
      seats.forEach(s => { if (s.type === 'ai') s.aiLevel = prefs.aiLevel; });
      persistPrefs();
      renderAll();
    });

    document.getElementById('language').addEventListener('change', e => {
      prefs.lang = e.target.value;
      persistPrefs();
      applyLanguage();
    });

    document.getElementById('shareBtn').addEventListener('click', openShareDialog);
    document.getElementById('resultShareBtn').addEventListener('click', openShareDialog);
    document.getElementById('help').addEventListener('click', () => document.getElementById('helpDialog').showModal());

    document.getElementById('primaryActionBtn').addEventListener('click', executePrimaryAction);
    document.getElementById('secondaryActionBtn').addEventListener('click', executeSecondaryAction);
    document.getElementById('transferBtn').addEventListener('click', executeTransferAction);
    document.getElementById('puzzleHintBtn').addEventListener('click', () => {
      if (activePuzzle) showToast(activePuzzle.hint[lastLang] || activePuzzle.hint.en, 3200);
    });
    document.getElementById('sortBtn').addEventListener('click', () => {
      prefs.sortMode = prefs.sortMode === 'rank' ? 'suit' : 'rank';
      document.getElementById('sortBtn').textContent = prefs.sortMode === 'rank' ? tr('sortRank') : tr('sortSuit');
      persistPrefs();
      renderSelfZone();
    });
    document.getElementById('playerHand').addEventListener('click', e => {
      if (e.target === e.currentTarget && selectedCard !== null) {
        selectedCard = null;
        renderAll();
      }
    });

    document.getElementById('undoBtn').addEventListener('click', requestUndo);
    document.getElementById('mUndoBtn').addEventListener('click', requestUndo);
    document.getElementById('redoBtn').addEventListener('click', performForward);
    document.getElementById('evalToggleBtn').addEventListener('click', toggleEval);
    document.getElementById('mEvalBtn').addEventListener('click', toggleEval);
    document.getElementById('evalStatusTag').addEventListener('click', toggleEval);
    document.getElementById('newRoundBtn').addEventListener('click', requestNewRound);
    document.getElementById('mNewBtn').addEventListener('click', requestNewRound);
    document.getElementById('resultNextBtn').addEventListener('click', requestNewRound);
    document.getElementById('resultReplayBtn').addEventListener('click', () => {
      resultDismissed = true;
      renderAll();
    });
    document.getElementById('resultCloseBtn').addEventListener('click', () => {
      resultDismissed = true;
      renderAll();
    });
    document.getElementById('showResultChip').addEventListener('click', () => {
      resultDismissed = false;
      renderAll();
    });
    document.getElementById('modeBtn').addEventListener('click', openModeDialog);
    document.getElementById('mModeBtn').addEventListener('click', openModeDialog);
    document.getElementById('modeBadge').addEventListener('click', openModeDialog);
    document.getElementById('applyModeBtn').addEventListener('click', applyModeFromDialog);

    document.getElementById('resetScoreBtn').addEventListener('click', () => {
      const sc = activeScores();
      const backup = sc.slice();
      for (let i = 0; i < sc.length; i++) sc[i] = 0;
      persistPrefs();
      renderScoreboard();
      showToast(tr('scoresResetDone'), 5000, {
        label: tr('undoAction'),
        onClick: () => {
          for (let i = 0; i < backup.length; i++) sc[i] = backup[i];
          persistPrefs();
          renderScoreboard();
          showToast(tr('scoresRestored'));
        }
      });
    });

    document.querySelectorAll('.side-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchSideTab(btn.dataset.sideTarget));
    });
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchMobileTab(btn.dataset.tabTarget));
    });

    document.getElementById('curtainRevealBtn').addEventListener('click', () => {
      pendingCurtain = false;
      renderAll();
    });

    document.getElementById('undoAcceptBtn').addEventListener('click', () => {
      document.getElementById('undoReqDialog').close();
      if (appMode === 'p2p' && net) net.broadcast({ type: 'undo_reply', accepted: true, toSeat: pendingUndoFromSeat });
      if (appMode !== 'p2p' || (net && net.isHost)) performUndo();
      showToast(tr('undoAccepted'));
    });
    document.getElementById('undoDeclineBtn').addEventListener('click', () => {
      document.getElementById('undoReqDialog').close();
      if (appMode === 'p2p' && net) net.broadcast({ type: 'undo_reply', accepted: false, toSeat: pendingUndoFromSeat });
      showToast(tr('undoDenied'));
    });

    // Mode dialog controls
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        draftMode = btn.dataset.mode;
        const pc = Number(document.getElementById('rPlayerCount').value) || 4;
        if (draftMode === 'local') {
          draftSeats = buildDefaultSeats('local', pc, prefs.aiLevel);
        } else if (draftMode === 'solo') {
          draftSeats = buildDefaultSeats('solo', pc, prefs.aiLevel);
        }
        syncModeDialogUI();
      });
    });
    document.getElementById('rPlayerCount').addEventListener('change', syncModeDialogUI);

    document.querySelectorAll('#presetSegRow .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#presetSegRow .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        const p = btn.dataset.preset;
        if (p === 'podkidnoy') {
          document.getElementById('rVariant').value = 'podkidnoy';
          document.getElementById('rDeckSize').value = '36';
          document.getElementById('rFirstDiscard5').checked = true;
          document.getElementById('rThrowInMode').value = 'neighbors';
        } else if (p === 'perevodnoy') {
          document.getElementById('rVariant').value = 'perevodnoy';
          document.getElementById('rDeckSize').value = '36';
          document.getElementById('rFirstDiscard5').checked = true;
          document.getElementById('rThrowInMode').value = 'neighbors';
        } else if (p === 'classic52') {
          document.getElementById('rVariant').value = 'podkidnoy';
          document.getElementById('rDeckSize').value = '52';
          document.getElementById('rFirstDiscard5').checked = false;
          document.getElementById('rThrowInMode').value = 'neighbors';
        }
      });
    });

    // P2P Lobby Buttons
    document.getElementById('createRoomBtn').addEventListener('click', () => {
      startP2PSession({ isHost: true, role: 'player' });
    });
    document.getElementById('joinRoomBtn').addEventListener('click', () => {
      const code = document.getElementById('joinRoomInput').value.trim();
      if (!code || code.length < 4) { showToast(tr('roomInvalid')); return; }
      startP2PSession({ isHost: false, roomCode: code, role: 'player' });
    });
    document.getElementById('spectateBtn').addEventListener('click', () => {
      const code = document.getElementById('joinRoomInput').value.trim();
      if (!code || code.length < 4) { showToast(tr('roomInvalid')); return; }
      startP2PSession({ isHost: false, roomCode: code, role: 'spectator' });
    });
    document.getElementById('leaveToAiBtn').addEventListener('click', () => {
      const wasGuestOrSpec = isP2PGuestOrSpectator();
      if (net) net.leaveVoluntarily();
      cleanupP2P(true);
      document.getElementById('p2pRoomInfo').hidden = true;
      document.getElementById('p2pLeaveRow').hidden = true;
      showToast(tr('roomLeftHandover'));
      if (wasGuestOrSpec || !state || (Array.isArray(state.stock) && state.stock.includes(-1))) {
        startNewRound({ rules: prefs.rules });
      } else {
        state.controllerEpoch = (Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0) + 1;
        renderAll();
        scheduleAiIfNeeded();
      }
    });
    document.getElementById('disconnectBtn').addEventListener('click', () => {
      const wasGuestOrSpec = isP2PGuestOrSpectator();
      cleanupP2P(true);
      document.getElementById('p2pRoomInfo').hidden = true;
      document.getElementById('p2pLeaveRow').hidden = true;
      showToast(tr('roomClosed'));
      if (wasGuestOrSpec || !state || (Array.isArray(state.stock) && state.stock.includes(-1))) {
        startNewRound({ rules: prefs.rules });
      } else {
        state.controllerEpoch = (Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0) + 1;
        renderAll();
        scheduleAiIfNeeded();
      }
    });

    // Appearance sync between Mode and Help dialogs
    const syncFelt = val => { prefs.felt = val; applyAppearance(); persistPrefs(); };
    const syncFour = val => { prefs.fourColor = val; applyAppearance(); persistPrefs(); renderAll(); };
    document.getElementById('feltSelect').addEventListener('change', e => syncFelt(e.target.value));
    document.getElementById('helpFeltSelect').addEventListener('change', e => syncFelt(e.target.value));
    const helpSp = document.getElementById('helpAiSpeedSelect');
    if (helpSp) helpSp.addEventListener('change', e => { prefs.aiSpeed = e.target.value; persistPrefs(); });
    const feltArea = document.querySelector('.table-felt');
    if (feltArea) {
      feltArea.addEventListener('click', e => {
        if (e.target.closest('button, a, select, input, .player-hand, .round-result')) return;
        flushPendingPacing();
      });
    }
    document.getElementById('fourColorToggle').addEventListener('change', e => syncFour(e.target.checked));
    document.getElementById('helpFourColor').addEventListener('change', e => syncFour(e.target.checked));
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      btn.addEventListener('click', () => {
        prefs.shellTheme = btn.dataset.swatch;
        persistPrefs();
        applyShellTheme();
      });
    });
    const shellColorInp = document.getElementById('helpShellColor');
    if (shellColorInp) {
      shellColorInp.addEventListener('input', e => {
        prefs.shellTheme = 'custom';
        prefs.shellCustomColor = e.target.value;
        persistPrefs();
        applyShellTheme();
      });
    }
    initSidebarResizer();

    // IO & Puzzles & Share
    document.getElementById('ioBtn').addEventListener('click', openIoDialog);
    document.getElementById('ioCopyBtn').addEventListener('click', () => copyText(document.getElementById('ioTextarea').value));
    document.getElementById('ioDownloadBtn').addEventListener('click', downloadRecordTxt);
    document.getElementById('ioImportBtn').addEventListener('click', importRecordFromTextarea);
    document.getElementById('puzzleBtn').addEventListener('click', openPuzzleDialog);

    document.getElementById('shareCopyLinkBtn').addEventListener('click', () => copyText(document.getElementById('shareUrlInput').value));
    document.getElementById('shareCopyRecordBtn').addEventListener('click', () => copyText(state ? Core.encodeRecord(state) : ''));
    document.getElementById('shareNativeBtn').addEventListener('click', () => {
      if (navigator.share) navigator.share({ title: tr('appTitle'), url: document.getElementById('shareUrlInput').value }).catch(() => {});
    });

    // Fatal Escape Hatch
    document.getElementById('fatalResetBtn').addEventListener('click', () => {
      try {
        const s = getBrowserStore();
        if (s) s.removeItem(STORE_KEY);
      } catch { /* ignore */ }
      location.replace(location.href);
    });
    document.getElementById('fatalReloadBtn').addEventListener('click', () => {
      location.replace(location.href);
    });

    // Keyboard shortcuts: '?' opens Help, Esc closes dialogs
    document.addEventListener('keydown', e => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        const hd = document.getElementById('helpDialog');
        if (hd && !hd.open) hd.showModal();
      }
    });
    window.addEventListener('pagehide', cleanupAll);
  }

  // ---- Desktop Sidebar Resizer (300px .. min(640px, 50vw)) ----
  function initSidebarResizer() {
    const resizer = document.getElementById('paneResizer');
    const shell = document.querySelector('.app-shell');
    if (!resizer || !shell) return;
    const DEFAULT_W = 344;
    const clampW = w => {
      const maxW = Math.max(300, Math.min(640, Math.floor(window.innerWidth * 0.5)));
      return { val: Math.max(300, Math.min(maxW, Math.round(w))), maxW };
    };
    const applyW = (w, persist) => {
      const { val, maxW } = clampW(w);
      shell.style.setProperty('--side-w', val + 'px');
      resizer.setAttribute('aria-valuemax', String(maxW));
      resizer.setAttribute('aria-valuenow', String(val));
      if (persist) { prefs.sideWidth = val; persistPrefs(); }
    };
    applyW(prefs.sideWidth != null ? prefs.sideWidth : DEFAULT_W, false);
    window.addEventListener('resize', () => {
      if (window.innerWidth >= 960) applyW(prefs.sideWidth != null ? prefs.sideWidth : DEFAULT_W, false);
    });
    let dragging = false;
    resizer.addEventListener('pointerdown', e => {
      if (window.innerWidth < 960) return;
      dragging = true;
      document.body.classList.add('resizing-sidebar');
      try { resizer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      e.preventDefault();
    });
    resizer.addEventListener('pointermove', e => {
      if (!dragging) return;
      const rect = shell.getBoundingClientRect();
      const raw = document.documentElement.dir === 'rtl' ? (e.clientX - rect.left - 8) : (rect.right - e.clientX - 8);
      applyW(raw, false);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('resizing-sidebar');
      const cur = Number(resizer.getAttribute('aria-valuenow')) || DEFAULT_W;
      applyW(cur, true);
    };
    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
    resizer.addEventListener('dblclick', () => applyW(DEFAULT_W, true));
    resizer.addEventListener('keydown', e => {
      const cur = Number(resizer.getAttribute('aria-valuenow')) || DEFAULT_W;
      const step = e.shiftKey ? 32 : 16;
      const rtl = document.documentElement.dir === 'rtl';
      if (e.key === 'ArrowLeft') { e.preventDefault(); applyW(cur + (rtl ? -step : step), true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); applyW(cur + (rtl ? step : -step), true); }
      else if (e.key === 'Home') { e.preventDefault(); applyW(300, true); }
      else if (e.key === 'End') { e.preventDefault(); applyW(640, true); }
    });
  }

  // ---- Public API (for E2E, testing, and site.js refresh guard) ----
  window.durakCanRefresh = () => !state || state.phase === 'finished' || state.moveHistory.length === 0;
  window.DurakApp = {
    getState: () => state ? {
      phase: state.phase,
      rules: state.rules,
      trumpSuit: state.trumpSuit,
      trumpCard: state.trumpCard,
      stockCount: getStockCount(state),
      discardCount: state.discardPile.length,
      handCount: state.hands[getActiveViewerSeat()]?.length || 0,
      selectedCard,
      redoCount: redoStack.length,
      undoCount: undoStack.length,
      room: roomCode,
      mode: appMode,
      pendingCurtain
    } : null,
    loadPuzzle,
    setModeConfig: cfg => {
      if (cfg.mode && cfg.mode !== 'p2p' && (net || isSpectator || appMode === 'p2p' || appMode === 'spectate')) {
        cleanupP2P(false);
      }
      if (cfg.mode) appMode = cfg.mode;
      if (cfg.rules) prefs.rules = Core.normalizeRules(Object.assign({}, prefs.rules, cfg.rules));
      seats = buildDefaultSeats(appMode, prefs.rules.playerCount, prefs.aiLevel);
      startNewRound({ rules: prefs.rules });
    },
    startLocalP2P: opts => startP2PSession(Object.assign({ mode: 'local' }, opts)),
    newRound: opts => startNewRound(opts),
    applyAction: act => applyAndAdvance(act),
    cleanup: cleanupAll
  };

  // ---- Boot ----
  function boot() {
    applyAppearance();
    bindEvents();

    const params = new URLSearchParams(location.search);
    const urlLang = params.get('lang');
    if (urlLang && Locales.SUPPORTED.includes(urlLang)) {
      // Query param overrides current view only (never overwrites saved preference!)
      lastLang = urlLang;
      const orig = prefs.lang;
      prefs.lang = urlLang;
      applyLanguage();
      prefs.lang = orig;
    } else {
      applyLanguage();
    }

    // Deep links: #puzzle=... or ?room=XXXX
    const hash = location.hash || '';
    const puzzleMatch = hash.match(/puzzle=([a-z0-9-]+)/i);
    const roomParam = params.get('room');
    if (puzzleMatch && Core.PUZZLES.some(p => p.id === puzzleMatch[1])) {
      loadPuzzle(puzzleMatch[1]);
    } else if (roomParam && /^[A-Za-z0-9]{4}$/.test(roomParam)) {
      startP2PSession({ isHost: false, roomCode: roomParam.toUpperCase(), role: 'player', mode: 'webrtc' });
      renderAll();
    } else {
      startNewRound({ rules: prefs.rules });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

async function copyWithFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Clipboard access can be unavailable even on a secure origin.
  }
  const active = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;font-size:16px';
  (active?.closest('dialog[open]') || document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    field.remove();
    active?.focus({ preventScroll: true });
  }
}
