import test from 'node:test';
import assert from 'node:assert/strict';
import { amortize, monthlyPayment, priceBreakdown, evaluateDeal, compareDeals, breakEvenApr, breakEvenPriceCut } from './engine.js';
import { parseField, parseDeal, parseBuyer, restoreState, sampleState, blankDeal, DEAL_FIELDS, BUYER_FIELDS } from './state.js';

const buyer = (o) => ({
  down: 0, cashAvailable: null, maxPayment: null, savingsRate: 0, taxRate: 0, dealerFees: 0, registration: 0,
  tradeValue: 0, tradeOwed: 0, keepMonths: 60, tradeLowersTax: true, rebateTaxed: true, feesTaxed: true, taxCap: null, ...o,
});
const deal = (o) => ({ name: 'd', method: 'loan', price: 30000, rebate: 0, apr: 0, term: 60, addOns: 0, loanFee: 0, approved: true, ...o });
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('payments match published loan tables', () => {
  assert.equal(monthlyPayment(30000, 6, 60), 579.98);
  assert.equal(monthlyPayment(20000, 5, 48), 460.59);
  assert.equal(monthlyPayment(30000, 0, 60), 500);
  assert.equal(monthlyPayment(0, 6, 60), 0);
});

test('schedules end at exactly zero and repay exactly the principal', () => {
  for (const [p, apr, n] of [[33333.33, 0, 72], [31234.56, 7.49, 84], [100, 39.9, 1], [0.05, 5, 60], [500000, 0.9, 120]]) {
    const rows = amortize(p, apr, n);
    assert.equal(rows.at(-1).balance, 0);
    near(rows.reduce((s, r) => s + r.paid - r.interest, 0), p);
    assert.ok(rows.length <= n);
  }
});

test('sales tax follows the rebate and trade-in rules', () => {
  const d = deal({ rebate: 2000 });
  const b = { taxRate: 10, tradeValue: 5000, tradeOwed: 6000, dealerFees: 500, registration: 100 };
  assert.deepEqual(priceBreakdown(d, buyer(b)), { tax: 2550, loanFee: 0, tradeEquity: -1000, outTheDoor: 31150, due: 32150 });
  assert.equal(priceBreakdown(d, buyer({ ...b, rebateTaxed: false })).tax, 2350);
  assert.equal(priceBreakdown(d, buyer({ ...b, tradeLowersTax: false })).tax, 3050);
});

test('fees reach the out-the-door price, and the tax cap and fee switch apply', () => {
  const d = deal({ addOns: 1000, loanFee: 200 });
  const b = { taxRate: 10, dealerFees: 500, registration: 100 };
  assert.equal(priceBreakdown(d, buyer(b)).outTheDoor, 34950); // 30000+1000+500+100+200+3150
  assert.equal(priceBreakdown(d, buyer({ ...b, feesTaxed: false })).tax, 3100);
  assert.equal(priceBreakdown(d, buyer({ ...b, taxCap: 500 })).tax, 500);
  assert.equal(priceBreakdown(d, buyer({ ...b, taxCap: 0 })).tax, 0);
  assert.equal(priceBreakdown({ ...d, method: 'cash' }, buyer(b)).loanFee, 0);
});

test('a loan at the savings rate costs the same as cash, whenever it is paid off', () => {
  const savingsRate = (Math.pow(1.005, 12) - 1) * 100; // 6% APR as a yearly yield
  for (const keepMonths of [1, 24, 60, 120]) {
    near(evaluateDeal(deal({ apr: 6 }), buyer({ savingsRate, keepMonths })).cost, 30000, 0.05);
  }
});

test('zero APR beats a small rebate on a long loan, and loses to it on an early payoff', () => {
  const deals = [deal({ name: 'zero' }), deal({ name: 'rebate', rebate: 2500, apr: 6 })];
  assert.equal(compareDeals(deals, buyer({ keepMonths: 60 })).best.deal.name, 'zero');
  assert.equal(compareDeals(deals, buyer({ keepMonths: 12 })).best.deal.name, 'rebate');
});

