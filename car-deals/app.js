import { LIMITS, compareDeals, breakEvenApr, breakEvenPriceCut } from './engine.js';
import { BUYER_FIELDS, DEAL_FIELDS, KEEP_OPTIONS, parseBuyer, parseDeal, sampleState, blankDeal, restoreState } from './state.js';

const STORE = 'car-deals-v1';
const CLOSE_CALL = 100; // Dollars. Below this, the assumptions matter more than the gap.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const usd = (n, digits = 0) => (Math.abs(n) < 0.5 * 10 ** -digits ? 0 : n)
  .toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (n) => `${n.toFixed(2).replace(/\.?0+$/, '')}%`;
const span = (m) => (m === 12 ? '1 year' : `${m / 12} years`);

let state;
let undoState = null;
let isSample = false;
let chartData = null;

/* ---------- Inputs ---------- */

const fieldHtml = (scope, key, f, value) => {
  const id = `${scope}-${key}`;
  return `<div class="field"${f.loan ? ' data-loan' : ''}>
    <label for="${id}">${f.label}</label>
    <div class="box">${f.unit === '$' ? '<span class="pre">$</span>' : ''}<input id="${id}" data-key="${key}" inputmode="${f.integer ? 'numeric' : 'decimal'}" autocomplete="off" maxlength="14" value="${esc(value)}" aria-describedby="${id}-e${f.hint ? ` ${id}-h` : ''}">${f.unit === '%' ? '<span class="post">%</span>' : ''}</div>
    ${f.hint ? `<div class="hint" id="${id}-h">${f.hint}</div>` : ''}<div class="err" id="${id}-e"></div></div>`;
};
const checkHtml = (id, key, label, on) =>
  `<label class="check"><input type="checkbox" id="${id}" data-key="${key}"${on ? ' checked' : ''}> ${label}</label>`;

const dealHtml = (d, i) => {
  const s = `d${d.id}`;
  const fields = (keys) => keys.map((k) => fieldHtml(s, k, DEAL_FIELDS[k], d[k])).join('');
  return `<fieldset data-id="${d.id}">
    <legend><i style="background:var(--s${d.slot})"></i><span>Deal ${i + 1}</span>
      <button type="button" data-do="copy" aria-label="Duplicate deal ${i + 1}">Duplicate</button>
      <button type="button" data-do="remove" aria-label="Remove deal ${i + 1}">Remove</button></legend>
    <div class="field"><label for="${s}-name">Name</label><input id="${s}-name" data-key="name" maxlength="60" autocomplete="off" value="${esc(d.name)}"></div>
    <div class="pick" role="radiogroup" aria-label="How you pay">
      ${[['loan', 'Loan'], ['cash', 'Pay cash']].map(([v, t]) => `<label><input type="radio" name="${s}-method" id="${s}-${v}" data-key="method" value="${v}"${d.method === v ? ' checked' : ''}>${t}</label>`).join('')}
    </div>
    <div class="grid">${fields(['price', 'rebate', 'apr', 'term', 'addOns', 'loanFee'])}</div>
    <div data-loan>${checkHtml(`${s}-approved`, 'approved', 'I’m approved for this rate', d.approved)}</div>
    <p class="outcome" id="${s}-out"></p></fieldset>`;
};

function drawInputs() {
  $('deals').innerHTML = state.deals.map(dealHtml).join('');
  const b = state.buyer;
  $('buyer').innerHTML = `<div class="field"><label for="b-keepMonths">When you’ll sell or pay it off</label>
      <select id="b-keepMonths" data-key="keepMonths">${KEEP_OPTIONS.map((m) => `<option value="${m}"${m === b.keepMonths ? ' selected' : ''}>After ${span(m)}</option>`).join('')}</select>
      <div class="hint">Early payoff favors cash back</div></div>`
    + Object.entries(BUYER_FIELDS).map(([k, f]) => fieldHtml('b', k, f, b[k])).join('')
    + `<div>${checkHtml('b-rebateTaxed', 'rebateTaxed', 'My state taxes the cash back', b.rebateTaxed)}
      ${checkHtml('b-feesTaxed', 'feesTaxed', 'My state taxes dealer fees', b.feesTaxed)}
      ${checkHtml('b-tradeLowersTax', 'tradeLowersTax', 'A trade-in lowers my sales tax', b.tradeLowersTax)}</div>`;
  $('add').disabled = state.deals.length >= LIMITS.deals;
  update();
}

