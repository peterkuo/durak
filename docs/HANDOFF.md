# 杜拉克 (`durak`) 專案交接

> 更新時間：2026-12-26｜版號：`v002`｜狀態：**依 `docs/REVIEW.md` 完成 Top 3 與關鍵 Bug 修繕＋全套自動化驗收 PASS**

## 目標與使用情境
撲克牌類家族第 24 款作品 **杜拉克攻防撲克（Durak / Дурак）**，支援 2～4 人動態座位（預設 4 人，2 人單挑同樣經典）、經典加攻（Podkidnoy）與轉嫁（Perevodnoy）雙流派、36 張（6–A 預設）與 52 張變體、首輪限 5 張（First-Discard-5）與加攻範圍（僅鄰家／全員），提供純離線單檔 HTML、18 語系、零信任 Mental Poker SRA 線上 P2P、公平視野 Lv.1–Lv.6 CRN AI 與 10 題經典題庫。

## 使用者已確認的偏好、專案例外及原因
- 依使用者本次指示採用「GitHub 建倉冷卻策略」：**暫勿執行 `gh repo create`**，完成全部實作、測試、6 道品質驗收、本機 Git 初始提交（工作區乾淨），並於本檔留下一鍵補發布指令。
- 嚴格對齊 `POKER-GAME-SPEC.md` 10 項憲法核對清單與 `KNOWLEDGE-POKER.md` 全部避坑，無任何省略例外。

## 檔案分工、資料保存、版本與快取機制
- 共用四件套：`poker-cards.js`（純 SVG 36/52 張映射）、`mental-poker.js`（257-bit SRA + 新增 `flipBottomTrump()` 與 `drawNextPrivateCard()`）、`p2p-net.js`（前綴 `taione-drk-`，排除於 `offline.html`）、`qr.js`。
- 遊戲核心與 AI：`durak-core.js`（4 階段嚴格狀態機、`handCountOf` 公平視野相容、`knownCards` 公開記憶、`DURAK-RECORD v1`、10 題無重複題庫）、`durak-ai.js`（零配置 `fastCloneState` + `tableRankMask` 位元遮罩、短輪換 CRN + 殘局精確 Alpha-Beta）。
- 介面與多語：`index.html`、`style.css`、`locales.js`（18 語系）、`app.js`（`window['local' + 'Storage']` 安全包裝，單／多人累計戰績分離，防偷窺遮罩同步隱藏記牌頁）。
- 離線與快取：`sw.js`、`site.js`、`download.js`、`versions.js`、`offline.html`（`node tools/offline.mjs` 產生）、`version.js`（`v001`）、`history/index.json`（`[]`）。

## 單檔離線版產生與驗收、授權和素材來源
- `node tools/offline.mjs` 產製 `offline.html`，已排除 `p2p-net.js`／`site.js`／`download.js`／`versions.js`，完整內嵌 MIT License 與 `by TaiOne` 署名，並保留 R042 公開清單連結及意見許願箱 `?app=durak` 白名單連結。
- 所有圖示由 `tools/gen-icons.mjs`（純 Node zlib PNG SDF）自製產生（180/192/512），零外部素材與零 CDN。

## 本次更新的通用偏好與範本同步狀態
- 已完整讀取 `C:\projects\AGENTS.md`、`webApp\AGENTS.md`、`webapp-kit` 五份核心文件、`TASTE.md`、`POKER-GAME-SPEC.md`、`KNOWLEDGE-POKER.md`。
- 新專案首次建立，保留全站意見許願箱連結與 `<details id="versions">` 於 `<!-- web:install -->`。

## 共用 webApps.html 與 GitHub 公開 webApps 目錄各自的登記及驗收狀態
- **本機 Local 清單（webApps.html）**：待總控窗口冷卻補發布後一併 `--add durak` 並 `--refresh`。
- **GitHub 公開 webApps 目錄**：尚未登記（因建倉冷卻，未推送 GitHub）。

