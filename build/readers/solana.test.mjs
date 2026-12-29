import { test } from "node:test";
import assert from "node:assert/strict";
import { makeSolanaReader, base58, PROGRAMS, MAX_SKIPPED_SLOTS } from "./solana.mjs";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const { TOKEN, ATA, SYSTEM, COMPUTE_BUDGET, MEMO } = PROGRAMS;
const DAY = "2026-12-09";
const D0 = Date.parse(`${DAY}T00:00:00Z`) / 1000;
const SOL = 100; // $100 per SOL: 1,000,000 lamports = $0.10
const RENT = 2_039_280;

// made-up account names: the reader must work on whatever accounts it sees
const SRC = "SenderTokenAccount", DST = "ReceiverTokenAccount", OWNER = "SenderWallet", PAYER = "SenderWallet", WALLET = "ReceiverWallet";

// base58 of little-endian bytes, to build System instruction data the way the Portal sends it
const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function enc(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
const u32 = (x) => [x & 255, (x >> 8) & 255, (x >> 16) & 255, (x >>> 24) & 255];
const u64 = (x) => { const o = []; let v = BigInt(x); for (let i = 0; i < 8; i++) { o.push(Number(v & 255n)); v >>= 8n; } return o; };
const createAccount = (lamports) => enc([...u32(0), ...u64(lamports), ...u64(165), ...new Array(32).fill(6)]);
const sysTransfer = (lamports) => enc([...u32(2), ...u64(lamports)]);
const allocate = () => enc([...u32(8), ...u64(165)]);

// instruction builders: address is the position in the call tree, [2] top level, [2, 1] inside it
const ix = (programId, instructionAddress, accounts = [], data = "") => ({ programId, instructionAddress, accounts, data });
const transferChecked = (at, mint = USDC) => ix(TOKEN, [at], [SRC, mint, DST, OWNER], "D") // "D" = byte 12, transferChecked;
const createAta = (at, account = DST) => ix(ATA, [at], [PAYER, account, WALLET, USDC, SYSTEM, TOKEN], "2");

// one transaction: { fee (lamports), err, instructions }
let next = 0;
const tx = (instructions, { fee = 5000, err = null } = {}) => ({ fee: String(fee), err, instructions });
function block(number, txs) {
  const transactions = [], instructions = [];
  for (const t of txs) {
    const i = next++;
    transactions.push({ transactionIndex: i, fee: t.fee, err: t.err });
    for (const x of t.instructions) instructions.push({ transactionIndex: i, ...x });
  }
  return { header: { number }, transactions, instructions };
}

function fakePortal(txsFor) {
  const streams = [], lookups = [];
  return {
    streams, lookups,
    blockAt: async (ds, sec) => { lookups.push([ds, sec]); return sec === D0 ? 1_000_000 : sec === D0 + 86400 ? 1_216_000 : NaN; },
    stream: async (ds, query, from, to, options) => { streams.push({ ds, query, from, to, options }); return [block(from, txsFor(from)), block(to, [])]; },
  };
}
const RAILS = [{ id: "usdc-solana", coin: "USDC", mint: USDC }, { id: "usdt-solana", coin: "USDT", mint: USDT }];
const read = (txs, price = SOL) => {
  const portal = fakePortal(() => txs);
  return makeSolanaReader({ rails: RAILS }).readDay({ day: DAY, portal, priceOf: async () => price }).then((r) => ({ ...r, portal }));
};
const near = (a, b) => Math.abs(a - b) < 1e-12;

test("24 samples of 30 seconds, asking for transferChecked of the rails' mints with the whole transaction", async () => {
  const { portal, fees } = await read([]);
  assert.deepEqual(portal.lookups, [["solana-mainnet", D0], ["solana-mainnet", D0 + 86400]]);
  assert.equal(portal.streams.length, 24);
  // 216,000 slots in the day: 30 seconds = 75 slots
  assert.deepEqual([portal.streams[0].from, portal.streams[0].to], [1_000_000, 1_000_074]);
  const [filter] = portal.streams[0].query.instructions;
  assert.deepEqual(filter, { programId: [TOKEN], d1: ["0x0c"], a1: [USDC, USDT], isCommitted: true, transaction: true, transactionInstructions: true });
  assert.equal(portal.streams[0].query.includeAllBlocks, true, "every slot that exists is sent, so a missing tail means skipped slots");
  assert.deepEqual(portal.streams[0].options, { maxMissingTail: MAX_SKIPPED_SLOTS });
  assert.deepEqual(Object.keys(fees).sort(), ["usdc-solana", "usdt-solana"]);
});

test("a plain transfer counts with its fee in USD, on the rail of its mint", async () => {
  const { fees } = await read([
    tx([ix(COMPUTE_BUDGET, [0]), transferChecked(1), ix(MEMO[0], [2])], { fee: 1_000_000 }),
    tx([transferChecked(0, USDT)], { fee: 5000 }),
  ]);
  assert.equal(fees["usdc-solana"].length, 24);
  assert.ok(near(fees["usdc-solana"][0].usd, 0.1));
  assert.equal(fees["usdc-solana"][0].newWallet, false);
  assert.ok(near(fees["usdt-solana"][0].usd, 0.0005));
});

test("transactions that call any program outside the plain-transfer list are left out", async () => {
  const { fees } = await read([
    tx([ix("SomeSwapProgram", [0]), transferChecked(1)]),
    tx([transferChecked(0), ix("SomeOtherProgram", [1], [], "x")]),
    // the transfer itself inside another program's call is a swap step, not a plain transfer
    tx([ix("SomeSwapProgram", [0]), { ...transferChecked(0), instructionAddress: [0, 0] }]),
    tx([transferChecked(0), ix(MEMO[1], [1])]),
  ]);
  assert.equal(fees["usdc-solana"].length, 24, "only the transfer with a memo, once per sample");
});

test("one transfer per transaction: batch payouts, two coins and other token steps are left out", async () => {
  const { fees } = await read([
    tx([transferChecked(0), transferChecked(1)]), // a batch payout
    tx([transferChecked(0), transferChecked(1, USDT)]), // USDC one way, USDT in the same transaction
    tx([transferChecked(0), transferChecked(1, "SomeOtherMint")]), // a swap done with two transfers
    tx([transferChecked(0), ix(TOKEN, [1], ["SomeAccount"], "A")]), // another token step (closeAccount)
    tx([ix(COMPUTE_BUDGET, [0]), transferChecked(1)]),
  ]);
  assert.equal(fees["usdc-solana"].length, 24, "only the last one, once per sample");
  assert.equal(fees["usdt-solana"].length, 0);
});

test("a wallet counts as new only if its token account is created in that transaction, and the cost adds the rent read from it", async () => {
  const { fees } = await read([
    tx([createAta(0), ix(TOKEN, [0, 0]), ix(SYSTEM, [0, 1], [PAYER, DST], createAccount(RENT)), ix(TOKEN, [0, 2]), transferChecked(1)], { fee: 5000 }),
  ]);
  const t = fees["usdc-solana"][0];
  assert.equal(t.newWallet, true);
  assert.ok(near(t.usd, ((5000 + RENT) / 1e9) * SOL), `${t.usd}`);
});

test("the rent is read from the transaction, not fixed: a lower rent gives a lower cost", async () => {
  const { fees } = await read([tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], createAccount(1_488_440)), transferChecked(1)], { fee: 5000 })]);
  assert.ok(near(fees["usdc-solana"][0].usd, ((5000 + 1_488_440) / 1e9) * SOL));
});