function showErrors(scope, fields, errors) {
  for (const key of Object.keys(fields)) {
    $(`${scope}-${key}`).setAttribute('aria-invalid', key in errors);
    $(`${scope}-${key}-e`).textContent = errors[key] ?? '';
  }
}

/* ---------- Results ---------- */

const problemText = (r) => r.problems.map((p) => (p.kind === 'cash'
  ? `Needs ${usd(p.over)} more cash than you have` : `${usd(p.over)} a month over your limit`)).join('. ');

function verdictHtml({ best, runnerUp, backup, cheapest, ranked }, buyer, skipped) {
  if (!ranked.length) {
    return `<h1>${state.deals.length ? 'Fix the marked numbers to compare' : 'Add a deal to start'}</h1><p>Your results appear here once a deal is complete.</p>`;
  }
  const lines = [];
  if (!best) {
    const nearest = ranked[0];
    return `<h1>None of these fit your limits</h1><p>The cheapest is ${esc(nearest.deal.name)}. ${problemText(nearest)}. Raise a limit, put more down or look for a lower price.</p>`;
  }
  const gap = runnerUp && runnerUp.cost - best.cost;
  if (!runnerUp) lines.push(ranked.length > 1 ? 'It’s the only deal that fits your limits.' : 'Add another deal to compare it with.');
  else if (gap < CLOSE_CALL) lines.push(`It’s nearly a tie with ${esc(runnerUp.deal.name)}: ${usd(gap)} apart. Pick the one whose payment and terms suit you.`);
  else lines.push(`It costs ${usd(gap)} less than ${esc(runnerUp.deal.name)}, if you sell or pay it off after ${span(buyer.keepMonths)}.`);
  if (cheapest !== best && best.cost - cheapest.cost > 1) lines.push(`${esc(cheapest.deal.name)} would save ${usd(best.cost - cheapest.cost)} more, but: ${problemText(cheapest).toLowerCase()}.`);
  let warn = '';
  if (backup) warn = `You aren’t approved for this rate yet. If it falls through, take ${esc(backup.deal.name)}, which costs ${usd(backup.cost - best.cost)} more.`;
  else if (best.deal.method === 'loan' && !best.deal.approved) warn = 'You aren’t approved for this rate yet, and no approved deal here fits as a backup.';
  if (skipped) warn += ` ${skipped === 1 ? 'One deal is' : `${skipped} deals are`} left out until the marked numbers are fixed.`;
  return `<h1>Best deal: ${esc(best.deal.name)}</h1><p>${lines.join(' ')}</p>${warn ? `<p class="warn">${warn.trim()}</p>` : ''}`;
}

function rankingHtml({ ranked, best }) {
  const low = Math.min(...ranked.map((r) => r.cost));
  const high = Math.max(...ranked.map((r) => r.cost), 1);
  // Full bars from zero: a truncated bar would exaggerate the gaps, so the gap is also written out.
  return ranked.map((r) => {
    const base = best ? best.cost : low;
    const gap = r.cost - base;
    const note = r === best ? '' : ` (${gap >= 0 ? '+' : '−'}${usd(Math.abs(gap))})`;
    return `<div class="${r === best ? 'best' : r.problems.length ? 'out' : ''}"><b>${esc(r.deal.name)}</b><span>${usd(r.cost)}${note}</span><i style="width:${Math.max(0, (r.cost / high) * 100)}%"></i>${r.problems.length ? `<small>${problemText(r)}</small>` : ''}</div>`;
  }).join('');
}