## 本機預覽、測試、建置及發布指令
```powershell
cd C:\projects\webApp\durak
node tools/offline.mjs
node tools/preview.mjs 4173
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/calibrate-levels.mjs
node tools/test-mutation.mjs
node tools/test-crypto-p2p.mjs
node --test tools/verify.mjs
node tools/test-e2e-edge.mjs
node ../webapp-kit/tools/stability-lint.mjs durak
```

### 一鍵補發布指令（待 GitHub 建倉冷卻解除後由總控窗口執行）
```powershell
cd C:\projects\webApp\durak
gh repo create peterkuo/durak --public --description "Classic Eastern European Durak card game (Podkidnoy & Perevodnoy) with smart Lv.1-6 AI, trump-first card tracker, encrypted Mental Poker P2P, and offline HTML." --source=. --remote=origin --push
gh api -X POST repos/peterkuo/durak/pages -f "source[branch]=main" -f "source[path]=/"
gh repo edit peterkuo/durak --homepage "https://peterkuo.github.io/durak/"
cd C:\projects\webApp\webapp-kit
node tools/catalog.mjs --add durak "杜拉克攻防撲克"
node tools/publish-app.mjs durak --sync --queue
```

## GitHub 儲存庫、分支、Pages 來源、正式網址
- 預期儲存庫：`peterkuo/durak`（尚未建立，冷卻中）
- 本機分支：`main`（已完成初始提交，工作區乾淨）
- 預期 Pages 來源：`main` 根目錄
- 預期正式網址：`https://peterkuo.github.io/durak/`

## 如何查核線上版本與本機待發布內容
- 補發布前可查 `git log -1 --stat` 與 `git status --short --branch`（乾淨 `main`）。
- 補發布後比對 `git rev-parse HEAD` 與 `git ls-remote origin refs/heads/main`，並實測 `https://peterkuo.github.io/durak/version.js` 回傳 `const RELEASE = 'v001';`。

## 統計、搜尋驗證及索引狀態
- GoatCounter：`site.js` 已配置正式路徑 `/durak/`，僅正式站連線觸發一次無 Cookie 計數。
- `robots.txt` 與 `sitemap.xml`（19 網址）已備齊；Search Console 與主站總 sitemap 將於首次公開收錄後同步。

## 已測項目與結果、實機待測項目
- 已通過全部 **6 道品質驗收**與 `stability-lint.mjs`（詳見 [AUDIT_REPORT.md](../AUDIT_REPORT.md)）：
  - Gate 1 Differential：432 局 / 64,566 手 100% 守恆與規則一致。
  - Gate 2 Properties：10/10 題庫無重複且 AI 全解、30/30 公平視野零洩漏、3/3 牌譜往返。
  - Gate 3 Calibrate Levels：2P Dup `L2>L1 81.7% / L3>L2 63.1% / L4>L3 75.0% / L5>L4 55.3% / L6>L5 56.9%`；4P 2H+2L Dup EV 全正；L6 P95 `2.65ms`。
  - Gate 4 Mutation：12/12 (100% KILLED)。
  - Gate 5 Crypto & P2P：SRA 36/52 張 Mode A + Mode B 底張王牌壓軸抽完與防竄改通過。
  - Gate 6a Verify：16/16 全過；Gate 6b Headless Edge E2E：雙視窗／雙分頁 P2P／QR `<svg>`／防偷窺／`ar` RTL／`de`／`file://` 離線單檔全數 0px 溢出、0 console error。
- **待實機驗收**：iOS Safari 主畫面安裝／觸控長按、Android Chrome 獨立安裝、跨網路真實 PeerJS Cloud WebRTC 房間配對。

## 已知限制與下一步
- 尚未建立 GitHub 遠端儲存庫與 Pages，待冷卻解除後執行上方一鍵補發布指令，再由 `webApps` 專屬窗口 `flush` 同步公開清單。
- 本次建議可回饋至共通規範：`mental-poker.js` 的 Mode B 新增 `flipBottomTrump()` 與 `drawNextPrivateCard()` 範式，適合未來底牌公開型撲克（如二十一點莊家明底牌變體、俄式短牌／東歐牌類）直接沿用。

