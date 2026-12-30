// Shape, validation and saved-data loading for what the user types. Fields are kept as the
// typed text so a half-finished entry is never rewritten under the cursor.
import { LIMITS } from './engine.js';

const money = (label, extra = {}) => ({ label, unit: '$', max: LIMITS.maxMoney, ...extra });

export const BUYER_FIELDS = {
  down: money('Down payment', { hint: 'Used on every loan' }),
  cashAvailable: money('Most cash you can put in', { blank: null, hint: 'Blank for no limit' }),
  maxPayment: money('Most you can pay a month', { blank: null, hint: 'Blank for no limit' }),
  savingsRate: { label: 'What your savings earn', unit: '%', max: 20, hint: 'Yearly, after tax' },
  taxRate: { label: 'Sales tax', unit: '%', max: 20 },
  taxCap: money('Most tax your state charges', { blank: null, hint: 'Blank if there’s no cap' }),
  dealerFees: money('Dealer fees', { hint: 'Doc fee and similar' }),
  registration: money('Title and registration', { hint: 'Not taxed' }),
  tradeValue: money('Trade-in value'),
  tradeOwed: money('Still owed on trade-in'),
};

export const DEAL_FIELDS = {
  price: money('Negotiated price', { min: 1, required: true, hint: 'Before any cash back' }),
  rebate: money('Cash back'),
  apr: { label: 'APR', unit: '%', max: LIMITS.maxApr, required: true, loan: true },
  term: { label: 'Months', min: 1, max: LIMITS.maxTerm, integer: true, required: true, loan: true },
  addOns: money('Required add-ons', { hint: 'Extras you must buy' }),
  loanFee: money('Loan fees', { loan: true }),
};

export const KEEP_OPTIONS = [12, 24, 36, 48, 60, 72, 84, 96, 120];

/** Returns { value } or { error }. Accepts "$38,000" and "5.9%". */
export function parseField(text, field) {
  const s = String(text ?? '').trim().replace(/[$%\s]/g, '');
  if (s === '') return field.required ? { error: `Enter ${field.label === 'APR' ? 'the APR' : field.label.toLowerCase()}` } : { value: field.blank === undefined ? 0 : field.blank };
  if (!/^(\d+|\d{1,3}(,\d{3})+)?(\.\d*)?$/.test(s) || !/\d/.test(s)) return { error: 'Use a positive number' };
  const value = Number(s.replace(/,/g, ''));
  if (field.integer && !Number.isInteger(value)) return { error: 'Use a whole number' };
  if (value < (field.min ?? 0)) return { error: `Must be at least ${field.min}` };
  if (value > field.max) return { error: `Must be ${field.max.toLocaleString('en-US')} or less` };
  return { value };
}

function parseAll(source, fields, skip = () => false) {
  const values = {};
  const errors = {};
  for (const [key, field] of Object.entries(fields)) {
    if (skip(field)) { values[key] = 0; continue; }
    const r = parseField(source[key], field);
    if (r.error) errors[key] = r.error; else values[key] = r.value;
  }
  return { values, errors };
}

export function parseDeal(deal) {
  const { values, errors } = parseAll(deal, DEAL_FIELDS, (f) => f.loan && deal.method === 'cash');
  if (!errors.price && !errors.rebate && values.rebate > values.price) errors.rebate = 'More than the price';
  return {
    errors,
    value: { ...values, id: deal.id, slot: deal.slot, method: deal.method, approved: deal.approved, name: deal.name.trim() || 'Unnamed deal' },
  };
}

export function parseBuyer(buyer) {
  const { values, errors } = parseAll(buyer, BUYER_FIELDS);
  if (!errors.down && !errors.cashAvailable && values.cashAvailable !== null && values.down > values.cashAvailable) {
    errors.down = 'More than the cash you can put in';
  }
  return { errors, value: { ...values, keepMonths: buyer.keepMonths, tradeLowersTax: buyer.tradeLowersTax, rebateTaxed: buyer.rebateTaxed, feesTaxed: buyer.feesTaxed } };
}

const deal = (id, name, o) => ({
  id, slot: id - 1, name, method: 'loan', price: '38,000', rebate: '', apr: '', term: '60', addOns: '', loanFee: '', approved: true, ...o,
});

export const sampleState = () => ({
  version: 1,
  buyer: {
    down: '5,000', cashAvailable: '12,000', maxPayment: '700', savingsRate: '3.5', taxRate: '7', taxCap: '', dealerFees: '699',
    registration: '350', tradeValue: '', tradeOwed: '', keepMonths: 60, tradeLowersTax: true, rebateTaxed: true, feesTaxed: true,
  },
  deals: [
    deal(1, 'Zero APR for 60 months', { apr: '0', approved: false }),
    deal(2, '$3,500 back + credit union loan', { rebate: '3,500', apr: '5.4' }),
    deal(3, '$1,000 back + 2.9% for 72', { rebate: '1,000', apr: '2.9', term: '72', approved: false }),
    deal(4, '$3,500 back + paying cash', { rebate: '3,500', method: 'cash' }),
  ],
});

export function blankDeal(deals) {
  const used = new Set(deals.map((d) => d.slot));
  const slot = [...Array(LIMITS.deals).keys()].find((i) => !used.has(i));
  const id = Math.max(0, ...deals.map((d) => d.id)) + 1;
  return { ...deal(id, `Deal ${id}`, { price: deals[0]?.price ?? '' }), slot, approved: false };
}

/** Rebuilds a state from untrusted saved data; null if it is not usable. */
export function restoreState(raw) {
  if (raw?.version !== 1 || typeof raw.buyer !== 'object' || !raw.buyer || !Array.isArray(raw.deals)) return null;
  const text = (v) => (typeof v === 'string' ? v.slice(0, 60) : '');
  const buyer = {
    keepMonths: KEEP_OPTIONS.includes(raw.buyer.keepMonths) ? raw.buyer.keepMonths : 60,
    tradeLowersTax: raw.buyer.tradeLowersTax !== false,
    rebateTaxed: raw.buyer.rebateTaxed !== false,
    feesTaxed: raw.buyer.feesTaxed !== false,
  };
  for (const key of Object.keys(BUYER_FIELDS)) buyer[key] = text(raw.buyer[key]);
  // Ids and colour slots are reissued so damaged data cannot produce duplicates.
  const slots = new Set();
  const deals = raw.deals.filter((d) => d && typeof d === 'object').slice(0, LIMITS.deals).map((d, i) => {
    let slot = Number.isInteger(d.slot) && d.slot >= 0 && d.slot < LIMITS.deals ? d.slot : 0;
    while (slots.has(slot)) slot = (slot + 1) % LIMITS.deals;
    slots.add(slot);
    const out = { id: i + 1, slot, name: text(d.name), method: d.method === 'cash' ? 'cash' : 'loan', approved: d.approved === true };
    for (const key of Object.keys(DEAL_FIELDS)) out[key] = text(d[key]);
    return out;
  });
  return { version: 1, buyer, deals };
}
