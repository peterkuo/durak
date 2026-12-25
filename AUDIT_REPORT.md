# Durak (`durak`) v001 — 6-Gate Quality Audit Report

Date: 2026-12-25
Version: `v001`
Status: **All 6 Quality Gates PASSED** (ready for cooldown-deferred GitHub repository creation & Pages deployment)

## Gate Summary

| Gate | Suite | Result | Key Metrics |
| --- | --- | --- | --- |
| **Gate 1** | `tools/test-differential.mjs` | **PASS** | 432 full games across 9 rule configs (2/3/4P, Podkidnoy/Perevodnoy, 36/52-card, First-Discard-5, Neighbors/All), 64,566 plies, 2,047 transfers, 11,996 takes, 100% card conservation, strict lowest-trump opener & refill ordering, zero `-0` |
| **Gate 2** | `tools/test-properties.mjs` | **PASS** | 10/10 puzzles unique & solved by AI, 30/30 fair-vision isolation checks (0 hidden leakage), 3/3 `DURAK-RECORD v1` roundtrips (incl. `initialMatchScores`), terminal lock, `knownCards` tracking, negative-zero guard |
| **Gate 3** | `tools/calibrate-levels.mjs` | **PASS** | 2P Duplicate (180 games/pair): **L2>L1 81.7%**, **L3>L2 63.1%**, **L4>L3 75.0%**, **L5>L4 55.3%**, **L6>L5 56.9%** · 4P Duplicate (2H+2L): **L3>L1 +0.838 EV**, **L5>L2 +0.588 EV**, **L6>L3 +0.412 EV**, **L6>L1 +1.000 EV** · 0% illegal · P95 Latency: L1–L3 `0.01ms`, L4 `0.57ms`, L5 `1.46ms`, **L6 `2.65ms`** |
| **Gate 4** | `tools/test-mutation.mjs` | **PASS** | **12/12 (100% KILLED)** targeted P0/P1 mutants (trump beat, non-trump vs trump, First-Discard-5 cap, bottom trump position, refill order, transfer variant, neighbors throw-in filter, visibleState leak, feed-trump on take, known-card squeeze, `-0` guard, draw detection) |
| **Gate 5** | `tools/test-crypto-p2p.mjs` | **PASS** | 257-bit safe-prime SRA for `deckSize: 36` and `52`, Mode A private 6-card deal + Mode B bottom trump public flip & last-draw invariant, 3 tamper cases rejected, voluntary handover key export/import, spectator sanitizer, `taione-drk-` prefix & 90s reconnect window |
| **Gate 6a** | `node --test tools/verify.mjs` | **PASS** | **16/16** tests pass (18 locales complete, Chinese script-first detection, no duplicate IDs, zero `location.reload`/`localStorage`/`WebSocket`/`重做`/`讓子`, `offline.html` allowlist incl. R042 & feedback link, excludes `p2p-net.js`, GoatCounter isolation, `sw.js`/`preview.mjs` allowlist, `QrEncode` check, JS syntax) |
| **Gate 6b** | `tools/test-e2e-edge.mjs` | **PASS** | Headless Edge CDP: Desktop `1280×800` `0px` overflow, Mobile `390×844` `0px` overflow across 4 tabs keeping selected card, `2P/52C` layout, Pass & Play auto-fill humans & anti-peek curtain hiding tracker, Perevodnoy `Transfer` button, QR `<svg>` `184×184`, Undo/Forward & `#ioDialog` roundtrip, empty room Toast, dual-tab P2P (`6` private cards + `12` sealed stock cards), `ar` RTL `0px`, `de` `0px`, `file://` `offline.html`, **0 console/page errors** |
| **Bonus Lint** | `webapp-kit/tools/stability-lint.mjs durak` | **PASS** | Verified after `durak-core.js` `JSON.parse` guard (`0 error(s), 0 warn(s)`) |

## Poker Constitution Checklist (10/10)

1. Flexible human/AI mixing (2–4P, Lv.1–Lv.6): **Implemented & Verified**
2. Undo iron law (instant vs AI, consent between humans, `↶ 悔棋 │ ↷ 前進`): **Implemented & Verified**
3. Mental Poker 257-bit SRA (Mode A deal + Mode B bottom trump & refills + proof): **Implemented & Verified**
4. Human-ceiling fair-vision AI + L1–L6 calibration (`calibrate-levels.mjs`): **Implemented & Verified**
5. Real-time evaluation (`◎ 評估`, assist policy, no `讓子`): **Implemented & Verified**
6. Variant options synced end-to-end (Podkidnoy/Perevodnoy, 36/52, First-Discard-5, Neighbors/All): **Implemented & Verified**
7. Full record (`DURAK-RECORD v1` + paste restore) + showdown replay + 10 puzzles: **Implemented & Verified**
8. Dual-pane desktop + 4-tab mobile + Pass & Play anti-peek curtain (hides tracker): **Implemented & Verified**
9. Pure SVG cards + 4-color suits + 4 felt themes + separate cumulative scoreboards: **Implemented & Verified**
10. Pure leisure, zero real-money gambling: **Verified**