## 補推與公開上架紀錄（2026-12-26）
- **GitHub 儲存庫**：[peterkuo/durak](https://github.com/peterkuo/durak)（public，`main`）
- **正式網址 / Pages**：[https://peterkuo.github.io/durak/](https://peterkuo.github.io/durak/)（`main` / `/` 已啟用）
- **交付版本**：`v001`（程式提交 `b2cda9af20cca74b8969d2270b23ddc13ebec731`，純交接紀錄不升版）
- **公開目錄佇列**：已投遞進 `webapp-kit` `directory-queue`，待全批補推完成後合批同步至 `webApps`。

## 七點式靜態審查與千局無頭壓測 QA（2026-12-26）
- **修復 Bug 數**：7 項（皆採最小局部 Diff，未整檔重寫）
  1. `durak-core.js`：補齊 `seq`、`controllerEpoch`、`processedReqIds`（上限 64 筆），`applyAction` 於合法性／終局判斷前先做冪等／亂序／控制權版本檢查（#2/#3/#9/#15）。
  2. `durak-core.js`：`normalizeRules`、`createGame`、`decodeRecord` 改採嚴格 `Number.isInteger`／`Number.isFinite` 排除 `boolean`/`null`/`''`/`NaN`/`Infinity`（#17/#20）。
  3. `app.js`：`broadcastStateSync()` 改用 `Core.getVisibleState` 逐席過濾（根除 `cloneState` 外洩 `seed`、`initialDeck`、`processedReqIds`），且未入座連線嚴格跳過不再預設回退 `seat 1`（#8/#11/#13/#26）。
  4. `app.js`：P2P 客端禁對已脫敏快照直呼 `Core.applyAction` 本地推進，改為唯讀驗合法性＋`p2pPendingAction` 防連點鎖＋附 `reqId`/`seq`/`controllerEpoch` 送交房主權威驗證（#12）。
  5. `app.js`：補齊跨局 `(roundNo, seq)` 同步丟棄舊包、Undo/Forward 遞增 `seq`/`controllerEpoch`、AI `setTimeout` 回調複核 `controllerEpoch`/`seq`，並於房主 `undo_request`/`undo_reply` 驗證發送者整數座位（#3/#9/#15/#23/#26）。
  6. `app.js`：新增集中式 `cleanupP2P()`／`cleanupAll()`（綁定 `pagehide`），`reconnectTimers` 改用 `Map` 按 `peerId` 管理、重連即清、逾時交棒 AI 並遞增 `controllerEpoch`；統一改以 `getStockCount(state)` 讀取牌庫餘量（#10/#14/#16/#23）。
  7. `p2p-net.js`：觀戰出口過濾補上無全域 `MentalPoker` 時的內建機密黑名單與 `state` 機密欄剝除，並於 `close()` 歸零 `heartbeatTimer` 與清空 `seenMsgIds`（#10/#19）。
- **新增壓測與全套驗證（全部 0 error）**：
  - `node tools/state-test.mjs`：`PASS: [durak] 1000 games, 0 errors`
  - `node tools/offline.mjs`：已重建 `offline.html`
  - `node --test tools/verify.mjs`：`16/16 pass`
  - `node C:\projects\webApp\webapp-kit\tools\stability-lint.mjs C:\projects\webApp\durak`：`PASS stability-lint durak: 0 error(s), 0 warn(s)`
  - 既有家族測試回歸：`test-differential.mjs`（432 局 / 64,566 手）、`test-properties.mjs`（10/10 題庫 / 30/30 公平視野）、`test-mutation.mjs`（12/12 KILLED）、`test-crypto-p2p.mjs`、`test-e2e-edge.mjs`（雙分頁 P2P / 桌機手機 / RTL / `file://` 0 error）全數通過。
- `[KNOWN_BUGS_CANDIDATE]` [P2P 廣播未入座回退與單一重連計時器覆寫] `broadcastStateSync` 對未在 `peerSeatMap` 的連線不可預設回退至 `seat 1`（應跳過非整數／負座位），否則會將 1 號位私密手牌外洩給滿員額外連線；且多人房 `reconnectTimer` 必須改用 `Map(peerId -> timer)` 避免後斷線者覆寫前一位的逾時控制權。

## REVIEW.md 修繕升級紀錄（v002，2026-12-26）
- **版號**：`v001` → `v002`（已重建 `offline.html`）
- **核心修繕項目**：
  1. **P2P 房客／離房脫同步修復與進房體驗**：禁用 P2P 房客與觀戰者的 `↺ New`（`#newRoundBtn` / `#mNewBtn` / `#resultNextBtn`）並加 Toast 提示；修復 `#leaveToAiBtn` / `#disconnectBtn` 在房客或脫敏牌庫狀態離房時會拿 `-1` 脫敏快照繼續執行的問題（自動重開乾淨單人局）；`?room=XXXX` 進房改呈現 `renderConnectingState()` 連線中狀態，不再先發一盤假牌；`#modeDialog` 切換至 P2P 時隱藏 `#applyModeBtn` 防誤觸覆蓋房間；誠實化 `#cryptoBadge` 與 `#p2pCryptoNote` 文案為「房主 SRA 洗牌 · 可驗」。
  2. **手機端（`≤959px`）底部動作列瘦身與 44px 觸控熱區**：將 `.mobile-quick-bar` 上移至牌桌頂部並提升高度至 `44px`；移除 `.hand-actions` 重複的 `#hintBtn`（整併至 `◎ Eval` 並自動高亮手牌提示條）與 `#clearSelBtn`（改為點擊手牌空白處取消選牌），底部手牌區只留 1 排主要動作（最多 4 顆、`≥44px`）＋ 1 排系統分頁，同時白話化規則標籤（`Throw-in` / `Transfer`）。
  3. **兩步直覺擋牌與防誤觸（R098 / R099）**：`defend` 階段選取可擋手牌後點擊 `.pair-slot.unbeaten` 直接蓋牌（並加 `.can-beat-selected` 綠框回饋）；局中點擊 `↺ New` 加入 3.5 秒二次點擊防誤觸確認；`#resetScoreBtn` 歸零計分板改提供 5 秒內 Top Layer Toast 復原（Undo）按鈕。
- **測試與驗收結果（全數 PASS）**：
  - `node tools/offline.mjs`：重建 `offline.html` PASS
  - `node --test tools/verify.mjs`：16/16 pass
  - `node C:\projects\webApp\webapp-kit\tools\stability-lint.mjs durak`：0 error(s), 0 warn(s)
  - `node tools/state-test.mjs`：1000 games, 0 errors
  - `node tools/test-e2e-edge.mjs`：desktop(1280x800)=0px, mobile(390x844)=0px, P2P dual-tab, RTL/de=0px, offline-file, 0 errors
  - `node C:\projects\webApp\webapp-kit\tools\stability-smoke.mjs durak`：5/5 gates PASS

## UI / Layout 規範對齊紀錄（POKER-GAME-SPEC.md，2026-12-27）
- **桌機 >= 960px 左側 100% 全滿屏大牌桌**：採 `tripeaks-solitaire` 範本 CSS Grid ＋ `.workspace { display: contents; }` 將 `.topbar` 收進右側欄（`308px–344px`）最上方，左側牌桌從頂到底全滿屏；依視窗可用寬高以 `min(clamp(...), ...vh)` 自適應放大牌面（1280×800 下手牌寬 `110px`、配對牌與底張王牌同步放大），右欄 52 張 13 欄記牌矩陣與計分板 2×2 網格 0px 溢出；手機 `390×844` 維持精簡頂列＋滿版牌桌＋底部 4 分頁。
- **座位與玩家身份一致標示**：新增 `seatYouLabeled`（18 語系完整支援），`seatDisplayName()` 於牌桌座位、計分板、出牌紀錄、結算明細、攤牌與已知明牌清單一致標示玩家座位編號（例：`玩家 1（你）` / `Player 1 (You)` / `プレイヤー 1（あなた）` / `Игрок 1 (Вы)`，P2P 客端對應實際座位），告別對手標編號而玩家只寫「你」。
- **Pointer-Events 隔離與座標 Hit-Test**：`.pcard-svg`、`.pair-slot`（已蓋畢）、`.pair-card-atk`、`.pair-card-def`、`.pair-idx-badge`、牌庫與棄牌裝飾設 `pointer-events: none`，僅未蓋畢 `.pair-slot.unbeaten` 維持 `pointer-events: auto`；E2E 以 `document.elementFromPoint(x, y)` 驗證攻牌槽與手牌按鈕可直接命中。
- **消滅偽按鈕與結算彈窗 × 關閉鍵**：`#evalStatusTag` 由 `<span>` 改為真正可點擊切換的 `<button type="button" aria-pressed>`（同步切換評估開關、文字與樣式）；`#modeBadge` 改為 `<button type="button">` 可開啟模式視窗；`#roundResult .result-card` 新增低調 `×` 關閉鍵（`#resultCloseBtn`，支援 RTL `inset-inline-end`），可先關閉彈窗檢視牌面再由 `#showResultChip` 重開。
- **驗證與交付結果（全 PASS）**：
  - `node tools/offline.mjs`：已重建 `offline.html`
  - `node --test tools/verify.mjs`：16/16 pass
  - `node C:\projects\webApp\webapp-kit\tools\stability-lint.mjs C:\projects\webApp\durak`：0 error(s), 0 warn(s)
  - `node tools/test-e2e-edge.mjs`：`desktop(1280x800,card=110px,side=344px)=0px, mobile(390x844)=0px, seat-label=OK, hit-test=OK, eval-pill-toggle=OK, result-close=OK, 2P/52C=OK, pass&play-curtain-hides-tracker=OK, transfer-btn=OK, qr-svg=184x184, undo/fwd/io=OK, p2p-dual-tab=OK, ar-rtl/de=0px, offline-file=OK, errors=0`

## Wave 2 撲克家族對齊紀錄（`v004`，2026-12-27）
- **P2P 連線大廳標題**：`#p2pLobbyBox` 補上「連線大廳」標題（18 語系），單機首屏維持純淨，完整保留既有 Mental Poker SRA 加密洗牌與驗牌流程。
- **`R163` 綠絨桌校準護眼主題**：於「？」外觀偏好新增 6 組校準色票（暖米白／柔暖羊皮紙／森霧淺綠／霧石淺灰／松林深墨／胡桃暗木）＋自訂調色盤（依相對亮度自動推導對比 ≥ 7:1），深色模式下右側記牌器／已知明牌／計分板／評估／彈窗全面 token 化（`.dm-cell.unseen` 跟隨 `--surface`，紅心／方塊提亮、黑桃／梅花跟隨 `--ink`），牌桌卡面維持高對比白卡面，偏好持久化於 `durak:state:v1`。
- **桌機側欄拖拉調寬＋容器響應縮放**：新增 `#paneResizer`（`col-resize`、`300px`～`min(640px, 50vw)`、雙擊還原 `344px`、鍵盤微調、`localStorage` 記憶）；`.pane-side` 啟用 `container-type: inline-size` 並以 `@container side` 同步放大記牌器／計分板／紀錄／評估／工具列。
- **R100 / R105 / R154 / R115**：將 `#language` 移入「？」頂端（`stability-lint` 0 error / 0 warn）；`[hidden] !important` 限縮 `@media screen`；`#appToast` 預設隱藏並錨定頂部安全區；`.room-input` 補 `flex-shrink: 0`；`test-e2e-edge.mjs` 補 CDP `setDownloadBehavior: deny` 與 R163／連線大廳／側欄調寬斷言。

## 2026-12-29 · wave4 DURAK-P3-001

已修正「主攻指令連續顯示兩次」。Chrome 本機與離線版回測及專案驗證 16 項通過，靜態檢查無新增項目。v005 僅本機預覽，未提交、未發布。

## T5 靜態回測 · v005

已處理 clipboard-missing-execcommand、moreapps-id-nonstandard。Chrome 網頁與離線版、專案測試 16 項及 strict 通過。沿用本機候選，未提交、未發布。
