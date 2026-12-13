# Stablecoin Rails Monitor

A public page that compares the largest USDT and USDC rails (one coin on one chain) on cost, speed, outages and size. It uses data measured once a day from real transfers and blocks. A second section measures how long USDC takes to move between chains with Circle's CCTP.

**Status:** in progress. USDT and USDC on Ethereum are live; the other rails follow. The full plan is in [issue 1](https://github.com/CryptoGeadas/stablecoin-rails-monitor/issues/1).

## How it works

- `build/daily.mjs` runs every day at 03:17 UTC (`.github/workflows/daily.yml`). It reads the previous full UTC day from the free SQD Portal, adds one row per rail to `history/rails.jsonl` and, on chains whose every block is read (Ethereum, Tron, BNB Chain, Arbitrum), one row per chain with its speed and outages to `history/chains.jsonl`, and writes the page data to `site/data/latest.json`. It also reads the incidents of the last 90 days from each chain's own status page, where one exists (Base, Solana, Arbitrum), into `history/incidents.json`.
- `site/` is a static page with no build step, deployed to GitHub Pages by `.github/workflows/deploy-pages.yml`.
- Each chain has its own reader in `build/readers/`, behind one interface. No API keys are used.
- Tests: `npm test` (Node 22 or later, no dependencies).