function leversHtml({ ranked, best, runnerUp }, buyer) {
  if (!best || ranked.length < 2) return '';
  const items = [];
  if (runnerUp) {
    const room = -(breakEvenPriceCut(best.deal, buyer, runnerUp.cost) ?? 0);
    const apr = breakEvenApr(best.deal, buyer, runnerUp.cost);
    const parts = [`Its price could rise ${usd(room)} before ${esc(runnerUp.deal.name)} matched it.`];
    if (apr !== null && best.financed > 0) parts.push(apr >= LIMITS.maxApr ? 'No realistic rate would change that.' : `So could its rate, up to ${pct(apr)} APR.`);
    items.push([best.deal.name, parts.join(' ')]);
  }
  for (const r of ranked) {
    if (r === best) continue;
    if (r.cost <= best.cost) { items.push([r.deal.name, `Already cheaper. ${problemText(r)}.`]); continue; }
    const parts = [];
    const apr = r.financed > 0 ? breakEvenApr(r.deal, buyer, best.cost) : null;
    const cut = breakEvenPriceCut(r.deal, buyer, best.cost);
    if (cut !== null) parts.push(`Matches the best deal if the price drops ${usd(cut)}${apr !== null ? `, or if you find a rate of ${pct(Math.floor(apr * 100) / 100)} APR` : ''}.`);
    if (r.financed > 0 && apr === null) parts.push('No interest rate is low enough on its own.');
    if (r.problems.length) parts.push(`${problemText(r)}.`);
    items.push([r.deal.name, parts.join(' ')]);
  }
  return items.map(([name, text]) => `<li><b>${esc(name)}</b>${text}</li>`).join('');
}

