# Durak Card Game (`durak`)

Play classic Eastern European **Durak** (Дурак) — both **Podkidnoy** (Throw-in) and **Perevodnoy** (Transferable) — offline or online with zero-trust Mental Poker encryption.

Live site (pending GitHub Pages publication): `https://peterkuo.github.io/durak/`
Public App Directory: `https://peterkuo.github.io/webApps/`

## Features

- **2–4 Players (Solo / Pass & Play / Online P2P)**: Mix humans and AI (Lv.1–Lv.6) freely at any table size.
- **Classic Rules & Variants** (synced across play record, share link, puzzles, P2P, and AI):
  - **Podkidnoy** (throw-in, default) or **Perevodnoy** (transfer unbeaten same-rank attacks to the next seat).
  - **36-card deck** (6–A, default) or **52-card deck** (2–A).
  - **First-Discard-5** Russian traditional opening cap toggle.
  - **Throw-in Scope**: defender's neighbors only (default) or all active seats.
- **Iconic Table UX**: Face-up horizontal bottom **trump card** protruding under the draw deck, up to 6 overlapping attack/defense pairs, pure-SVG cards with classic 2-color or colorblind-friendly **4-color suits**, and 4 eye-care felt themes.
- **Trump-First Card Tracker (`記牌`)**: 4×9 (36-card) or 4×13 (52-card) matrix with the **trump suit row pinned on top**, highlighting discarded cards, your hand, the public bottom trump card, and **publicly swallowed opponent cards**.
- **Fair Human-Ceiling AI & Real-Time `◎ Eval`**: Zero peeking at opponent hands or hidden stock order. Pre-drawn Common Random Numbers (CRN) rollouts + exact endgame alpha-beta minimax solver (L6 P95 = 2.65 ms).
- **Zero-Trust Encrypted P2P**: Pure-JS 257-bit safe-prime SRA Mental Poker (`deckSize: 36` or `52`), Mode A private 6-card deal + Mode B public bottom trump reveal & sequential refills + post-round proof verification, 4-char room code + QR, up to 8 read-only spectators, 90s reconnect window, and voluntary key handover to AI.
- **Records & 10 Classic Puzzles**: Export/import `DURAK-RECORD v1` (with direct paste restore), 10 curated tactical puzzles with shareable links and QR codes.
- **Undo Rule**: Instant unconditional undo against AI; human-to-human consent request in Pass & Play / P2P.
- **18 Languages, Offline & Free**: Zero ads, zero real money/gambling, zero external runtime CDN dependencies. Save a standalone `durak.html` via Help or `Ctrl+S` / `⌘S`.

## Install as App (Home Screen)

- **iPhone / iPad (Safari)**: Share → Add to Home Screen (enable Open as Web App if available).
- **Android (Chrome)**: More → Install app (or Add to Home screen).

## Development & Verification

```bash
node tools/offline.mjs
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/calibrate-levels.mjs
node tools/test-mutation.mjs
node tools/test-crypto-p2p.mjs
node --test tools/verify.mjs
node tools/test-e2e-edge.mjs
```

## Privacy & Analytics

All game state, preferences, and cumulative scores remain strictly on your device. On the public GitHub Pages origin only, one cookieless GoatCounter page view is recorded per visit with no URL parameters, room codes, or personal data. Feedback links open externally only when clicked.

## License

I write under the pen name **TaiOne**, which sounds like Taiwan. Released under the [MIT License](./LICENSE).
