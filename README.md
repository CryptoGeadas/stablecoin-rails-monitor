# Stablecoin Rails Monitor

A public page that compares the largest USDT and USDC rails (one coin on one chain) on cost, speed, outages and size. It uses data measured once a day from real transfers and blocks. A second section measures how long USDC takes to move between chains with Circle's CCTP.

**Status:** in progress. USDT and USDC on Ethereum are live; the other rails follow. The full plan is in [issue 1](https://github.com/CryptoGeadas/stablecoin-rails-monitor/issues/1).

## How it works

- `build/daily.mjs` runs every day at 03:17 UTC, with a second slot at 11:17 UTC (`.github/workflows/daily.yml`). It reads the previous full UTC day from the free SQD Portal, adds one row per rail to `history/rails.jsonl` and one row per chain with its speed and outages to `history/chains.jsonl` (every block on Ethereum, Tron, BNB Chain and Arbitrum; sampled blocks on Base and Solana, read in full only where something looks wrong, with Base's samples from its public RPC), and writes the page data to `site/data/latest.json`. It also reads the incidents of the last 90 days from each chain's own status page, where one exists (Base, Solana, Arbitrum), into `history/incidents.json`.
- The rail list follows one rule (`build/raillist.mjs`): a USDT or USDC rail joins at $2 billion of supply and leaves after 30 days in a row below it. Supply is read once a day from DefiLlama into `history/supply.jsonl`. A rail over the line without a reader is listed as "Not measured" with the reason.
- Each run reads only what is still missing for the day (a chain's fees or its speed and outages), so the second slot does nothing when the first finished. To fill a missed day, start the workflow by hand with that day.
- Each day's rows are checked before they are written (`build/checks.mjs`): empty samples, impossible values and very large jumps are refused. A rail that was not updated keeps its last good data and shows "Data from [date]". If a jump is a real change in fees, start the workflow by hand with `accept_jump` set to the rail.
- Problems go to one "Daily update problems" issue with the `pipeline` label (`build/alert.mjs`). It closes itself after a clean run. To test it, start the workflow by hand with `fail_chain` set to a chain name.
- `site/` is a static page with no build step, deployed to GitHub Pages by `.github/workflows/deploy-pages.yml`.
- Each chain has its own reader in `build/readers/`, behind one interface. No API keys are used.
- Tests: `npm test` (Node 22 or later, no dependencies).
