// Deal maths. Pure functions, no DOM: everything here is covered by engine.test.js.
//
// "True cost" is the value today of every dollar a deal takes from the buyer up to the
// month they sell or pay off the car: cash at signing, each payment, and the loan balance
// still owed that month. Later dollars are discounted at the rate the buyer's savings earn,
// so a rebate now and a low rate later are measured in the same unit.

export const LIMITS = { deals: 6, maxApr: 40, maxTerm: 120, maxMoney: 2_000_000 };

const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Level monthly payment. `apr` is a percentage, compounded monthly as US auto loans are. */
export function monthlyPayment(principal, apr, term) {
  if (principal <= 0) return 0;
  const r = apr / 1200;
  if (r === 0) return cents(principal / term);
  return cents((principal * r) / -Math.expm1(-term * Math.log1p(r)));
}

/** Month-by-month schedule, rounded to cents like a lender's; the last payment clears the rest. */
export function amortize(principal, apr, term) {
  const rows = [];
  let balance = cents(Math.max(0, principal));
  if (!balance) return rows;
  const payment = monthlyPayment(balance, apr, term);
  for (let month = 1; month <= term && balance > 0; month++) {
    const interest = cents((balance * apr) / 1200);
    const paid = month === term ? cents(balance + interest) : Math.min(payment, cents(balance + interest));
    balance = cents(balance + interest - paid);
    rows.push({ month, paid, interest, balance });
  }
  return rows;
}

/** What is owed at signing before any down payment, including sales tax. */
export function priceBreakdown(deal, buyer) {
  const taxable = Math.max(0,
    deal.price + deal.addOns + (buyer.feesTaxed ? buyer.dealerFees : 0)
    - (buyer.tradeLowersTax ? buyer.tradeValue : 0)
    - (buyer.rebateTaxed ? 0 : deal.rebate));
  const tax = Math.min(cents((taxable * buyer.taxRate) / 100), buyer.taxCap ?? Infinity);
  const tradeEquity = buyer.tradeValue - buyer.tradeOwed;
  const loanFee = deal.method === 'loan' ? deal.loanFee : 0;
  // "Out the door": everything the purchase costs, before the trade-in and down payment.
  const outTheDoor = cents(deal.price - deal.rebate + deal.addOns + buyer.dealerFees + buyer.registration + loanFee + tax);
  return { tax, loanFee, tradeEquity, outTheDoor, due: cents(outTheDoor - tradeEquity) };
}

export function evaluateDeal(deal, buyer) {
  const breakdown = priceBreakdown(deal, buyer);
  const { due } = breakdown;
  const isLoan = deal.method === 'loan';
  // A negative amount due means trade equity exceeds the price: the buyer is handed the difference.
  const upfront = isLoan && due > 0 ? Math.min(buyer.down, due) : due;
  const financed = cents(due - upfront);
  const schedule = isLoan ? amortize(financed, deal.apr, deal.term) : [];
  const monthly = Math.pow(1 + buyer.savingsRate / 100, 1 / 12);

  // Present value of payments made through month m, so costAt() is O(1) for the chart.
  const paidPv = [0];
  const paid = [0];
  const interest = [0];
  schedule.forEach((row, i) => {
    paidPv.push(paidPv[i] + row.paid / monthly ** row.month);
    paid.push(paid[i] + row.paid);
    interest.push(interest[i] + row.interest);
  });
  const at = (list, m) => list[Math.min(m, schedule.length)];
  const balanceAt = (m) => (m <= 0 ? financed : schedule[m - 1]?.balance ?? 0);
  const costAt = (m) => upfront + at(paidPv, m) + balanceAt(m) / monthly ** m;

  const h = buyer.keepMonths;
  const payment = schedule[0]?.paid ?? 0;
  const problems = [];
  if (buyer.cashAvailable !== null && upfront > buyer.cashAvailable) {
    problems.push({ kind: 'cash', over: cents(upfront - buyer.cashAvailable) });
  }
  if (buyer.maxPayment !== null && payment > buyer.maxPayment) {
    problems.push({ kind: 'payment', over: cents(payment - buyer.maxPayment) });
  }
  return {
    deal, ...breakdown, upfront, financed, payment, schedule, problems, costAt, balanceAt,
    cost: costAt(h),
    interest: cents(at(interest, h)),
    payoff: balanceAt(h),
    totalPaid: cents(upfront + at(paid, h) + balanceAt(h)),
  };
}

/**
 * Ranks deals by true cost. Deals that break a limit are kept but listed after those that fit.
 * `best` is null when nothing fits. `backup` is the best approved deal, set only when `best`
 * still depends on loan approval.
 */
export function compareDeals(deals, buyer) {
  const ranked = deals.map((d) => evaluateDeal(d, buyer))
    .sort((a, b) => !!a.problems.length - !!b.problems.length || a.cost - b.cost || a.payment - b.payment);
  const fits = ranked.filter((r) => !r.problems.length);
  const best = fits[0] ?? null;
  const secured = (r) => r.deal.method === 'cash' || r.deal.approved;
  return {
    ranked,
    best,
    runnerUp: fits[1] ?? null,
    backup: best && !secured(best) ? fits.find(secured) ?? null : null,
    cheapest: ranked.reduce((a, b) => (!a || b.cost < a.cost ? b : a), null),
  };
}

function bisect(f, lo, hi) {
  // f must be increasing with f(lo) <= 0 <= f(hi).
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) <= 0) lo = mid; else hi = mid;
  }
  return lo;
}

/** The highest APR at which this loan costs no more than `target`; null if even 0% costs more. */
export function breakEvenApr(deal, buyer, target) {
  if (deal.method !== 'loan') return null;
  const gap = (apr) => evaluateDeal({ ...deal, apr }, buyer).cost - target;
  if (gap(0) > 0.01) return null;
  if (gap(LIMITS.maxApr) <= 0) return LIMITS.maxApr;
  return bisect(gap, 0, LIMITS.maxApr);
}

/** The price cut (negative: the increase it can absorb) that makes this deal cost `target`. */
export function breakEvenPriceCut(deal, buyer, target) {
  const gap = (price) => evaluateDeal({ ...deal, price }, buyer).cost - target;
  const top = deal.price * 2 + 1000;
  if (gap(0) > 0 || gap(top) < 0) return null;
  return deal.price - bisect(gap, 0, top);
}