test("an account that already held some SOL is created with a top-up transfer: the top-up is the rent paid", async () => {
  const { fees } = await read([tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], sysTransfer(39_280)), ix(SYSTEM, [0, 2], [DST], allocate()), transferChecked(1)], { fee: 5000 })]);
  assert.equal(fees["usdc-solana"][0].newWallet, true);
  assert.ok(near(fees["usdc-solana"][0].usd, ((5000 + 39_280) / 1e9) * SOL));
});

test("a transfer with the account-creation instruction but no new account counts as an existing wallet", async () => {
  const { fees } = await read([tx([createAta(0), ix(TOKEN, [0, 0]), transferChecked(1)], { fee: 5000 })]);
  assert.equal(fees["usdc-solana"][0].newWallet, false);
  assert.ok(near(fees["usdc-solana"][0].usd, 0.0005), "fee only, no rent");
});

test("an account created for someone other than the receiver does not make the transfer a new-wallet one", async () => {
  const { fees } = await read([tx([createAta(0, "SomeOtherAccount"), ix(SYSTEM, [0, 1], [PAYER, "SomeOtherAccount"], createAccount(RENT)), transferChecked(1)], { fee: 5000 })]);
  assert.equal(fees["usdc-solana"][0].newWallet, false);
});

test("an account created in a way whose rent cannot be read leaves that transfer out, not the day", async () => {
  // createAccountWithSeed (3) under the ATA call: the rent is not read, so the transfer is not counted
  const { fees } = await read([
    tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], enc([...u32(3), ...u64(RENT)])), transferChecked(1)]),
    tx([transferChecked(0)], { fee: 9000 }),
  ]);
  assert.equal(fees["usdc-solana"].length, 24);
  assert.ok(near(fees["usdc-solana"][0].usd, 0.0009));
});

