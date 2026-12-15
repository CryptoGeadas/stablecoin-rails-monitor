// Chain reader for Solana (USDC and USDT), with the same interface as readers/evm.mjs:
//   reader.chain, reader.rails → [{ id, coin }], reader.measuresNewWallet = true
//   reader.readDay({ day, portal, priceOf }) → { fees: { [railId]: [{ usd, newWallet }] } }
//   Any failed read throws: a chain's day is read whole or not at all.
//
// How fees are read here: 24 samples of 30 seconds, placed evenly by slot between the day's
// first and last slot. The Portal returns every committed transaction with a transferChecked
// (Token program, instruction 12) of a rail's mint, with all its instructions.
//   • Plain transfer: the transaction succeeded and every top-level instruction belongs to the
//     plain-transfer list below (Token, Associated Token Account, System, Compute Budget, Memo).
//     Its only top-level Token instruction is one transferChecked of a rail's mint. Anything else
//     (a swap, another contract call, a batch payout, a second coin, another token step) is left
//     out, so the cost is always that of one transfer.
//   • New wallet: the transfer's receiving token account is created in the same transaction,
//     which means the Associated Token Account program called the System program for it. The
//     creation instruction alone is not enough: it is often sent when the account already exists.
//   • Fee = the transaction fee; for a new wallet, plus the rent paid for the new account. The
//     rent is read from the System instruction (createAccount, or the top-up transfer when the
//     account already held some SOL), not fixed: Solana's rent can change.
// Plain `transfer` (instruction 3) names no mint, so it cannot be tied to a coin here and is
// not counted.

export const SAMPLES = 24;
export const SAMPLE_SECONDS = 30;
// a sample may end on slots that were skipped (no block): up to this many at its end
export const MAX_SKIPPED_SLOTS = 32;
export const PROGRAMS = {
  TOKEN: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  ATA: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  SYSTEM: "11111111111111111111111111111111",
  COMPUTE_BUDGET: "ComputeBudget111111111111111111111111111111",
  MEMO: ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"],
};
const { TOKEN, ATA, SYSTEM } = PROGRAMS;
const PLAIN = new Set([TOKEN, ATA, SYSTEM, PROGRAMS.COMPUTE_BUDGET, ...PROGRAMS.MEMO]);
const TRANSFER_CHECKED = 12;
const SYS_CREATE_ACCOUNT = 0, SYS_ASSIGN = 1, SYS_TRANSFER = 2, SYS_ALLOCATE = 8;
const DAY_S = 86_400;

// [[fromSlot, toSlot]] for `samples` windows of about `seconds` each, placed evenly by slot
// between the day's first and last slot
export function sampleWindows(first, last, { samples = SAMPLES, seconds = SAMPLE_SECONDS } = {}) {
  const count = last - first + 1;
  const len = Math.max(1, Math.round((seconds * count) / DAY_S));
  return Array.from({ length: samples }, (_, i) => {
    const from = first + Math.floor((count * i) / samples);
    return [from, Math.min(last, from + len - 1)];
  });
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
// base58 text → bytes (how the Portal sends Solana instruction data)
export function base58(text) {
  let n = 0n;
  for (const c of text) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error(`not base58: "${c}"`);
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  let zeros = 0;
  while (text[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}

const u32 = (b, at) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] * 2 ** 24);
const u64 = (b, at) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[at + i]); return v; };
const firstByte = (data) => base58(data)[0];

// lamports a System instruction moved into an account (createAccount or transfer), 0 for allocate
// and assign, null for any other kind (its rent cannot be read)
function systemLamports(ins, where) {
  const b = base58(ins.data);
  if (b.length < 4) throw new Error(`Solana: a System instruction in ${where} has no instruction number`);
  const kind = u32(b, 0);
  if (kind === SYS_ASSIGN || kind === SYS_ALLOCATE) return 0n;
  if (kind !== SYS_CREATE_ACCOUNT && kind !== SYS_TRANSFER) return null;
  if (b.length < 12) throw new Error(`Solana: a System instruction in ${where} has no amount`);
  return u64(b, 4);
}

