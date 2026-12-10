// The rails the page shows and the reader behind each chain.
// Adding a chain = adding its reader here; nothing else in the build knows the source.
import { makeEvmReader } from "./readers/evm.mjs";

export const READERS = [
  makeEvmReader({
    chain: "Ethereum",
    dataset: "ethereum-mainnet",
    gasCoin: "coingecko:ethereum",
    rails: [
      { id: "usdt-ethereum", coin: "USDT", token: "0xdac17f958d2ee523a2206206994597c13d831ec7" },
      { id: "usdc-ethereum", coin: "USDC", token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
    ],
  }),
];

// [{ id, chain, coin }] in page order
export const RAILS = READERS.flatMap((r) => r.rails.map(({ id, coin }) => ({ id, chain: r.chain, coin })));