test("rent sent to the receiver's new account at the top level, before the ATA call, is part of its cost", async () => {
  // the sender funds the account address first, so the ATA program only allocates and assigns
  const { fees } = await read([tx([ix(SYSTEM, [0], [PAYER, DST], sysTransfer(RENT)), createAta(1), ix(SYSTEM, [1, 0], [DST], allocate()), transferChecked(2)], { fee: 5000 })]);
  assert.equal(fees["usdc-solana"][0].newWallet, true);
  assert.ok(near(fees["usdc-solana"][0].usd, ((5000 + RENT) / 1e9) * SOL));
});

test("SOL sent at the top level is not rent and does not make a new wallet", async () => {
  const { fees } = await read([
    tx([createAta(0), ix(TOKEN, [0, 0]), ix(SYSTEM, [1], [PAYER, WALLET], sysTransfer(50_000_000)), transferChecked(2)], { fee: 5000 }),
    tx([ix(SYSTEM, [0], [PAYER, WALLET], sysTransfer(50_000_000)), transferChecked(1)], { fee: 5000 }),
  ]);
  assert.equal(fees["usdc-solana"].length, 48);
  for (const t of fees["usdc-solana"]) { assert.equal(t.newWallet, false); assert.ok(near(t.usd, 0.0005)); }
});

test("which transaction counts, not only how many: the plain one with a memo, at its own fee", async () => {
  const { fees } = await read([
    tx([ix("SomeSwapProgram", [0]), transferChecked(1)], { fee: 7000 }),
    tx([transferChecked(0), transferChecked(1)], { fee: 8000 }),
    tx([transferChecked(0), ix(MEMO[1], [1])], { fee: 9000 }),
  ]);
  assert.equal(fees["usdc-solana"].length, 24);
  assert.ok(near(fees["usdc-solana"][0].usd, 0.0009));
});

test("failed transactions are left out", async () => {
  const { fees } = await read([tx([transferChecked(0)], { err: { InstructionError: [0, "Custom"] } }), tx([transferChecked(0)])]);
  assert.equal(fees["usdc-solana"].length, 24, "only the successful one, once per sample");
});

test("a broken answer is an error, never a $0 or a skipped transfer", async () => {
  await assert.rejects(read([{ ...tx([transferChecked(0)]), fee: undefined }]), /fee/);
  const noErr = tx([transferChecked(0)]);
  const portal = fakePortal(() => [noErr]);
  portal.stream = async (ds, q, from, to) => { const b = block(from, [noErr]); delete b.transactions[0].err; return [b, block(to, [])]; };
  await assert.rejects(makeSolanaReader({ rails: RAILS }).readDay({ day: DAY, portal, priceOf: async () => SOL }), /err/);
  await assert.rejects(read([tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], "1"), transferChecked(1)])]), /System/);
  await assert.rejects(read([], 0), /price/);
  // a transaction without its instructions, or an instruction without its fields
  await assert.rejects(read([tx([])]), /no instructions/);
  await assert.rejects(read([tx([{ ...transferChecked(0), accounts: undefined }])]), /accounts/);
  await assert.rejects(read([tx([{ ...transferChecked(0), data: undefined }])]), /data/);
  await assert.rejects(read([tx([{ ...createAta(0), accounts: undefined }, transferChecked(1)])]), /accounts/);
  // a System instruction with no amount
  await assert.rejects(read([tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], enc([...u32(0)])), transferChecked(1)])]), /no amount/);
});

