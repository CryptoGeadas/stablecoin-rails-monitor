// The rails the page shows and the reader behind each chain.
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
const withSpeed = (speedReader, reader) => ({ ...reader, readSpeed: speedReader.readSpeed });

export const READERS = [
  withSpeed(speed("ethereum-mainnet"), makeEvmReader({
    chain: "Ethereum",
    dataset: "ethereum-mainnet",
    gasCoin: "coingecko:ethereum",
    rails: [
      { id: "usdt-ethereum", coin: "USDT", token: "0xdac17f958d2ee523a2206206994597c13d831ec7" },
      { id: "usdc-ethereum", coin: "USDC", token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
    ],
  })),
  withSpeed(speed("binance-mainnet"), makeEvmReader({
    chain: "BNB Chain",
    dataset: "binance-mainnet",
    gasCoin: "coingecko:binancecoin",
    sponsored: true, // about 6% of transfers have a gas price of 0, paid by a sponsor: left out
    rails: [{ id: "usdt-bnb", coin: "USDT", token: "0x55d398326f99059ff775485246999027b3197955" }],
  })),
  withSpeed(speed("arbitrum-one"), makeEvmReader({
    chain: "Arbitrum",
    dataset: "arbitrum-one",
    gasCoin: "coingecko:ethereum",
    l1Gas: makeArbitrumL1Gas(), // the gas used holds an L1 part, read from public Arbitrum nodes
    rails: [{ id: "usdc-arbitrum", coin: "USDC", token: "0xaf88d065e77c8cc2239327c5edb3a432268e5831" }],
  })),
  withSpeed(makeBaseSpeedReader({ dataset: "base-mainnet" }), makeEvmReader({
    chain: "Base",
    dataset: "base-mainnet",
    gasCoin: "coingecko:ethereum",
    l1Fee: true, // the fee includes the L1 fee
    rails: [{ id: "usdc-base", coin: "USDC", token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
  })),
  withSpeed(speed("tron-mainnet", "tron"), makeTronReader({
    chain: "Tron",
    dataset: "tron-mainnet",
    gasCoin: "coingecko:tron",
    rails: [{ id: "usdt-tron", coin: "USDT", contract: "41a614f803b6fd780986a42c78ec9c7f77e6ded13c" }],
  })),
  withSpeed(makeSolanaSpeedReader({ dataset: "solana-mainnet" }), makeSolanaReader({
    rails: [
      { id: "usdt-solana", coin: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" },
      { id: "usdc-solana", coin: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
    ],
  })),
];

// CCTP: one reader per source chain (readers/cctp.mjs). Ethereum and Arbitrum are read for the
// whole day; Base in 24 windows of 10 minutes, one each hour, because a full-day Base read is too
// slow. Routes from Solana come later.
export const CCTP_READERS = [
  makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }),
  makeCctpReader({ source: "Arbitrum", dataset: "arbitrum-one" }),
  makeCctpReader({ source: "Base", dataset: "base-mainnet", windows: 24, windowSeconds: 600 }),
];

// [{ id, chain, coin, measuresNewWallet?, newWalletEst?, burnPrice?, outages? }] in page order;
// measuresNewWallet on chains whose reader measures the cost to a new wallet; newWalletEst where
// that method is not proven yet (the reader's own flag: Tron today), so the page marks it "est."; burnPrice
// on Tron, whose cost is the full price, paid with no staked or rented energy; outages on chains
// whose speed and outages are read
export const RAILS = READERS.flatMap((r) => r.rails.map(({ id, coin }) => ({ id, chain: r.chain, coin, ...(r.measuresNewWallet ? { measuresNewWallet: true } : {}), ...(r.measuresNewWallet && r.newWalletEst ? { newWalletEst: true } : {}), ...(r.burnPrice ? { burnPrice: true } : {}), ...(r.readSpeed ? { outages: true } : {}) })));
