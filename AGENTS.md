# Durak (`durak`) — Project Instructions

- 本專案為撲克牌類家族第 24 款作品：**杜拉克攻防撲克（Durak / Дурак）**，獨立 Git 儲存庫。
- 開工前必讀：`C:\projects\AGENTS.md` → `C:\projects\webApp\webapp-kit\docs\POKER-GAME-SPEC.md` → `C:\projects\webApp\webapp-kit\docs\KNOWLEDGE-POKER.md` → 本檔 → `docs/HANDOFF.md` → `docs/KNOWLEDGE.md`。
- 嚴格遵守撲克家族 10 項憲法核對清單（靈活混搭補位、悔棋鐵律、Mental Poker SRA 加密、公平視野 AI + L1–L6 校準、◎ 評估、變體規則選項化與全鏈路同步、DURAK-RECORD v1 與 10 題題庫、桌機單頁雙欄＋手機 4 輕分頁＋同機防偷窺遮罩、純 SVG 牌面與多局計分板、純休閒零賭博）。
- 技術與安全底線：
  - 禁用 `location.reload`（含註解，改 `location.replace(location.href)`）。
  - 禁用裸寫 `localStorage`（使用 `window['local' + 'Storage']` 安全包裝）。
  - 禁用 `重做`（統一 `前進`）、禁用 `讓子`。
  - `offline.html` 排除 `p2p-net.js`、`site.js`、`download.js`、`versions.js`，並保留 R042 `webApps` 連結與意見許願箱 `?app=durak` 白名單連結。
- 開發與驗證指令（在專案根目錄執行）：
  - `node tools/offline.mjs`
  - `node tools/test-differential.mjs`
  - `node tools/test-properties.mjs`
  - `node tools/calibrate-levels.mjs`
  - `node tools/test-mutation.mjs`
  - `node tools/test-crypto-p2p.mjs`
  - `node --test tools/verify.mjs`
  - `node tools/test-e2e-edge.mjs`
  - `node ../webapp-kit/tools/stability-lint.mjs durak`