// one transaction → { rail, lamports, newWallet } or null when it is not a plain transfer
function readTransaction(t, all, byMint, where) {
  if (t.err === undefined) throw new Error(`Solana: a transaction in ${where} has no err field`);
  if (t.fee == null) throw new Error(`Solana: a transaction in ${where} has no fee`);
  if (t.err !== null) return null;
  // the Portal sends a transaction only for its transferChecked of a rail's mint: no instructions,
  // or an instruction without its fields, is a broken answer, never "not a plain transfer"
  if (!all.length) throw new Error(`Solana: a transaction in ${where} came with no instructions`);
  for (const i of all)
    if (!Array.isArray(i.instructionAddress) || !i.instructionAddress.length || typeof i.programId !== "string" || typeof i.data !== "string" || !Array.isArray(i.accounts))
      throw new Error(`Solana: an instruction in ${where} has no instructionAddress, programId, data or accounts`);
  const top = all.filter((i) => i.instructionAddress.length === 1);
  if (!top.length || !top.every((i) => PLAIN.has(i.programId))) return null;
  const tokenSteps = top.filter((i) => i.programId === TOKEN);
  if (tokenSteps.length !== 1) return null;
  const [transfer] = tokenSteps;
  if (firstByte(transfer.data) !== TRANSFER_CHECKED || !byMint.has(transfer.accounts[1])) return null;
  const receiver = transfer.accounts[2];

  // a receiving account created here: the ATA instruction for it called the System program.
  // Its rent = the SOL moved into it, inside that call or sent to it at the top level first.
  const rentSteps = [], created = top.some((a) => {
    if (a.programId !== ATA || a.accounts[1] !== receiver) return false;
    const inside = all.filter((i) => i.programId === SYSTEM && i.instructionAddress.length > 1 && i.instructionAddress[0] === a.instructionAddress[0]);
    rentSteps.push(...inside);
    return inside.length > 0;
  });
  let rent = 0n;
  if (created) {
    rentSteps.push(...top.filter((i) => i.programId === SYSTEM && i.accounts[1] === receiver));
    for (const s of rentSteps) {
      const lamports = systemLamports(s, where);
      if (lamports === null) return null; // an account made in a way whose rent cannot be read: left out
      rent += lamports;
    }
  }
  return { rail: byMint.get(transfer.accounts[1]), lamports: BigInt(t.fee) + rent, newWallet: created };
}

export function makeSolanaReader({ rails, dataset = "solana-mainnet", gasCoin = "coingecko:solana" }) {
  const byMint = new Map(rails.map((r) => [r.mint, r.id]));
  return {
    chain: "Solana",
    rails: rails.map(({ id, coin }) => ({ id, coin })),
    measuresNewWallet: true,
    async readDay({ day, portal, priceOf, samples = SAMPLES }) {
      const price = await priceOf(gasCoin, day);
      if (!Number.isFinite(price) || price <= 0) throw new Error(`Solana: no usable SOL price for ${day} (${price})`);
      const start = Date.parse(`${day}T00:00:00Z`) / 1000;
      const first = await portal.blockAt(dataset, start);
      const last = (await portal.blockAt(dataset, start + DAY_S)) - 1;
      if (!(last > first)) throw new Error(`Solana: no slots found for ${day} (${first}-${last})`);

      const query = {
        type: "solana",
        includeAllBlocks: true,
        fields: {
          block: { number: true },
          transaction: { transactionIndex: true, fee: true, err: true },
          instruction: { transactionIndex: true, programId: true, instructionAddress: true, accounts: true, data: true },
        },
        instructions: [{ programId: [TOKEN], d1: ["0x0c"], a1: [...byMint.keys()], isCommitted: true, transaction: true, transactionInstructions: true }],
      };
      const fees = Object.fromEntries(rails.map((r) => [r.id, []]));
      for (const [from, to] of sampleWindows(first, last, { samples, seconds: SAMPLE_SECONDS })) {
        for (const b of await portal.stream(dataset, query, from, to, { maxMissingTail: MAX_SKIPPED_SLOTS })) {
          const byTx = new Map();
          for (const i of b.instructions ?? []) {
            if (!byTx.has(i.transactionIndex)) byTx.set(i.transactionIndex, []);
            byTx.get(i.transactionIndex).push(i);
          }
          for (const t of b.transactions ?? []) {
            const r = readTransaction(t, byTx.get(t.transactionIndex) ?? [], byMint, `slot ${b.header.number}`);
            if (r) fees[r.rail].push({ usd: (Number(r.lamports) / 1e9) * price, newWallet: r.newWallet });
          }
        }
      }
      return { fees };
    },
  };
}
