// The rails that can be read and the reader behind each chain. Which of them are on the page
// follows from their supply (raillist.mjs).
// Adding a chain = adding its reader here; nothing else in the build knows the source.
import { makeEvmReader } from "./readers/evm.mjs";
import { makeArbitrumL1Gas } from "./readers/arbitrum-l1.mjs";
import { makeTronReader } from "./readers/tron.mjs";
import { makeSolanaReader } from "./readers/solana.mjs";
import { makeSpeedReader } from "./outages.mjs";
import { makeCctpReader } from "./readers/cctp.mjs";
import { makeBaseSpeedReader, makeSolanaSpeedReader } from "./sampled-outages.mjs";

// Speed and outages from every block header of the day (outages.mjs): Ethereum, Tron, BNB Chain
// and Arbitrum. Base and Solana from sampled headers, read in full only where something is wrong
// (sampled-outages.mjs).
const speed = (dataset, type = "evm") => makeSpeedReader({ dataset, type });

// A chain's reader: its speed reader and its fee reader (make, with opts). opts.rails holds every
// rail it can read. waiting: true = not on the list until its supply reaches the line
// (raillist.mjs), so a rail can join with no change here. only(ids) → the same reader for those
// rails alone, so a rail that is off the list costs no reading.
function chainReader(speedReader, make, opts) {
  const build = (rails) => ({ ...make({ ...opts, rails }), readSpeed: speedReader.readSpeed });
  const all = build(opts.rails);
  return {
    ...all,
    rails: all.rails.map((r, i) => ({ ...r, ...(opts.rails[i].waiting ? { waiting: true } : {}) })),
    only: (ids) => build(opts.rails.filter((r) => ids.includes(r.id))),
  };
}

export const READERS = [
  chainReader(speed("ethereum-mainnet"), makeEvmReader, {
    chain: "Ethereum",
    dataset: "ethereum-mainnet",
    gasCoin: "coingecko:ethereum",
    rails: [
      { id: "usdt-ethereum", coin: "USDT", token: "0xdac17f958d2ee523a2206206994597c13d831ec7" },
      { id: "usdc-ethereum", coin: "USDC", token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
    ],
  }),
  chainReader(speed("binance-mainnet"), makeEvmReader, {
    chain: "BNB Chain",
    dataset: "binance-mainnet",
    gasCoin: "coingecko:binancecoin",
    sponsored: true, // about 6% of transfers have a gas price of 0, paid by a sponsor: left out
    rails: [
      { id: "usdt-bnb", coin: "USDT", token: "0x55d398326f99059ff775485246999027b3197955" },
      { id: "usdc-bnb", coin: "USDC", token: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", waiting: true },
    ],
  }),
  chainReader(speed("arbitrum-one"), makeEvmReader, {
    chain: "Arbitrum",
    dataset: "arbitrum-one",
    gasCoin: "coingecko:ethereum",
    l1Gas: makeArbitrumL1Gas(), // the gas used holds an L1 part, read from public Arbitrum nodes
    rails: [
      { id: "usdc-arbitrum", coin: "USDC", token: "0xaf88d065e77c8cc2239327c5edb3a432268e5831" },
      { id: "usdt-arbitrum", coin: "USDT", token: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", waiting: true },
    ],
  }),
  chainReader(makeBaseSpeedReader({ dataset: "base-mainnet" }), makeEvmReader, {
    chain: "Base",
    dataset: "base-mainnet",
    gasCoin: "coingecko:ethereum",
    l1Fee: true, // the fee includes the L1 fee
    rails: [{ id: "usdc-base", coin: "USDC", token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
  }),
  chainReader(speed("tron-mainnet", "tron"), makeTronReader, {
    chain: "Tron",
    dataset: "tron-mainnet",
    gasCoin: "coingecko:tron",
    rails: [{ id: "usdt-tron", coin: "USDT", contract: "41a614f803b6fd780986a42c78ec9c7f77e6ded13c" }],
  }),
  chainReader(makeSolanaSpeedReader({ dataset: "solana-mainnet" }), makeSolanaReader, {
    rails: [
      { id: "usdt-solana", coin: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" },
      { id: "usdc-solana", coin: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
    ],
  }),
];

// CCTP: one reader per source chain (readers/cctp.mjs). Ethereum and Arbitrum are read for the
// whole day; Base in 24 windows of 10 minutes and Solana in 24 windows of 3 minutes, one each hour,
// because a full-day read of these two is too slow.
export const CCTP_READERS = [
  makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }),
  makeCctpReader({ source: "Arbitrum", dataset: "arbitrum-one" }),
  makeCctpReader({ source: "Base", dataset: "base-mainnet", windows: 24, windowSeconds: 600 }),
  makeCctpReader({ source: "Solana", dataset: "solana-mainnet", windows: 24, windowSeconds: 180 }),
];

// Every rail with a reader: [{ id, chain, coin, waiting?, measuresNewWallet?, newWalletEst?, burnPrice?, outages? }] in page order;
// measuresNewWallet on chains whose reader measures the cost to a new wallet; newWalletEst where
// that method is not proven yet (the reader's own flag: Tron today), so the page marks it "est."; burnPrice
// on Tron, whose cost is the full price, paid with no staked or rented energy; outages on chains
// whose speed and outages are read
export const RAILS = READERS.flatMap((r) => r.rails.map(({ id, coin, waiting }) => ({ id, chain: r.chain, coin, ...(waiting ? { waiting: true } : {}), ...(r.measuresNewWallet ? { measuresNewWallet: true } : {}), ...(r.measuresNewWallet && r.newWalletEst ? { newWalletEst: true } : {}), ...(r.burnPrice ? { burnPrice: true } : {}), ...(r.readSpeed ? { outages: true } : {}) })));