test("a failed Portal read fails the whole day for the chain", async () => {
  let n = 0;
  const portal = { blockAt: async (ds, sec) => (sec === D0 ? 1_000_000 : 1_216_000), stream: async () => { if (++n === 5) throw new Error("stopped early"); return []; } };
  await assert.rejects(makeSolanaReader({ rails: RAILS }).readDay({ day: DAY, portal, priceOf: async () => SOL }), /stopped early/);
});

test("each transfer returns only its fee and the new-wallet flag: no account, no signature", async () => {
  const { fees } = await read([tx([transferChecked(0)])]);
  assert.deepEqual(Object.keys(fees["usdc-solana"][0]).sort(), ["newWallet", "usd"]);
});

test("the reader says it measures new wallets, and names its chain and rails", () => {
  const r = makeSolanaReader({ rails: RAILS });
  assert.equal(r.chain, "Solana");
  assert.equal(r.measuresNewWallet, true);
  assert.deepEqual(r.rails, [{ id: "usdc-solana", coin: "USDC" }, { id: "usdt-solana", coin: "USDT" }]);
});

test("base58 decodes leading zeros and numbers", () => {
  assert.deepEqual([...base58("1112")], [0, 0, 0, 1]);
  assert.deepEqual([...base58(enc([...u32(0), ...u64(RENT)]))], [...u32(0), ...u64(RENT)]);
  assert.throws(() => base58("0OIl"), /base58/);
});

test("from the Portal to the page: both Solana rails show cost, band, high fee and new-wallet cost", async () => {
  const { runDay } = await import("../job.mjs");
  const { buildPageData } = await import("../publish.mjs");
  const { railsTable } = await import("../../site/render.js");
  const { RAILS: ALL, READERS } = await import("../rails.mjs");
  // the real rail list: Solana measures new wallets
  const solRails = ALL.filter((r) => r.chain === "Solana");
  assert.deepEqual(solRails.map((r) => [r.id, r.measuresNewWallet]).sort(), [["usdc-solana", true], ["usdt-solana", true]]);
  const reader = READERS.find((r) => r.chain === "Solana");
  // per sample: one existing-wallet and one new-wallet transfer per coin
  const portal = fakePortal(() => [
    tx([transferChecked(0)], { fee: 5000 }),
    tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], createAccount(RENT)), transferChecked(1)], { fee: 5000 }),
    tx([transferChecked(0, USDT)], { fee: 6000 }),
    tx([createAta(0), ix(SYSTEM, [0, 1], [PAYER, DST], createAccount(RENT)), transferChecked(1, USDT)], { fee: 6000 }),
  ]);
  const { rows, failed } = await runDay({ day: DAY, readers: [reader], portal, priceOf: async () => SOL, log: { log() {}, error() {} } });
  assert.deepEqual(failed, []);
  const data = buildPageData({ rails: ALL, history: rows, now: Date.parse("2026-12-10T04:00:00Z") });
  const html = railsTable(data);
  for (const [coin, cost, newCost] of [["USDC", "$0.0005", usdOf(5000 + RENT)], ["USDT", "$0.0006", usdOf(6000 + RENT)]]) {
    const id = `${coin.toLowerCase()}-solana`;
    const row = html.match(new RegExp(`<tr data-rail="${id}"[\\s\\S]*?</tr>`))[0];
    const cells = row.split("<td").slice(1); // cost, 30-day trend, new-wallet cost (#34)
    assert.match(cells[0], new RegExp(`<b>\\${cost}</b>`), coin);
    assert.equal(data.rails.find((r) => r.id === id).cost.band, "good", "band");
    assert.match(cells[1], /class="tl"/, "trend");
    assert.match(cells[2], new RegExp(`<b>\\${newCost}</b>`), "new-wallet cost");
    // the high fee is in the opened row's cost per transfer card (#34)
    assert.match(railsTable(data, { open: id }), new RegExp(`1 in 10 pay more than</dt><dd>\\${cost}`), "high fee");
  }
});
const usdOf = (lamports) => "$" + ((lamports / 1e9) * SOL).toFixed(3);
