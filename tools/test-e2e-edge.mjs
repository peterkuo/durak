// Gate 6b: Real Headless Edge CDP Dual-Viewport, Dual-Tab P2P & Button Liveness Audit (Durak)
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAllowedPreviewFile } from './preview.mjs';

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER = EDGE_PATHS.find(p => existsSync(p));
if (!BROWSER) throw new Error('No Chromium/Edge binary found for E2E.');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'
};

function startStaticServer(rootDir) {
  const server = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (isAllowedPreviewFile(file)) {
      try {
        const data = await readFile(join(rootDir, file));
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(data);
        return;
      } catch { /* fallthrough */ }
    }
    res.writeHead(404).end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('Eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const rootDir = resolve('.');
const { server, url } = await startStaticServer(rootDir);
const userData = mkdtempSync(join(tmpdir(), 'drk-edge-'));
const debugPort = 9222 + Math.floor(Math.random() * 500);
const proc = spawn(BROWSER, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userData}`,
  'about:blank'
], { stdio: 'ignore' });

async function getJSON(u) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(u); if (r.ok) return r.json(); } catch { /* retry */ }
    await wait(150);
  }
  throw new Error('CDP endpoint timeout: ' + u);
}

const openClients = [];
async function openTab(targetUrl) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
  const info = await res.json();
  const c = new CDPClient(info.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  openClients.push(c);
  return { client: c, id: info.id };
}

try {
  await getJSON(`http://127.0.0.1:${debugPort}/json/version`);
  const errors = [];
  const watchErrors = (client, label) => {
    client.ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(`[${label}] exception: ${m.params?.exceptionDetails?.text}`);
      if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push(`[${label}] console.error: ${JSON.stringify(m.params.args)}`);
    });
  };

  // ---- 1. Desktop 1280x800 dual-pane ----
  const desk = await openTab(url + '?lang=zh-TW');
  watchErrors(desk.client, 'desktop');
  await desk.client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(700);

  const dInfo = await desk.client.eval(`({
    lang: document.documentElement.lang,
    version: document.getElementById('version')?.textContent,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    hasSide: getComputedStyle(document.querySelector('.pane-side')).display !== 'none',
    mobileTabsHidden: getComputedStyle(document.querySelector('.mobile-tabs')).display === 'none',
    handSvg: document.querySelectorAll('#playerHand svg.pcard-svg').length,
    oppCount: document.querySelectorAll('#oppSeats .seat-chip').length,
    trumpSvg: document.querySelectorAll('#trumpUnderCard svg.pcard-svg').length,
    undoText: document.getElementById('undoBtn')?.textContent,
    fwdText: document.getElementById('redoBtn')?.textContent,
    moreAppsHref: document.getElementById('moreAppsLink')?.href,
    feedbackHref: document.getElementById('feedbackLink')?.href,
    cells: document.querySelectorAll('#deckMatrix .dm-cell').length,
    firstSuitIsTrump: document.querySelector('#deckMatrix .dm-suit')?.classList.contains('is-trump-row'),
    paneTop: document.querySelector('.pane-table').getBoundingClientRect().top,
    paneRight: document.querySelector('.pane-table').getBoundingClientRect().right,
    topbarTop: document.querySelector('.topbar').getBoundingClientRect().top,
    topbarLeft: document.querySelector('.topbar').getBoundingClientRect().left,
    sideWidth: document.getElementById('paneSide').getBoundingClientRect().width,
    handCardW: document.querySelector('#playerHand .card-btn')?.getBoundingClientRect().width || 0,
    selfText: document.getElementById('seatSelf')?.textContent || '',
    scoreboardText: document.getElementById('scoreboardGrid')?.textContent || '',
    evalTagName: document.getElementById('evalStatusTag')?.tagName || '',
    modeBadgeTagName: document.getElementById('modeBadge')?.tagName || '',
    pcardPointerEvents: getComputedStyle(document.querySelector('#playerHand .pcard-svg')).pointerEvents
  })`);
  assert.equal(dInfo.lang, 'zh-TW');
  assert.match(dInfo.version, /^v\d{3,} by TaiOne$/);
  assert.equal(dInfo.overflow, false, 'Desktop horizontal overflow!');
  assert.equal(dInfo.hasSide, true);
  assert.equal(dInfo.mobileTabsHidden, true);
  assert.ok(Math.abs(dInfo.paneTop - dInfo.topbarTop) <= 4, `Desktop left table must align top with right sidebar (paneTop=${dInfo.paneTop}, topbarTop=${dInfo.topbarTop})`);
  assert.ok(dInfo.paneRight <= dInfo.topbarLeft + 1, `Desktop topbar must live inside right column (paneRight=${dInfo.paneRight}, topbarLeft=${dInfo.topbarLeft})`);
  assert.ok(dInfo.sideWidth >= 306 && dInfo.sideWidth <= 346, `Desktop sidebar width out of range: ${dInfo.sideWidth}`);
  assert.ok(dInfo.handCardW >= 90, `Desktop hand cards should scale up generously (got ${dInfo.handCardW}px)`);
  assert.equal(dInfo.handSvg, 6, 'Durak deals 6 cards');
  assert.equal(dInfo.oppCount, 3, 'Default 4P table shows 3 opponents');
  assert.equal(dInfo.trumpSvg, 1, 'Horizontal bottom trump card SVG must render');
  assert.equal(dInfo.cells, 36, 'Default 36-card tracker matrix must have 36 cells');
  assert.equal(dInfo.firstSuitIsTrump, true, 'Trump suit row must be pinned on top!');
  assert.match(dInfo.selfText, /玩家 1（你）/, 'Self seat label must include seat number + (你)');
  assert.match(dInfo.scoreboardText, /玩家 1（你）/, 'Scoreboard must include seat number + (你)');
  assert.equal(dInfo.evalTagName, 'BUTTON', 'Eval status pill must be an interactive <button>');
  assert.equal(dInfo.modeBadgeTagName, 'BUTTON', 'Mode badge must be an interactive <button>');
  assert.equal(dInfo.pcardPointerEvents, 'none', 'Card SVG must use pointer-events: none');

  // R100: language selector moved inside Help dialog; R163 shell swatches + dark mode; sidebar resizer
  const r163AndResizer = await desk.client.eval(`(() => {
    const langInHeader = !!document.querySelector('header #language');
    const langInHelp = !!document.querySelector('#helpDialog #language');
    const resizer = document.getElementById('paneResizer');
    document.querySelector('#helpShellSwatches .shell-swatch[data-swatch="pineDark"]').click();
    const darkTone = document.documentElement.dataset.themeTone;
    const darkCellBg = getComputedStyle(document.querySelector('#deckMatrix .dm-cell.unseen')).backgroundColor;
    document.querySelector('#helpShellSwatches .shell-swatch[data-swatch="warm"]').click();
    const lightTone = document.documentElement.dataset.themeTone;
    // Test resizer keyboard resize & double-click reset
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    const widenedVal = Number(resizer.getAttribute('aria-valuenow'));
    resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const resetVal = Number(resizer.getAttribute('aria-valuenow'));
    return { langInHeader, langInHelp, darkTone, darkCellBg, lightTone, widenedVal, resetVal, containerType: getComputedStyle(document.getElementById('paneSide')).containerType };
  })()`);
  assert.equal(r163AndResizer.langInHeader, false, 'R100: #language must not stay in header');
  assert.equal(r163AndResizer.langInHelp, true, 'R100: #language must reside inside #helpDialog');
  assert.equal(r163AndResizer.darkTone, 'dark', 'R163 pineDark must activate dark tone');
  assert.notEqual(r163AndResizer.darkCellBg, 'rgb(255, 255, 255)', 'R163 dark mode unseen tracker cell must not be pure white');
  assert.equal(r163AndResizer.lightTone, 'light');
  assert.ok(r163AndResizer.widenedVal >= 400, `Sidebar resizer ArrowLeft must widen panel (got ${r163AndResizer.widenedVal})`);
  assert.equal(r163AndResizer.resetVal, 344, 'Sidebar resizer dblclick must reset to 344px');
  assert.equal(r163AndResizer.containerType, 'inline-size', 'Sidebar must enable container-type: inline-size');
  assert.match(dInfo.undoText, /悔棋/);
  assert.match(dInfo.fwdText, /前進/);
  assert.doesNotMatch(dInfo.fwdText, /重做/);
  assert.equal(dInfo.moreAppsHref, 'https://peterkuo.github.io/webApps/');
  assert.match(dInfo.feedbackHref, /^https:\/\/peterkuo\.github\.io\/webApps\/feedback\/\?app=durak&v=v\d{3,}&lang=zh-TW$/);

  // ---- Button Liveness Audit (Desktop) ----
  await desk.client.eval(`document.getElementById('evalToggleBtn').click()`);
  await wait(220);
  const evalCheck = await desk.client.eval(`({
    sideTab: document.getElementById('paneSide').dataset.sideTab,
    pressed: document.getElementById('evalToggleBtn').getAttribute('aria-pressed'),
    pillPressed: document.getElementById('evalStatusTag').getAttribute('aria-pressed'),
    pillText: document.getElementById('evalStatusTag').textContent
  })`);
  assert.equal(evalCheck.sideTab, 'eval', '◎ Eval must auto-switch desktop right pane to eval tab');
  assert.equal(evalCheck.pressed, 'true');
  assert.equal(evalCheck.pillPressed, 'true');
  assert.match(evalCheck.pillText, /開啟中/);

  // Eval status pill must toggle eval OFF and back ON (no false affordance!)
  await desk.client.eval(`document.getElementById('evalStatusTag').click()`);
  await wait(120);
  const evalOff = await desk.client.eval(`({
    btnPressed: document.getElementById('evalToggleBtn').getAttribute('aria-pressed'),
    pillPressed: document.getElementById('evalStatusTag').getAttribute('aria-pressed'),
    pillText: document.getElementById('evalStatusTag').textContent
  })`);
  assert.equal(evalOff.btnPressed, 'false');
  assert.equal(evalOff.pillPressed, 'false');
  assert.match(evalOff.pillText, /已關閉/);
  await desk.client.eval(`document.getElementById('evalStatusTag').click()`);
  await wait(120);
  assert.equal(await desk.client.eval(`document.getElementById('evalStatusTag').getAttribute('aria-pressed')`), 'true');

  // Share dialog QR <svg> check
  await desk.client.eval(`document.getElementById('shareBtn').click()`);
  await wait(200);
  const qrCheck = await desk.client.eval(`(() => {
    const svg = document.querySelector('#shareQrBox svg');
    if (!svg) return { ok: false };
    const r = svg.getBoundingClientRect();
    return { ok: r.width >= 100 && r.height >= 100 && !!svg.querySelector('path'), w: r.width, h: r.height };
  })()`);
  assert.equal(qrCheck.ok, true, 'QR <svg> must render visibly');
  await desk.client.eval(`document.getElementById('shareDialog').close()`);

  // Puzzle p4 (Perevodnoy Transfer) -> verify hit-testing, Transfer button appears & transfers!
  await desk.client.eval(`window.DurakApp.loadPuzzle('p4-transfer-counter')`);
  await wait(180);
  const hitTest = await desk.client.eval(`(() => {
    const slot = document.querySelector('.pair-slot.unbeaten');
    const cardBtn = document.querySelector('#playerHand .card-btn');
    const sr = slot.getBoundingClientRect();
    const cr = cardBtn.getBoundingClientRect();
    const hitSlot = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height * 0.45);
    const hitCard = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height * 0.7);
    return {
      slotOk: hitSlot === slot,
      cardOk: hitCard === cardBtn
    };
  })()`);
  assert.equal(hitTest.slotOk, true, 'Unbeaten attack pair slot must be cleanly hit-testable');
  assert.equal(hitTest.cardOk, true, 'Player hand card button must be cleanly hit-testable');
  const trVis = await desk.client.eval(`({
    hidden: document.getElementById('transferBtn').hidden,
    disabled: document.getElementById('transferBtn').disabled
  })`);
  assert.equal(trVis.hidden, false, 'Transfer button must be visible on Perevodnoy puzzle');
  assert.equal(trVis.disabled, false);
  await desk.client.eval(`document.getElementById('transferBtn').click()`);
  await wait(180);
  assert.ok((await desk.client.eval(`window.DurakApp.getState().undoCount`)) >= 1);

  // Move log must label player seat consistently
  assert.match(await desk.client.eval(`document.getElementById('moveLog').textContent`), /玩家 1（你）/);

  // Puzzle p8 (1-move finish) -> test roundResult overlay × close button & seat label
  await desk.client.eval(`window.DurakApp.loadPuzzle('p8-endgame-win')`);
  await wait(180);
  await desk.client.eval(`document.querySelector('#playerHand .card-btn').click()`);
  await wait(80);
  await desk.client.eval(`document.getElementById('primaryActionBtn').click()`);
  await wait(220);
  const resOpen = await desk.client.eval(`({
    hidden: document.getElementById('roundResult').hidden,
    scoresText: document.getElementById('resultScores').textContent,
    showdownText: document.getElementById('showdownHands').textContent,
    hasCloseBtn: !!document.getElementById('resultCloseBtn')
  })`);
  assert.equal(resOpen.hidden, false, 'Finishing p8 must show roundResult overlay');
  assert.equal(resOpen.hasCloseBtn, true, 'roundResult overlay must have × close button');
  assert.match(resOpen.scoresText, /玩家 1（你）/);
  assert.match(resOpen.showdownText, /玩家 1（你）/);
  await desk.client.eval(`document.getElementById('resultCloseBtn').click()`);
  await wait(120);
  const resClosed = await desk.client.eval(`({
    hidden: document.getElementById('roundResult').hidden,
    chipHidden: document.getElementById('showResultChip').hidden
  })`);
  assert.equal(resClosed.hidden, true, 'Clicking × must close roundResult overlay');
  assert.equal(resClosed.chipHidden, false, 'Reopen Result chip must remain visible');
  await desk.client.eval(`document.getElementById('showResultChip').click()`);
  await wait(100);
  assert.equal(await desk.client.eval(`document.getElementById('roundResult').hidden`), false);
  await desk.client.eval(`document.getElementById('resultCloseBtn').click()`);
  await wait(100);

  // Check beaten pair slots ignore pointer events (p9 has 4 beaten pairs)
  await desk.client.eval(`window.DurakApp.loadPuzzle('p9-first-five-cap')`);
  await wait(150);
  assert.equal(await desk.client.eval(`getComputedStyle(document.querySelector('.pair-slot')).pointerEvents`), 'none', 'Beaten pair slots must have pointer-events: none');

  // Re-load p4 for undo/fwd/io tests cleanly
  await desk.client.eval(`window.DurakApp.loadPuzzle('p4-transfer-counter')`);
  await wait(120);
  await desk.client.eval(`document.getElementById('transferBtn').click()`);
  await wait(120);

  // Undo -> Forward symmetry
  await desk.client.eval(`document.getElementById('undoBtn').click()`);
  await wait(150);
  assert.ok((await desk.client.eval(`window.DurakApp.getState().redoCount`)) >= 1);
  await desk.client.eval(`document.getElementById('redoBtn').click()`);
  await wait(150);

  // Record export -> paste import roundtrip (#ioDialog)
  await desk.client.eval(`document.getElementById('ioBtn').click()`);
  await wait(150);
  const recTxt = await desk.client.eval(`document.getElementById('ioTextarea').value`);
  assert.match(recTxt, /^DURAK-RECORD v1/);
  await desk.client.eval(`document.getElementById('ioImportBtn').click()`);
  await wait(180);
  assert.equal(await desk.client.eval(`document.getElementById('ioDialog').open`), false);

  // Empty room code Join must emit Toast feedback & Online Lobby heading must show!
  await desk.client.eval(`document.getElementById('modeBtn').click()`);
  await wait(150);
  await desk.client.eval(`document.querySelector('#modeSegRow .seg-btn[data-mode="p2p"]').click()`);
  await wait(100);
  assert.match(await desk.client.eval(`document.querySelector('#p2pLobbyBox .p2p-lobby-title')?.textContent || ''`), /連線大廳/);
  await desk.client.eval(`document.getElementById('joinRoomInput').value = ''; document.getElementById('joinRoomBtn').click()`);
  await wait(120);
  assert.ok((await desk.client.eval(`document.getElementById('appToast').textContent`)).length > 0, 'Empty room Join must emit Toast');

  // Solo -> Pass & Play must auto-fill humans and show anti-peek curtain hiding tracker!
  await desk.client.eval(`document.querySelector('#modeSegRow .seg-btn[data-mode="local"]').click()`);
  await wait(100);
  await desk.client.eval(`document.getElementById('applyModeBtn').click()`);
  await wait(220);
  const curtainInfo = await desk.client.eval(`({
    curtainOpen: !document.getElementById('passCurtain').hidden,
    trackerCellsWhileCurtain: document.querySelectorAll('#deckMatrix .dm-cell').length
  })`);
  assert.equal(curtainInfo.curtainOpen, true, 'Pass & Play must show anti-peek curtain');
  assert.equal(curtainInfo.trackerCellsWhileCurtain, 0, 'Card tracker must be hidden under anti-peek curtain!');
  await desk.client.eval(`document.getElementById('curtainRevealBtn').click()`);
  await wait(120);
  assert.equal(await desk.client.eval(`document.querySelectorAll('#deckMatrix .dm-cell').length`), 36);

  // 2P & 52-card matrix check (ensure 0px desktop overflow even with 13-col tracker in right column)
  await desk.client.eval(`window.DurakApp.setModeConfig({ mode: 'solo', rules: { playerCount: 2, deckSize: 52, variant: 'perevodnoy', firstDiscard5: false } })`);
  await wait(200);
  assert.equal(await desk.client.eval(`document.querySelectorAll('#oppSeats .seat-chip').length`), 1);
  assert.equal(await desk.client.eval(`document.querySelectorAll('#deckMatrix .dm-cell').length`), 52);
  assert.equal(await desk.client.eval(`document.documentElement.scrollWidth > window.innerWidth + 1`), false, 'Desktop 52-card tracker overflow!');

  // ---- 2. Mobile 390x844 full-viewport + 4 tabs keep selected card + 0px overflow ----
  const mob = await openTab(url + '?lang=zh-TW');
  watchErrors(mob.client, 'mobile');
  await mob.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(600);
  const mOv0 = await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
  assert.ok(mOv0 <= 0, `Mobile table overflow: ${mOv0}px`);
  assert.equal(await mob.client.eval(`getComputedStyle(document.querySelector('.mobile-quick-bar')).display !== 'none'`), true);
  assert.ok(await mob.client.eval(`document.querySelector('.topbar').getBoundingClientRect().bottom <= document.querySelector('.pane-table').getBoundingClientRect().top + 6`), 'Mobile topbar must stay above table');

  // Load puzzle so seat 0 is guaranteed active human turn
  await mob.client.eval(`window.DurakApp.loadPuzzle('p3-pair-throwin')`);
  await wait(150);
  await mob.client.eval(`document.querySelector('#playerHand .card-btn').click()`);
  await wait(120);
  const selBefore = await mob.client.eval(`window.DurakApp.getState().selectedCard`);
  assert.ok(selBefore !== null && selBefore >= 0);

  for (const tabId of ['tabTracker', 'tabRecord', 'tabEval', 'tabTable']) {
    await mob.client.eval(`document.getElementById('${tabId}').click()`);
    await wait(120);
    const ov = await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(ov <= 0, `Mobile ${tabId} overflow: ${ov}px`);
  }
  assert.equal(await mob.client.eval(`window.DurakApp.getState().selectedCard`), selBefore, 'Mobile tab switch must preserve selected card');

  // ---- 3. Dual-window same-browser P2P (Host + Guest) ----
  const host = await openTab(url + '?lang=en');
  const guest = await openTab(url + '?lang=en');
  watchErrors(host.client, 'p2p-host');
  watchErrors(guest.client, 'p2p-guest');
  await wait(450);
  await host.client.eval(`window.DurakApp.setModeConfig({ mode: 'solo', rules: { playerCount: 4, deckSize: 36, variant: 'podkidnoy', firstDiscard5: true, throwInMode: 'neighbors' } })`);
  await host.client.eval(`window.DurakApp.startLocalP2P({ isHost: true, roomCode: 'DRK1', role: 'player' })`);
  await wait(500);
  await guest.client.eval(`window.DurakApp.startLocalP2P({ isHost: false, roomCode: 'DRK1', role: 'player' })`);
  await wait(600);
  const p2pH = await host.client.eval(`window.DurakApp.getState()`);
  const p2pG = await guest.client.eval(`window.DurakApp.getState()`);
  assert.equal(p2pH.room, 'DRK1');
  assert.equal(p2pG.room, 'DRK1');
  assert.equal(p2pG.handCount, 6, 'P2P guest must receive 6 private hand cards');
  assert.equal(p2pG.stockCount, 12, 'P2P 4P 36-card guest must see 12 sealed stock cards');

  // ---- 4. Extreme locales (de & ar RTL) ----
  const rtl = await openTab(url + '?lang=ar');
  watchErrors(rtl.client, 'ar-rtl');
  await rtl.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(450);
  assert.equal(await rtl.client.eval(`document.documentElement.dir`), 'rtl');
  assert.ok((await rtl.client.eval(`document.documentElement.scrollWidth - window.innerWidth`)) <= 0, 'Arabic RTL overflow on mobile');

  const de = await openTab(url + '?lang=de');
  watchErrors(de.client, 'de');
  await de.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(450);
  assert.ok((await de.client.eval(`document.documentElement.scrollWidth - window.innerWidth`)) <= 0, 'German overflow on mobile');

  // ---- 5. Standalone offline.html (file://) ----
  const offlineUrl = 'file:///' + join(rootDir, 'offline.html').replaceAll('\\', '/');
  const off = await openTab(offlineUrl);
  watchErrors(off.client, 'offline');
  await wait(450);
  assert.equal(await off.client.eval(`document.querySelectorAll('#playerHand svg.pcard-svg').length`), 6);

  assert.equal(errors.length, 0, 'Browser errors:\n' + errors.join('\n'));
  console.log(`PASS e2e-edge: desktop(1280x800,card=${Math.round(dInfo.handCardW)}px,side=${Math.round(dInfo.sideWidth)}px)=0px, mobile(390x844)=${mOv0}px, seat-label=OK, hit-test=OK, eval-pill-toggle=OK, result-close=OK, 2P/52C=OK, pass&play-curtain-hides-tracker=OK, transfer-btn=OK, qr-svg=${qrCheck.w}x${qrCheck.h}, undo/fwd/io=OK, p2p-dual-tab=OK, ar-rtl/de=0px, offline-file=OK, errors=0`);
} catch (err) {
  console.error('FAIL e2e-edge:', err);
  process.exitCode = 1;
} finally {
  for (const c of openClients) c.close();
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  server.closeAllConnections?.();
  server.close();
  await wait(250);
  try { rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
}
