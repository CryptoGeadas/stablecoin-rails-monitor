// Payout calculator (pure, in the page). Turns the form values and a rail's costs into the
// monthly total, its share of the money sent and the split between wallets that already hold the
// coin and new wallets. Nothing here is sent or stored: the values live only in the open page.
//
//   form = { amount: average payout in US dollars, count: payouts per month, newPct: 0 to 100 }
//   formProblem(form) → null, or what to enter
//   monthlyCost(rail, form) → null for a form with a problem;
//     { notMeasured: reason } when a figure it needs is not measured;
//     { usd, share, est, existing: { payouts, usd }, fresh: { payouts, usd } }
//   Payouts are whole: payouts to new wallets = count x newPct / 100, rounded.
//   Monthly cost = payouts to existing wallets x cost per transfer + payouts to new wallets x cost
//   to a new wallet. The cost per transfer is only needed when some payouts go to existing
//   wallets, the new-wallet cost only when some go to new wallets. est = it uses a new-wallet cost
//   whose method is not proven yet (rail.newWallet.est), so never at 0% new wallets.
//   payoutResult(rails, form) → { problem } or { lowest, highest, leftOut, total }
//     lowest / highest = { rails: [rail], cost } (rails that tie are named together) or null;
//     leftOut = rails whose monthly cost is Not measured, which are left out of both.

export const EXAMPLE = { amount: 200, count: 5000, newPct: 20 };

export function formProblem(form) {
  const { amount, count, newPct } = form ?? {};
  if (!(Number.isInteger(count) && count >= 1)) return "Enter the number of payouts per month, a whole number of 1 or more.";
  if (!(Number.isFinite(amount) && amount >= 1)) return "Enter the average payout, $1 or more.";
  if (!Number.isFinite(amount * count) || amount * count > 1e15) return "Enter a smaller average payout or number of payouts.";
  if (!(Number.isFinite(newPct) && newPct >= 0 && newPct <= 100)) return "Set the share going to new wallets, from 0% to 100%.";
  return null;
}

const measured = (x) => !!x && !x.notMeasured && Number.isFinite(x.usd);

export function monthlyCost(rail, form) {
  if (formProblem(form)) return null;
  // whole payouts: the share going to new wallets is rounded to a whole number of payouts
  const fresh = Math.round((form.count * form.newPct) / 100), existing = form.count - fresh;
  if (existing > 0 && !measured(rail.cost)) return { notMeasured: "The cost per transfer is not measured, so the monthly cost cannot be given." };
  if (fresh > 0 && !measured(rail.newWallet)) return { notMeasured: "The cost to a new wallet is not measured. At 0% new wallets this rail has a monthly cost." };
  const e = existing > 0 ? existing * rail.cost.usd : 0, n = fresh > 0 ? fresh * rail.newWallet.usd : 0;
  const usd = e + n;
  return { usd, share: usd / (form.amount * form.count), est: fresh > 0 && !!rail.newWallet.est, existing: { payouts: existing, usd: e }, fresh: { payouts: fresh, usd: n } };
}

export function payoutResult(rails, form) {
  const problem = formProblem(form);
  if (problem) return { problem };
  const all = rails.map((rail) => ({ rail, cost: monthlyCost(rail, form) }));
  const ok = all.filter((x) => !x.cost.notMeasured);
  const pick = (target) => {
    const at = ok.filter((x) => x.cost.usd === target);
    return { rails: at.map((x) => x.rail), cost: at[0].cost };
  };
  const costs = ok.map((x) => x.cost.usd);
  return {
    lowest: ok.length ? pick(Math.min(...costs)) : null,
    highest: ok.length ? pick(Math.max(...costs)) : null,
    leftOut: all.length - ok.length,
    total: all.length,
  };
}