test('over-limit deals never win, and the reason is reported', () => {
  const deals = [deal({ name: 'cash', method: 'cash', rebate: 5000 }), deal({ name: 'loan', apr: 3 })];
  const r = compareDeals(deals, buyer({ cashAvailable: 10000, maxPayment: 600 }));
  assert.equal(r.best.deal.name, 'loan');
  assert.equal(r.cheapest.deal.name, 'cash');
  assert.deepEqual(r.ranked[1].problems, [{ kind: 'cash', over: 15000 }]);
  assert.equal(compareDeals(deals, buyer({ cashAvailable: 0, maxPayment: 100 })).best, null);
  assert.equal(compareDeals([], buyer()).best, null);
});

test('a backup is named only when the winner needs approval', () => {
  const deals = [deal({ name: 'zero', approved: false }), deal({ name: 'b', apr: 5 })];
  assert.equal(compareDeals(deals, buyer()).backup.deal.name, 'b');
  deals[0].approved = true;
  assert.equal(compareDeals(deals, buyer()).backup, null);
});

test('break-evens really do break even', () => {
  const b = buyer({ savingsRate: 4, taxRate: 7, keepMonths: 48, down: 3000 });
  const target = evaluateDeal(deal(), b).cost;
  const rebate = deal({ rebate: 2500, apr: 7 });
  const apr = breakEvenApr(rebate, b, target);
  assert.ok(apr > 0 && apr < 7);
  near(evaluateDeal({ ...rebate, apr }, b).cost, target, 1);
  const cut = breakEvenPriceCut(rebate, b, target);
  assert.ok(cut > 0);
  near(evaluateDeal({ ...rebate, price: rebate.price - cut }, b).cost, target, 1);
  assert.equal(breakEvenApr(deal({ price: 40000 }), b, target), null);
});

test('down payment is capped, and surplus trade equity comes back', () => {
  const capped = evaluateDeal(deal({ price: 4000 }), buyer({ down: 9000 }));
  assert.deepEqual([capped.upfront, capped.financed, capped.payment], [4000, 0, 0]);
  assert.equal(evaluateDeal(deal({ price: 4000 }), buyer({ tradeValue: 6000 })).upfront, -2000);
});

test('input parsing', () => {
  assert.equal(parseField(' $38,000.50 ', DEAL_FIELDS.price).value, 38000.5);
  assert.equal(parseField('', BUYER_FIELDS.maxPayment).value, null);
  assert.equal(parseField('', DEAL_FIELDS.rebate).value, 0);
  for (const bad of ['-5', 'abc', '1e5', '.', '3,80', '1.2.3']) assert.ok(parseField(bad, DEAL_FIELDS.price).error, bad);
  assert.ok(parseField('', DEAL_FIELDS.apr).error);
  assert.ok(parseField('60.5', DEAL_FIELDS.term).error);
  assert.ok(parseField('0', DEAL_FIELDS.term).error);
  assert.ok(parseDeal({ ...sampleState().deals[0], rebate: '99,000' }).errors.rebate);
  assert.deepEqual(parseDeal({ ...sampleState().deals[3], apr: 'junk' }).errors, {});
  assert.ok(parseBuyer({ ...sampleState().buyer, down: '20000' }).errors.down);
});

test('saved data is restored safely', () => {
  const s = sampleState();
  assert.deepEqual(restoreState(JSON.parse(JSON.stringify(s))), s);
  for (const bad of [null, {}, { version: 2 }, { version: 1, buyer: null, deals: [] }, 'x']) assert.equal(restoreState(bad), null);
  const odd = restoreState({ version: 1, buyer: { keepMonths: 7 }, deals: [null, { slot: 9 }, { slot: 0, price: {} }] });
  assert.equal(odd.buyer.keepMonths, 60);
  assert.deepEqual(odd.deals.map((d) => d.slot), [0, 1]);
  assert.equal(blankDeal(s.deals).slot, 4);
});