function compareHtml({ ranked, best }, buyer) {
  const loan = (f) => (r) => (r.financed > 0 ? f(r) : '–');
  const rows = [
    ['Negotiated price', (r) => usd(r.deal.price)],
    ['Cash back', (r) => usd(-r.deal.rebate)],
    ['Required add-ons', (r) => usd(r.deal.addOns)],
    ['Dealer fees', () => usd(buyer.dealerFees)],
    ['Title and registration', () => usd(buyer.registration)],
    ['Loan fees', (r) => usd(r.loanFee)],
    ['Sales tax', (r) => usd(r.tax)],
    ['Out-the-door price', (r) => usd(r.outTheDoor), true],
    ['Trade-in, less what you owe', (r) => usd(-r.tradeEquity)],
    ['Due at signing', (r) => usd(r.upfront)],
    ['Amount financed', loan((r) => usd(r.financed))],
    ['Rate and length', loan((r) => `${pct(r.deal.apr)}, ${r.deal.term} mo`)],
    ['Monthly payment', loan((r) => usd(r.payment, 2))],
    [`Interest over ${span(buyer.keepMonths)}`, (r) => usd(r.interest)],
    [`Still owed after ${span(buyer.keepMonths)}`, (r) => usd(r.payoff)],
    ['Total dollars paid', (r) => usd(r.totalPaid)],
    ['True cost today', (r) => usd(r.cost), true],
  ];
  const cls = (r) => (r === best ? ' class="best"' : '');
  return `<table><thead><tr><th scope="col">Deal</th>${ranked.map((r) => `<th scope="col"${cls(r)}>${esc(r.deal.name)}</th>`).join('')}</tr></thead><tbody>${
    rows.map(([label, f, sum]) => `<tr${sum ? ' class="sum"' : ''}><th scope="row">${label}</th>${ranked.map((r) => `<td${cls(r)}>${f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function update() {
  const buyerParsed = parseBuyer(state.buyer);
  const parsed = state.deals.map(parseDeal);
  showErrors('b', BUYER_FIELDS, buyerParsed.errors);
  parsed.forEach((p) => showErrors(`d${p.value.id}`, DEAL_FIELDS, p.errors));
  const buyer = buyerParsed.value;
  const valid = Object.keys(buyerParsed.errors).length ? [] : parsed.filter((p) => !Object.keys(p.errors).length).map((p) => p.value);
  const result = compareDeals(valid, buyer);
  const { ranked, best } = result;

  $('verdict').innerHTML = verdictHtml(result, buyer, state.deals.length - valid.length);
  $('figures').innerHTML = !best ? '' : [
    ['Monthly payment', best.financed > 0 ? usd(best.payment, 2) : 'None'], ['Due at signing', usd(best.upfront)],
    ['Interest', usd(best.interest)], ['True cost today', usd(best.cost)],
  ].map(([t, v]) => `<div><dt>${t}</dt><dd>${v}</dd></div>`).join('');
  $('ranking').innerHTML = rankingHtml(result);
  $('levers').innerHTML = leversHtml(result, buyer);
  $('levers-section').hidden = !$('levers').innerHTML;
  $('compare').innerHTML = ranked.length ? compareHtml(result, buyer) : '';
  $('table-section').hidden = !ranked.length;
  $('sample-note').hidden = !isSample;
  $('bar').innerHTML = best ? `<span>Best: ${esc(best.deal.name)}</span><span>${usd(best.cost)}</span>` : '<span>No best deal yet</span><span></span>';

  for (const d of state.deals) {
    const card = document.querySelector(`fieldset[data-id="${d.id}"]`);
    card.querySelectorAll('[data-loan]').forEach((el) => { el.hidden = d.method === 'cash'; });
    const r = ranked.find((x) => x.deal.id === d.id);
    card.classList.toggle('best', !!r && r === best);
    $(`d${d.id}-out`).textContent = !r ? 'Not compared yet: fix the marked numbers.'
      : `${r === best ? 'Best deal. ' : ''}${r.financed > 0 ? `${usd(r.payment, 2)} a month. ` : ''}True cost ${usd(r.cost)}.`;
  }

  $('chart-section').hidden = ranked.length < 2;
  chartData = ranked.length < 2 ? null : buildChart(state.deals.map((d) => ranked.find((r) => r.deal.id === d.id)).filter(Boolean), buyer);
  if (chartData) { drawChartText(); drawChart(); }
  update.result = result;
  update.buyer = buyer;
}

/* ---------- Early payoff chart ---------- */

function buildChart(rows, buyer) {
  const months = Math.max(24, buyer.keepMonths, ...rows.map((r) => r.schedule.length));
  const costs = rows.map((r) => Array.from({ length: months }, (_, i) => r.costAt(i + 1)));
  // Compare only deals that fit the limits, so an unaffordable one doesn't set the zero line.
  const fitting = rows.map((r, i) => i).filter((i) => !rows[i].problems.length);
  const use = fitting.length > 1 ? fitting : rows.map((_, i) => i);
  const low = Array.from({ length: months }, (_, m) => Math.min(...use.map((i) => costs[i][m])));
  const series = use.map((i) => ({ name: rows[i].deal.name, color: `var(--s${rows[i].deal.slot})`, extra: costs[i].map((c, m) => c - low[m]) }));
  return { months, series, keep: buyer.keepMonths, left: rows.length - use.length };
}

function drawChartText() {
  const { series, months, left } = chartData;
  const winner = (m) => series.reduce((a, b) => (b.extra[m] < a.extra[m] ? b : a));
  const runs = [];
  for (let m = 0; m < months; m++) {
    const w = winner(m);
    if (runs.at(-1)?.w !== w) runs.push({ w, from: m + 1 });
  }
  let text = runs.length === 1 ? `${runs[0].w.name} is cheapest whenever you pay it off.`
    : `${runs[0].w.name} is cheapest at first. ${runs.slice(1, 4).map((r) => `From month ${r.from}, ${r.w.name} is.`).join(' ')}`;
  if (left) text += ' Deals over your limits aren’t drawn.';
  $('chart-lede').textContent = text;
  $('legend').innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('');
  const marks = Array.from({ length: Math.floor(months / 12) }, (_, i) => (i + 1) * 12);
  $('chart-table').innerHTML = `<table><thead><tr><th scope="col">Paid off</th>${series.map((s) => `<th scope="col">${esc(s.name)}</th>`).join('')}</tr></thead><tbody>${
    marks.map((m) => `<tr><th scope="row">After ${span(m)}</th>${series.map((s) => `<td>${s.extra[m - 1] < 0.5 ? 'Cheapest' : `+${usd(s.extra[m - 1])}`}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

const svg = document.querySelector('#chart svg');
let geometry = null;

function drawChart() {
  const W = svg.clientWidth;
  if (!chartData || !W) return;
  const { months, series, keep } = chartData;
  const H = 340, L = 60, R = 14, T = 34, B = 44;
  const max = Math.max(100, ...series.flatMap((s) => s.extra));
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= rough);
  const top = Math.ceil(max / step) * step;
  const x = (m) => L + ((m - 1) / (months - 1)) * (W - L - R);
  const y = (v) => H - B - (v / top) * (H - T - B);
  geometry = { x, W, L, R, T, B, H, y };
  let out = '';
  for (let v = 0; v <= top + step / 2; v += step) out += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(${v ? '--line' : '--edge'})"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v ? `+${usd(v)}` : '$0'}</text>`;
  const every = (W < 500 && months > 72) ? 24 : 12;
  for (let m = every; m <= months; m += every) out += `<text x="${x(m)}" y="${H - B + 20}" text-anchor="${m === months ? 'end' : 'middle'}">${m}</text>`;
  out += `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">Month you sell or pay it off</text>`;
  const side = x(keep) > W / 2 ? 'end' : 'start';
  out += `<line x1="${x(keep)}" x2="${x(keep)}" y1="${T - 8}" y2="${H - B}" stroke="var(--ink)" stroke-dasharray="3 4"/><text x="${x(keep)}" y="${T - 16}" text-anchor="${side}" style="fill:var(--ink)">Your plan: month ${keep}</text>`;
  out += series.map((s) => `<polyline fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" points="${s.extra.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>`).join('');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `${out}<g id="cross"></g>`;
  $('tip').hidden = true;
}

let hover = null;
function showMonth(m) {
  if (!chartData || !geometry) return;
  const { x, y, W, T, H, B } = geometry;
  hover = Math.min(chartData.months, Math.max(1, m));
  const px = x(hover);
  $('cross').innerHTML = `<line x1="${px}" x2="${px}" y1="${T}" y2="${H - B}" stroke="var(--edge)"/>${chartData.series.map((s) => `<circle cx="${px}" cy="${y(s.extra[hover - 1])}" r="5" fill="${s.color}" stroke="var(--bg)" stroke-width="2"/>`).join('')}`;
  const rows = [...chartData.series].sort((a, b) => a.extra[hover - 1] - b.extra[hover - 1]);
  $('tip').innerHTML = `<b>Month ${hover}</b>${rows.map((s) => `<div><i style="background:${s.color}"></i><span>${esc(s.name)}</span><b>${s.extra[hover - 1] < 0.5 ? 'Cheapest' : `+${usd(s.extra[hover - 1])}`}</b></div>`).join('')}`;
  $('tip').hidden = false;
  $('tip').style.left = `${px + 246 < W ? px + 12 : Math.max(0, px - 242)}px`;
}
function hideMonth() { $('tip').hidden = true; const c = $('cross'); if (c) c.innerHTML = ''; }

/* ---------- Saving and actions ---------- */

function save() {
  try { localStorage.setItem(STORE, JSON.stringify({ ...state, isSample })); } catch { /* Private mode: the page still works. */ }
}
function load() {
  try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; }
}
function notify(text, undoable = false) {
  $('notice').textContent = text;
  $('undo').hidden = !undoable;
}
/** Structural change: keeps the old state for Undo and redraws the form. */
function change(next, message, focusId) {
  undoState = { state, isSample };
  state = next;
  isSample = false;
  drawInputs();
  save();
  notify(message, true);
  if (focusId) $(focusId)?.focus();
}

function resultText({ ranked, best }, buyer) {
  return [`Car deal comparison, sold or paid off after ${span(buyer.keepMonths)}`,
    ...ranked.map((r, i) => `${i + 1}. ${r.deal.name}${r === best ? ' (best)' : ''}: true cost ${usd(r.cost)}, ${r.financed > 0 ? `${usd(r.payment, 2)} a month for ${r.deal.term} months at ${pct(r.deal.apr)} APR, ` : ''}${usd(r.upfront)} at signing${r.problems.length ? `. ${problemText(r)}` : ''}`),
  ].join('\n');
}

function bindEvents() {
  const edited = () => { isSample = false; $('copy-text').hidden = true; notify(''); update(); save(); };
  $('deals').addEventListener('input', (e) => {
    const d = state.deals.find((x) => x.id === Number(e.target.closest('fieldset').dataset.id));
    d[e.target.dataset.key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    edited();
  });
  $('buyer').addEventListener('input', (e) => {
    const { key } = e.target.dataset;
    state.buyer[key] = e.target.type === 'checkbox' ? e.target.checked : key === 'keepMonths' ? Number(e.target.value) : e.target.value;
    edited();
  });
  $('deals').addEventListener('click', (e) => {
    const action = e.target.dataset.do;
    if (!action) return;
    const id = Number(e.target.closest('fieldset').dataset.id);
    const d = state.deals.find((x) => x.id === id);
    if (action === 'remove') change({ ...state, deals: state.deals.filter((x) => x !== d) }, `Removed ${d.name || 'the deal'}.`, 'undo');
    else if (state.deals.length >= LIMITS.deals) notify(`You can compare up to ${LIMITS.deals} deals.`);
    else {
      const fresh = blankDeal(state.deals);
      change({ ...state, deals: [...state.deals, { ...d, id: fresh.id, slot: fresh.slot, name: `${d.name} copy`.slice(0, 60) }] }, 'Deal duplicated.', `d${fresh.id}-name`);
    }
  });
  $('add').addEventListener('click', () => {
    const fresh = blankDeal(state.deals);
    change({ ...state, deals: [...state.deals, fresh] }, 'Deal added.', `d${fresh.id}-name`);
  });
  $('reset').addEventListener('click', () => { change(sampleState(), 'Sample loaded.'); isSample = true; save(); update(); });
  $('undo').addEventListener('click', () => {
    if (!undoState) return;
    ({ state, isSample } = undoState);
    undoState = null;
    drawInputs(); save(); notify('Undone.');
    $('add').focus();
  });
  $('copy').addEventListener('click', async () => {
    if (!update.result.ranked.length) { notify('Nothing to copy yet.'); return; }
    const text = resultText(update.result, update.buyer);
    try { await navigator.clipboard.writeText(text); notify('Results copied.'); } catch {
      $('copy-text').hidden = false; $('copy-text').value = text; $('copy-text').select();
      notify('Copying is blocked here. Select the text below and copy it.');
    }
  });

  const monthAt = (e) => {
    const { L, R, W } = geometry;
    return Math.round(1 + ((e.clientX - svg.getBoundingClientRect().left - L) / (W - L - R)) * (chartData.months - 1));
  };
  svg.addEventListener('pointermove', (e) => showMonth(monthAt(e)));
  svg.addEventListener('pointerdown', (e) => showMonth(monthAt(e)));
  svg.addEventListener('pointerleave', hideMonth);
  svg.addEventListener('blur', hideMonth);
  svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) showMonth(chartData.keep); });
  svg.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (move) { e.preventDefault(); showMonth((hover ?? chartData.keep) + move); }
  });
  const chartSize = new ResizeObserver(drawChart);
  chartSize.observe(svg);
  const heroSeen = new IntersectionObserver(([entry]) => { $('bar').hidden = entry.isIntersecting; });
  heroSeen.observe($('verdict'));
}

function start(carried) {
  // `carried` survives a republish of the hosted page; localStorage covers ordinary reloads.
  const saved = carried?.state ?? load();
  state = restoreState(saved);
  isSample = state ? saved.isSample === true : true;
  state ??= sampleState();
  bindEvents();
  drawInputs();
}

const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ state: { ...state, isSample } }));
if (hot?.ready) hot.ready(start); else start(hot?.data);
