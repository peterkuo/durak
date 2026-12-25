# 杜拉克 (`durak`) 專案知識庫

> 專案隔離筆記，僅收錄杜拉克專屬設計真相、規則細節與開發踩坑。跨撲克家族原則請參見 `C:\projects\webApp\webapp-kit\docs\KNOWLEDGE-POKER.md`。

## 🎯 第一層：願景、憲法與真人原話（神聖不可動區）

- 東歐與俄語區第一國民攻防撲克「杜拉克（Durak / Дурак）」，撲克牌類家族第 24 款作品。
- 嚴守撲克家族 10 項憲法核對清單（以 `big-two` 為母版、真人不夠 AI 補、悔棋鐵律、Mental Poker SRA 加密、人類天花板 AI＋◎ 評估、變體規則選項化全鏈路同步、DURAK-RECORD v1＋10 題題庫、桌機單頁雙欄＋手機 4 輕分頁＋同機防偷窺遮罩、純 SVG 牌面與多局計分板、純休閒零賭博）。
- 本次遵循「GitHub 建倉冷卻策略」：完成 6 道品質驗收與本機 `main` 初始提交，暫不執行 `gh repo create`。

## 💡 第二層：給人看的技術真相與決策依據

1. **公平視野下的 Transfer（轉嫁）判定陷阱**：
   - `getVisibleState(state, viewerSeat)` 會將他家手牌清空為 `[]`，因此 `nextActiveSeat`、`prevActiveSeat`、`getEligibleThrowerSeats` 與 `canTransferWithCard` **絕對不能讀 `state.hands[s].length`**，必須一律透過 `handCountOf(state, s)` 優先讀取 `state.handCounts[s]`，否則轉嫁杜拉克在 AI 視野下會靜默消失。
2. **早中期短輪換 Bout-Aware CRN 遠勝長局 Rollout**：
   - 杜拉克牌庫很厚時（`stockCount > 8`），多抽 1 張牌會位移後續整疊隨機牌序，導致 44 步長局 rollout 充滿「抽牌賭場雜訊」，甚至掩蓋「禁送王牌補刀（p7）」「轉嫁反殺（p4）」的真實優勢。
   - 改採「**牌庫厚時模擬 1 輪結算 EV（零抽牌雜訊）＋殘局零牌庫時跑完整局 CRN 與精確 Alpha-Beta Minimax**」，並搭配 `fastCloneState` 與 `tableRankMask` 位元遮罩後，不只 10/10 題庫一次全解，L6 單步 P95 更壓至 **2.65ms**，`L5>L4 55.3%`、`L6>L5 56.9%`。
3. **Mental Poker Bottom Trump 壓軸協議（Mode B 擴充）**：
   - 杜拉克規定開局就必須公開牌庫最底張作為王牌花色，且該張牌必須是**最後一張被抽走的牌**。本次在 `mental-poker.js` 新增 `flipBottomTrump()`（立即公開 `publicStock[last]` 單槽金鑰）與 `drawNextPrivateCard(ownerId)`（逐張解密補牌，遇底張槽位時回傳已知王牌並標記 `wasPublicTrump: true`），完整維持 36 / 52 張雙射與局後零信任驗牌。
4. **P2P 房主預留 2 號位與 `state_sync` 封存牌庫防護**：
   - 房主建立房間若立刻讓 AI 佔滿並開打，會搶先偷走尚未加入玩家的開局動作；修正為 `p2p` 預設預留座位 1 給連線玩家，且 `peerSeatMap.size === 0` 時暫緩 AI 行動。
   - `applyRemoteSync` 接收 `playerState.stock = []` 時，`Array.isArray([])` 為 `true`，不可覆蓋 `stockCount`，須同時檢查 `raw.stock.length === Number(msg.stockCount)` 才還原為等長封存陣列。

## ⭐ 第三層：核心決策與踩坑解法

- **10 題經典題庫設計**：涵蓋最小防守、策略性全收保王牌、對子誘殺、轉嫁反殺、連環轉嫁、殘局記牌壓制（`knownCards`）、禁送王牌補刀、精確脫身、首輪限 5 張與 52 張大局，全數通過無重複牌檢查與 L6 驗證。
- **記牌頁王牌置頂高亮**：`4×9`（36 張）或 `4×13`（52 張）矩陣將王牌花色固定於第 1 列並金框標示，公開吞牌與抽走底張的對手明牌以 `P1–P4` 紅徽章即時醒目標示；同機防偷窺遮罩開啟期間同步清空記牌矩陣防止偷看。
- **`download.js` 與 `verify.mjs` mock 相容**：`verify.mjs` 的 `download.js` 單元測試 mock 物件未實作 `getAttribute`，維持 `offlineLink?.href` 寫法即可相容。

## 📥 第四層：近期收件區

- 2026-12-25：完成 `v001` 完整實作、6 道品質驗收與 `stability-lint` 零錯誤零警告，待冷卻期結束由總控窗口補建倉並同步 `webApps`。
