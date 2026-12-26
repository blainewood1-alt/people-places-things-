import { html, api, tick, flush, queue, shrink } from './lib.js';
import { AISLES, addDays, avoidHits, canonUnit, convertTemps, daysBetween, estimateDays, foodInfo, formatAmount, formatIngredient, parseIngredient } from './shared/ingredients.js';
import { COOKWARE, canCookWith, cookwareKey, cookwareName } from './shared/cookware.js';

const $ = (s, el = document) => el.querySelector(s);
const main = $('#main'), dialog = $('#dialog'), cookEl = $('#cook');
let S = null; // everything from the server
const ui = { q: '', filter: 'all', tag: '', pan: '', sort: 'newest', servings: {}, pans: {}, week: 0, showAllPans: {}, busy: {} };
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const day = (d, opts = { weekday: 'long' }) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...opts }).format(new Date(d + 'T00:00:00Z'));
const nice = (d) => { const n = daysBetween(S.today, d); return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : day(d, { weekday: 'short', month: 'short', day: 'numeric' }); };
const mins = (m) => (!m ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const recipe = (id) => S.recipes.find((r) => r.id === id);
const byId = (list, id) => S[list].find((x) => x.id === id);

// ---------- feedback ----------
let toastTimer;
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = html`<span>${msg}</span>${undo ? html`<button type="button">Undo</button>` : ''}`;
  t.classList.add('on');
  if (undo) $('button', t).onclick = () => { t.classList.remove('on'); attempt(undo); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), undo ? 8000 : 4000);
}
async function attempt(fn) {
  try { return await fn(); } catch (e) { if (e.status === 401) return login(); console.error(e); toast(e.message); return undefined; }
}
/** Runs a slow action with its button showing progress. */
async function busy(btn, label, fn) {
  if (btn.disabled) return;
  const old = btn.innerHTML;
  btn.disabled = true; btn.textContent = label;
  try { await fn(); } catch (e) { if (e.status === 401) login(); else { const err = $('.error', btn.closest('form, dialog, section') ?? main); if (err) err.textContent = e.message; else toast(e.message); } }
  finally { btn.disabled = false; btn.innerHTML = old; }
}

// ---------- data ----------
let loading, again;
async function load() {
  if (loading) { again = true; return loading; }
  loading = (async () => {
    do { again = false; const next = await api('GET', '/state'); for (const [id, c] of Object.entries(queue())) { const g = next.grocery.find((x) => x.id === id); if (g) g.checked = c; } S = next; } while (again);
  })();
  try { await loading; } finally { loading = null; }
  render();
}
let source, soon;
function listen() {
  source?.close();
  source = new EventSource('/api/events');
  source.onmessage = () => { clearTimeout(soon); soon = setTimeout(() => attempt(load), 120); };
}
function login() {
  source?.close(); S = null; closeDialog(); $('#top').innerHTML = '';
  main.innerHTML = html`<form class="login" data-form="login"><h1>Larder</h1><p>Your recipes, your kitchen, your week.</p>
    <label>Password<input type="password" name="password" autocomplete="current-password" required autofocus></label><p class="error" role="alert"></p><button class="primary">Sign in</button></form>`;
}

// ---------- shell ----------
const route = () => { const [, page = '', id = ''] = location.hash.split('/'); return { page: page || 'recipes', id }; };
const PAGES = [['recipes', 'Recipes'], ['kitchen', 'Kitchen'], ['plan', 'Plan'], ['groceries', 'Groceries']];
let lastRoute = '';
function render() {
  if (!S) return;
  const { page, id } = route(), left = S.grocery.filter((g) => !g.checked).length;
  $('#top').innerHTML = html`<a class="brand" href="#/">Larder</a><nav aria-label="Main">${PAGES.map(([k, n]) => html`<a href="#/${k === 'recipes' ? '' : k}" ${page === k || (page === 'recipe' && k === 'recipes') ? html`aria-current="page"` : ''}>${n}${k === 'groceries' && left ? html`<span class="count" aria-label="${left} to buy">${left}</span>` : ''}</a>`)}</nav>
    <button class="primary add" data-act="import">Add recipe</button><a class="gear" href="#/settings" ${page === 'settings' ? html`aria-current="page"` : ''}>Settings</a>`;
  // Keep what's being typed when something else in the app changes.
  const a = document.activeElement, focus = main.contains(a) && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
  const same = lastRoute === location.hash, y = scrollY;
  const kept = same ? [...main.querySelectorAll('input[id],textarea[id]')].filter((x) => !['checkbox', 'file'].includes(x.type) && x.value !== x.defaultValue).map((x) => [x.id, x.value]) : [];
  main.innerHTML = (S.offline ? html`<p class="banner">You're offline. This is the last version this device saw. You can still tick groceries.</p>` : '') + ({ recipe: recipePage, kitchen: kitchenPage, plan: planPage, groceries: groceryPage, settings: settingsPage, share: sharePage }[page] ?? recipesPage)(id);
  for (const [k, v] of kept) { const x = document.getElementById(k); if (x) x.value = v; }
  if (focus) { const x = document.getElementById(focus.id); if (x) { x.focus({ preventScroll: true }); try { x.setSelectionRange(focus.s, focus.e); } catch { /* not a text field */ } } }
  scrollTo(0, same ? y : 0);
  if (!same && lastRoute) main.focus({ preventScroll: true });
  lastRoute = location.hash;
  document.title = page === 'recipe' && recipe(id) ? `${recipe(id).title} · Larder` : 'Larder';
  if (['settings', 'share'].includes(page)) attempt(loadLinks);
}
addEventListener('hashchange', () => { closeDialog(); render(); });

function openDialog(content) { dialog.innerHTML = html`<button class="close" data-act="close" aria-label="Close">×</button>${content}`; if (!dialog.open) dialog.showModal(); dialog.scrollTop = 0; }
function closeDialog() { if (dialog.open) dialog.close(); }
dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

// ---------- shared pieces ----------
function useBy(p) {
  if (!p.expires) return '';
  const n = p.days ?? daysBetween(S.today, p.expires);
  const [cls, t] = n < 0 ? ['past', `${-n}d past`] : n === 0 ? ['now', 'Last day'] : n <= 3 ? ['now', `${n}d left`] : n <= 7 ? ['soon', `${n}d left`] : ['ok', day(p.expires, { month: 'short', day: 'numeric' })];
  return html`<span class="useby ${cls}" title="${p.estimated ? 'Estimated date' : 'Use by'} ${day(p.expires, { dateStyle: 'medium' })}">${p.estimated ? '~' : ''}${t}</span>`;
}
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 5, 7);
const picture = (r) => (r.image ? html`<img src="/images/${r.image}" alt="" loading="lazy">` : html`<span class="tile t${hue(r.title)}" aria-hidden="true">${[...r.title][0].toUpperCase()}</span>`);
const onHand = (r) => { const m = S.match[r.id]; return m?.total ? `${m.have.length} of ${m.total} on hand` : ''; };
const useSoon = (r) => (S.match[r.id]?.uses ?? []).filter((u) => u.days !== null && u.days <= 7);
const card = (r) => html`<a class="card" href="#/recipe/${r.id}"><span class="pic">${picture(r)}</span><span class="cardtext"><strong>${r.favorite ? html`<span class="heart" aria-label="Favorite">♥</span> ` : ''}${r.title}</strong>
  <span class="sub">${[mins(r.totalMin), onHand(r)].filter(Boolean).join(' · ')}</span>${useSoon(r).length ? html`<span class="uses">Uses ${useSoon(r).slice(0, 2).map((u) => u.name).join(', ')}</span>` : ''}</span></a>`;
const clashes = (r) => avoidHits(r.ingredients.map((i) => i.item), S.settings.avoid);

// ---------- recipes ----------
function recipesPage() {
  const tags = Object.entries(S.recipes.flatMap((r) => r.tags).reduce((c, t) => ({ ...c, [t]: (c[t] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).slice(0, 24).map(([t]) => t).sort();
  const pans = COOKWARE.filter((c) => S.recipes.some((r) => r.cookware.includes(c.id) || r.versions.some((v) => v.cookware.includes(c.id))));
  const jobs = S.imports.filter((i) => i.status !== 'done');
  if (!S.recipes.length && !jobs.length) return html`<section class="empty"><h1>Start with one recipe you love</h1><p>Paste a link from Instagram, TikTok, YouTube, Facebook or any website. Or add a screenshot or a photo of a cookbook page.</p>
    <p><button class="primary" data-act="import">Add a recipe</button></p><p class="sub">Moving from another copy of Larder? <a href="#/settings">Restore a backup</a>.</p></section>`;
  return html`<h1>Recipes</h1>${jobs.map(jobRow)}${(isIphone || isAndroid) && !localStorage.getItem('larder-share-tip') ? html`<div class="job"><div><strong>Save straight from Instagram</strong><span class="tip">Add Larder to your phone's share menu.</span></div><span class="row"><a class="button" href="#/share">Set it up</a><button data-act="hidetip">Not now</button></span></div>` : ''}
    <div class="finder"><input id="q" type="search" placeholder="Search by name, ingredient or tag" aria-label="Search recipes" value="${ui.q}" data-input="search">
      <label class="inline">Sort<select data-change="sort">${[['newest', 'Newest'], ['use', 'Uses what I have'], ['quick', 'Quickest'], ['rating', 'Top rated'], ['az', 'A to Z']].map(([v, n]) => html`<option value="${v}" ${ui.sort === v ? html`selected` : ''}>${n}</option>`)}</select></label>
      ${pans.length ? html`<label class="inline">Cook in<select data-change="pan"><option value="">Any pan</option>${pans.map((c) => html`<option value="${c.id}" ${ui.pan === c.id ? html`selected` : ''}>${c.name}</option>`)}</select></label>` : ''}
      ${tags.length ? html`<label class="inline">Tag<select data-change="tag"><option value="">All</option>${tags.map((t) => html`<option ${ui.tag === t ? html`selected` : ''}>${t}</option>`)}</select></label>` : ''}</div>
    <div class="chips" role="group" aria-label="Filter">${[['all', 'All'], ['fav', 'Favorites'], ['quick', '30 min or less'], ['ready', 'Nearly everything on hand'], ['mine', 'Fits my cookware']].filter(([k]) => k !== 'mine' || S.settings.cookware.length).map(([k, n]) => html`<button data-act="filter" data-k="${k}" aria-pressed="${ui.filter === k ? 'true' : 'false'}">${n}</button>`)}</div>
    <div id="grid">${grid()}</div>`;
}
function grid() {
  const words = ui.q.toLowerCase().split(/\s+/).filter(Boolean), m = S.match;
  let list = S.recipes.filter((r) => { const t = [r.title, r.cuisine, r.course, ...r.tags, ...r.ingredients.map((i) => i.item)].join(' ').toLowerCase(); return words.every((w) => t.includes(w)); });
  if (ui.tag) list = list.filter((r) => r.tags.includes(ui.tag));
  if (ui.pan) list = list.filter((r) => r.cookware.includes(ui.pan) || r.versions.some((v) => v.cookware.includes(ui.pan)));
  list = list.filter({ all: () => true, fav: (r) => r.favorite, quick: (r) => r.totalMin && r.totalMin <= 30, ready: (r) => m[r.id].total && m[r.id].have.length / m[r.id].total >= 0.75, mine: (r) => canCookWith(r, S.settings.cookware) }[ui.filter]);
  const by = { use: (a, b) => m[b.id].score - m[a.id].score, quick: (a, b) => (a.totalMin || 1e9) - (b.totalMin || 1e9), rating: (a, b) => b.rating - a.rating, az: (a, b) => a.title.localeCompare(b.title) }[ui.sort];
  if (by) list = [...list].sort(by);
  return list.length ? html`<div class="cards">${list.map(card)}</div>` : html`<p class="none">No recipes match. <button class="link" data-act="clearfilters">Clear filters</button></p>`;
}
const jobRow = (j) => html`<div class="job ${j.status}"><div><strong>${j.status === 'failed' ? "Couldn't import" : j.stage || 'Waiting to start'}</strong><span class="sub">${j.url || (j.kind === 'photo' ? 'Photo' : j.kind === 'video' ? 'Video' : 'Pasted text')}</span>${j.error ? html`<p>${j.error}</p>` : ''}</div>
  ${j.status === 'working' ? html`<span class="spin" aria-hidden="true"></span>` : html`<span class="row">${j.url ? html`<button data-act="retry" data-id="${j.id}">Try again</button><button data-act="import" data-url="${j.url}">Add it another way</button>` : ''}<button data-act="dismiss" data-id="${j.id}">${j.status === 'waiting' ? 'Stop trying' : 'Dismiss'}</button></span>`}</div>`;

// ---------- one recipe ----------
/** The method for the chosen pans: as written, an adapted version, or advice when there isn't one yet. */
function method(r) {
  const chosen = ui.pans[r.id] ?? r.cookware, key = cookwareKey(chosen), original = key === cookwareKey(r.cookware);
  const version = original ? null : r.versions.find((v) => cookwareKey(v.cookware) === key);
  return { chosen, key, original, version, steps: (version?.steps ?? r.steps).map((s) => convertTemps(s, S.settings.units)) };
}
function panPicker(r) {
  const m = method(r), base = [...new Set([...r.cookware, ...m.chosen, ...r.versions.flatMap((v) => v.cookware), ...(S.settings.cookware.length ? S.settings.cookware : ['dutch-oven', 'skillet', 'sheet-pan'])])];
  const list = COOKWARE.filter((c) => ui.showAllPans[r.id] || base.includes(c.id));
  const names = m.chosen.map(cookwareName).join(' + ');
  return html`<section class="pans"><h2>Cook in</h2><p class="sub">Choose one, or more to use them together.</p>
    <div class="chips" role="group" aria-label="Cookware">${list.map((c) => html`<button data-act="pan" data-id="${r.id}" data-pan="${c.id}" aria-pressed="${m.chosen.includes(c.id) ? 'true' : 'false'}">${c.name}</button>`)}
      ${list.length < COOKWARE.length ? html`<button class="more" data-act="morepans" data-id="${r.id}">More</button>` : ''}</div>
    ${m.original ? html`<p class="state">${r.cookware.length ? html`As written: ${names}.` : "The recipe doesn't name a pan. Choose one to see how to use it."}</p>`
      : m.version ? html`<div class="state"><p><strong>Method for ${names}</strong></p>${m.version.changes.length ? html`<ul>${m.version.changes.map((c) => html`<li>${c}</li>`)}</ul>` : ''}<button class="link" data-act="panreset" data-id="${r.id}">Back to as written</button></div>`
        : !m.key ? html`<p class="state">Choose at least one pan. <button class="link" data-act="panreset" data-id="${r.id}">Back to as written</button></p>`
          : html`<div class="state"><ul>${m.chosen.map((id) => COOKWARE.find((c) => c.id === id)).map((c) => html`<li><strong>${c.name}:</strong> ${c.tip}</li>`)}</ul>
            ${S.ai ? html`<button class="primary" data-act="adapt" data-id="${r.id}">Rewrite the method for ${names}</button>` : html`<p class="sub">The steps below are still as written. To have them rewritten, ask Claude once it's connected, or add an API key in Settings.</p>`}
            <button class="link" data-act="panreset" data-id="${r.id}">Back to as written</button></div>`}</section>`;
}
function ingredientList(r) {
  const have = new Set(S.match[r.id]?.have), n = ui.servings[r.id] ?? r.servings, f = r.servings && n ? n / r.servings : 1;
  let section = '';
  return html`<ul class="ings">${r.ingredients.map((i, x) => { const head = i.section !== section ? (section = i.section) : ''; return html`${head ? html`<li class="head">${head}</li>` : ''}<li class="${have.has(x) ? 'have' : ''}"><span>${formatIngredient(i, f, S.settings.units)}</span>${have.has(x) ? html`<span class="tick" title="On hand" aria-label="on hand">✓</span>` : ''}</li>`; })}</ul>`;
}
function recipePage(id) {
  const r = recipe(id);
  if (!r) return html`<section class="empty"><h1>That recipe isn't here</h1><p>It may have been deleted.</p><p><a href="#/">Back to recipes</a></p></section>`;
  const m = method(r), n = ui.servings[r.id] ?? r.servings, bad = clashes(r), missing = S.match[r.id]?.missing.length ?? 0;
  return html`<article class="recipe">
    <div class="hero ${r.image ? '' : 'nopic'}">${r.image ? html`<img src="/images/${r.image}" alt="">` : ''}<div><h1>${r.title}</h1>${r.description ? html`<p>${r.description}</p>` : ''}
      <p class="facts">${[r.totalMin ? mins(r.totalMin) : [r.prepMin && `${mins(r.prepMin)} prep`, r.cookMin && `${mins(r.cookMin)} cook`].filter(Boolean).join(', '), r.cuisine, r.cooked.length && `Made ${r.cooked.length === 1 ? 'once' : `${r.cooked.length} times`}, last ${nice(r.cooked.at(-1)).toLowerCase().replace(/^\w{3},/, (x) => cap(x))}`].filter(Boolean).map((x) => html`<span>${x}</span>`)}
        ${r.source.url ? html`<a href="${r.source.url}" target="_blank" rel="noopener noreferrer">${r.source.name || 'Original'}</a>` : r.source.name && r.source.kind !== 'manual' ? html`<span>${r.source.name}</span>` : ''}</p>
      <div class="row"><button class="primary" data-act="cook" data-id="${id}" ${m.steps.length ? '' : html`disabled`}>Start cooking</button><button data-act="toplan" data-id="${id}">Add to plan</button><button data-act="made" data-id="${id}">I made this</button><button data-act="fav" data-id="${id}" aria-pressed="${r.favorite ? 'true' : 'false'}">${r.favorite ? '♥ Favorite' : '♡ Favorite'}</button></div></div></div>
    ${bad.length ? html`<p class="warn"><strong>On your avoid list:</strong> ${[...new Set(bad.map((b) => `${b.item} (${b.rule})`))].join(', ')}</p>` : ''}
    ${r.review.length ? html`<div class="check"><strong>Check this import</strong><ul>${r.review.map((x) => html`<li>${x}</li>`)}</ul><div class="row"><button data-act="edit" data-id="${id}">Edit</button><button data-act="reviewed" data-id="${id}">Looks right</button></div></div>` : ''}
    <div class="cols"><section class="ingcol"><div class="between"><h2>Ingredients</h2>${r.servings ? html`<div class="stepper" role="group" aria-label="Servings"><button data-act="serv" data-id="${id}" data-d="-1" aria-label="Fewer servings" ${n <= 1 ? html`disabled` : ''}>−</button><span><b>${n}</b> ${n === 1 ? 'serving' : 'servings'}</span><button data-act="serv" data-id="${id}" data-d="1" aria-label="More servings">+</button></div>` : ''}</div>
        ${ingredientList(r)}${missing ? html`<button data-act="shop" data-id="${id}">Add ${plural(missing, 'missing item')} to groceries</button>` : S.match[r.id]?.total ? html`<p class="sub">You have everything.</p>` : ''}</section>
      <div>${panPicker(r)}<section><h2>Method</h2>${m.steps.length ? html`<ol class="steps">${m.steps.map((s) => html`<li>${s}</li>`)}</ol>` : html`<p class="sub">No method yet.</p>`}</section>
        ${r.notes ? html`<section><h2>Notes</h2><p class="pre">${r.notes}</p></section>` : ''}${r.nutrition ? html`<section><h2>Nutrition per serving</h2><p>${r.nutrition}</p><p class="sub">From the original recipe.</p></section>` : ''}
        ${S.ai ? html`<section><h2>Ask about this recipe</h2><form data-form="ask" data-id="${id}" class="row grow"><input id="askq" name="question" placeholder="What can I use instead of cream?" aria-label="Question" required maxlength="500"><button>Ask</button></form><p class="error" role="alert"></p><p id="answer" class="pre" aria-live="polite">${ui.answer?.id === id ? ui.answer.text : ''}</p></section>` : ''}</div></div>
    <footer class="row"><span class="stars" role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map((x) => html`<button data-act="rate" data-id="${id}" data-n="${x}" aria-label="${x} of 5" aria-pressed="${r.rating >= x ? 'true' : 'false'}">${r.rating >= x ? '★' : '☆'}</button>`)}</span><button data-act="edit" data-id="${id}">Edit</button><button data-act="print">Print</button><button data-act="copy" data-id="${id}">Share</button><button class="danger" data-act="del" data-id="${id}">Delete</button></footer></article>`;
}
function editForm(r) {
  let sec = '';
  const ings = (r?.ingredients ?? []).map((i) => { const h = i.section !== sec ? (sec = i.section, `${sec || 'Everything else'}:\n`) : ''; return h + formatIngredient(i); }).join('\n');
  openDialog(html`<form data-form="recipe" data-id="${r?.id ?? ''}"><h2>${r ? 'Edit recipe' : 'Write a recipe'}</h2>
    <label>Title<input name="title" required maxlength="200" value="${r?.title}"></label><label>Description<input name="description" value="${r?.description}"></label>
    <div class="fields"><label>Servings<input name="servings" type="number" min="1" step="any" value="${r?.servings}"></label><label>Prep (min)<input name="prepMin" type="number" min="0" value="${r?.prepMin}"></label><label>Cook (min)<input name="cookMin" type="number" min="0" value="${r?.cookMin}"></label><label>Total (min)<input name="totalMin" type="number" min="0" value="${r?.totalMin}"></label></div>
    <label>Ingredients<textarea name="ingredients" rows="9" placeholder="2 cups flour&#10;1 tsp salt&#10;Sauce:&#10;1 can tomatoes">${ings}</textarea><small>One per line. End a line with a colon to start a section.</small></label>
    <label>Method<textarea name="steps" rows="9">${(r?.steps ?? []).join('\n\n')}</textarea><small>Leave a blank line between steps.</small></label>
    <fieldset><legend>Cookware</legend><div class="checks">${COOKWARE.map((c) => html`<label class="checkbox"><input type="checkbox" name="cookware" value="${c.id}" ${r?.cookware.includes(c.id) ? html`checked` : ''}>${c.name}</label>`)}</div></fieldset>
    <div class="fields"><label>Tags<input name="tags" value="${r?.tags.join(', ')}" placeholder="weeknight, soup"></label><label>Cuisine<input name="cuisine" value="${r?.cuisine}"></label><label>Meal or course<input name="course" value="${r?.course}" placeholder="dinner"></label></div>
    <label>Notes<textarea name="notes" rows="3">${r?.notes}</textarea></label><label>Photo<input type="file" name="photo" accept="image/*"></label><label>Link<input name="url" type="url" value="${r?.source.url}"></label>
    ${r?.versions.length ? html`<p class="sub">Changing the ingredients or method removes the versions written for other pans.</p>` : ''}<p class="error" role="alert"></p><div class="row"><button class="primary">Save</button><button type="button" data-act="close">Cancel</button></div></form>`);
}
function importDialog(url = '') {
  openDialog(html`<form data-form="import"><h2>Add a recipe</h2>${/instagram\.com/.test(url) ? html`<p class="check">Quickest way to get this reel: open it in Instagram, tap <b>more</b> to show the whole caption, then take screenshots or record your screen while you scroll through it.</p>` : ''}<label>Link<input name="url" inputmode="url" value="${url}" placeholder="Instagram, TikTok, YouTube, Facebook or a website" ${url ? '' : html`autofocus`}></label>
    <label>Photos, screenshots or a screen recording<input type="file" name="photos" accept="image/*,video/*" multiple><small>${S.ai ? 'Cookbook pages, screenshots of a post, or a recording of a reel. Pick several photos if it runs over more than one.' : 'Reading photos and videos needs an API key in the server settings. Or send the photo to Claude once it is connected.'}</small></label>
    <label>Or paste the text<textarea name="text" rows="5" placeholder="A caption, message or email">${''}</textarea></label><p class="error" role="alert"></p>
    <div class="row"><button class="primary">Import</button><button type="button" data-act="write">Write it myself</button></div></form>`);
}

// ---------- kitchen ----------
function kitchenPage() {
  const items = S.pantry.map((p) => ({ ...p, days: p.expires ? daysBetween(S.today, p.expires) : null }));
  const past = items.filter((p) => p.days !== null && p.days < 0), soon = items.filter((p) => p.days !== null && p.days >= 0 && p.days <= 7);
  const best = S.recipes.filter((r) => S.match[r.id].score > 0 && canCookWith(r, S.settings.cookware) && !clashes(r).length).sort((a, b) => S.match[b.id].score - S.match[a.id].score).slice(0, 6);
  const row = (p) => html`<li><button class="item" data-act="pantryedit" data-id="${p.id}"><span>${p.name}</span><span class="sub">${formatAmount(p.qty, p.unit)}</span></button>${useBy(p)}<button class="x" data-act="pantrydel" data-id="${p.id}" aria-label="Remove ${p.name}">×</button></li>`;
  return html`<div class="between"><h1>Kitchen</h1>${items.length && S.recipes.length ? html`<button class="primary" data-act="planner" data-mode="pantry">Plan meals around this</button>` : ''}</div>
    <form data-form="pantry" class="quick"><input id="pname" name="name" placeholder="Add food, e.g. 2 lb chicken thighs" aria-label="Food to add" required autocomplete="off" data-input="guess"><label class="inline">Use by<input id="pdate" type="date" name="expires"></label><button>Add</button><button type="button" data-act="scan">Scan a receipt or shelf</button></form><p class="error" role="alert"></p>
    ${!items.length ? html`<section class="empty small"><h2>What's in your kitchen?</h2><p>Add what you have and Larder will suggest what to cook, starting with whatever goes off first. Dates marked ~ are estimates. Set your own whenever the packet says otherwise.</p></section>` : ''}
    ${soon.length ? html`<section class="first"><h2>Use first</h2><ul class="labels">${soon.map((p) => html`<li><button data-act="pantryedit" data-id="${p.id}">${p.name}${useBy(p)}</button></li>`)}</ul></section>` : ''}
    ${best.length ? html`<section><h2>${soon.length ? 'Cook these to use it up' : 'You could make'}</h2><div class="cards">${best.map(card)}</div></section>` : ''}
    ${past.length ? html`<section class="pastbox"><h2>Past its date</h2><p class="sub">Left out of suggestions. Check each one, then throw it out or change the date.</p><ul class="plain">${past.map(row)}</ul></section>` : ''}
    <div class="places">${[['fridge', 'Fridge'], ['freezer', 'Freezer'], ['pantry', 'Cupboard']].map(([k, n]) => { const l = items.filter((p) => p.location === k && !(p.days !== null && p.days < 0)); return l.length ? html`<section><h2>${n}</h2><ul class="plain">${l.map(row)}</ul></section>` : ''; })}</div>`;
}
function pantryDialog(p) {
  openDialog(html`<form data-form="pantryedit" data-id="${p.id}"><h2>${p.name}</h2><label>Name<input name="name" value="${p.name}" required></label>
    <div class="fields"><label>Amount<input name="qty" type="number" step="any" min="0" value="${p.qty}"></label><label>Unit<input name="unit" value="${p.unit}" placeholder="g, cup, can"></label></div>
    <div class="fields"><label>Kept in<select name="location">${[['fridge', 'Fridge'], ['freezer', 'Freezer'], ['pantry', 'Cupboard']].map(([k, n]) => html`<option value="${k}" ${p.location === k ? html`selected` : ''}>${n}</option>`)}</select></label><label>Use by<input type="date" name="expires" value="${p.expires}"></label></div>
    ${p.estimated ? html`<p class="sub">This date is an estimate for typical storage. Trust the packet and your senses over it.</p>` : ''}<p class="error" role="alert"></p><div class="row"><button class="primary">Save</button><button type="button" class="danger" data-act="pantrydel" data-id="${p.id}">Used up</button></div></form>`);
}

// ---------- plan ----------
const weekStart = () => { const d = (new Date(S.today + 'T00:00:00Z').getUTCDay() + 6) % 7; return addDays(S.today, -d + ui.week * 7); };
function planPage() {
  const start = weekStart(), days = [...Array(7)].map((_, i) => addDays(start, i)), end = days[6], any = S.plan.some((p) => p.date >= start && p.date <= end);
  return html`<div class="between"><h1>${ui.week === 0 ? 'This week' : ui.week === 1 ? 'Next week' : `Week of ${day(start, { month: 'short', day: 'numeric' })}`}</h1><div class="row"><button data-act="week" data-d="-1" aria-label="Previous week">‹</button>${ui.week ? html`<button data-act="week" data-d="0">Today</button>` : ''}<button data-act="week" data-d="1" aria-label="Next week">›</button></div></div>
    <div class="row"><button class="primary" data-act="planner" data-mode="pantry">Plan for me</button>${any ? html`<button data-act="grocerybuild" data-from="${start < S.today ? S.today : start}" data-to="${end}">Make grocery list</button>` : ''}</div>
    <div class="week">${days.filter((d) => ui.week || d >= S.today || S.plan.some((p) => p.date === d)).map((d) => { const l = S.plan.filter((p) => p.date === d); return html`<section class="${d === S.today ? 'today' : ''} ${d < S.today ? 'gone' : ''}"><h2>${day(d, { weekday: 'long' })} <span>${day(d, { month: 'short', day: 'numeric' })}</span></h2>
      <ul>${l.map((p) => html`<li class="${p.cooked ? 'done' : ''}"><span class="mealname">${cap(p.meal)}</span><div>${p.recipe_id && recipe(p.recipe_id) ? html`<a href="#/recipe/${p.recipe_id}" data-act="openplan" data-id="${p.id}">${p.title}</a>` : html`<span>${p.title}</span>`}${p.note ? html`<span class="sub">${p.note}</span>` : ''}</div>
        <span class="row tight">${p.cooked ? html`<span class="sub">Cooked</span>` : p.recipe_id && recipe(p.recipe_id) ? html`<button data-act="made" data-id="${p.recipe_id}" data-plan="${p.id}">Cooked</button>` : ''}<button data-act="planmove" data-id="${p.id}">Change</button></span></li>`)}</ul><button class="addmeal" data-act="planadd" data-date="${d}">+ Add a meal</button></section>`; })}</div>`;
}
function planAddDialog({ date = S.today, id = '', edit } = {}) {
  openDialog(html`<form data-form="planadd" data-id="${edit?.id ?? ''}"><h2>${edit ? 'Change this meal' : 'Add a meal'}</h2>
    ${edit ? html`<p><strong>${edit.title}</strong></p>` : html`<label>Recipe<select name="recipe_id"><option value="">Something else</option>${[...S.recipes].sort((a, b) => a.title.localeCompare(b.title)).map((r) => html`<option value="${r.id}" ${r.id === id ? html`selected` : ''}>${r.title}</option>`)}</select></label><label>Or type it<input name="title" placeholder="Leftovers, eating out"></label>`}
    <div class="fields"><label>Day<input type="date" name="date" required value="${edit?.date ?? date}"></label><label>Meal<select name="meal">${MEALS.map((m) => html`<option value="${m}" ${(edit?.meal ?? 'dinner') === m ? html`selected` : ''}>${cap(m)}</option>`)}</select></label><label>Servings<input type="number" min="1" name="servings" value="${edit?.servings ?? ui.servings[id] ?? S.settings.servings}"></label></div>
    <p class="error" role="alert"></p><div class="row"><button class="primary">${edit ? 'Save' : 'Add'}</button>${edit ? html`<button type="button" class="danger" data-act="plandel" data-id="${edit.id}">Remove from plan</button>` : ''}</div></form>`);
}
function plannerDialog(mode = 'pantry') {
  const start = ui.week > 0 && route().page === 'plan' ? weekStart() : S.today;
  openDialog(html`<form data-form="planner"><h2>Plan for me</h2>
    <fieldset class="modes"><legend>What matters most?</legend>
      <label><input type="radio" name="mode" value="pantry" ${mode === 'pantry' ? html`checked` : ''}><span><strong>Use what I have</strong>Food closest to its use-by date goes first.</span></label>
      <label><input type="radio" name="mode" value="balanced" ${mode !== 'pantry' ? html`checked` : ''}><span><strong>A varied week</strong>Mixes favorites and variety, with more shopping.</span></label></fieldset>
    <div class="fields"><label>Starting<input type="date" name="start" value="${start}" min="${S.today}" required></label><label>Days<input type="number" name="days" min="1" max="14" value="5" required></label><label>Servings<input type="number" name="servings" min="1" max="50" value="${S.settings.servings}"></label></div>
    <fieldset><legend>Meals</legend><div class="checks">${MEALS.map((m) => html`<label class="checkbox"><input type="checkbox" name="meal" value="${m}" ${m === 'dinner' ? html`checked` : ''}>${cap(m)}</label>`)}</div></fieldset>
    ${S.ai ? html`<label class="checkbox"><input type="checkbox" name="allowNew">Write new recipes when none of mine fit</label><label>Anything else?<input name="wishes" placeholder="Quick on Tuesday, no soup" maxlength="500"></label>` : html`<p class="sub">Without an API key, Larder picks from your saved recipes by what's on hand and what expires first. With one, it also takes requests and can write new recipes.</p>`}
    <p class="error" role="alert"></p><button class="primary">Suggest a plan</button></form>`);
}
function proposalDialog(p) {
  ui.proposal = p;
  openDialog(html`<form data-form="accept"><h2>Suggested plan</h2>${p.note ? html`<p>${p.note}</p>` : ''}
    <ul class="proposal">${p.meals.map((m, i) => { const taken = S.plan.some((x) => x.date === m.date && x.meal === m.meal && !x.cooked); return html`<li><label><input type="checkbox" name="m" value="${i}" ${m.title ? html`checked` : html`disabled`}><span><span class="mealname">${nice(m.date)}, ${m.meal}</span><strong>${m.title || 'Nothing suitable'}</strong>${m.new_recipe ? html` <span class="badge">New</span>` : ''}<span class="sub">${m.reason}${m.total ? ` ${m.have} of ${m.total} ingredients on hand.` : ''}${taken && m.title ? ' Replaces what is planned.' : ''}</span></span></label></li>`; })}</ul>
    ${p.unused.length ? html`<p class="check">Still unplanned and due within a week: ${p.unused.map((u) => u.name).join(', ')}.</p>` : ''}<p class="error" role="alert"></p>
    <div class="row"><button class="primary">Add to my plan</button><button type="button" data-act="planner" data-mode="pantry">Start over</button></div></form>`);
}

// ---------- groceries ----------
function groceryPage() {
  const todo = S.grocery.filter((g) => !g.checked), done = S.grocery.filter((g) => g.checked);
  const row = (g) => html`<li><label><input type="checkbox" data-change="tick" data-id="${g.id}" ${g.checked ? html`checked` : ''}><span>${g.name}${g.note ? html`<span class="sub">${g.note}</span>` : ''}</span><span class="amt">${g.qty !== null ? formatAmount(g.qty, g.unit) : ''}</span></label><button class="x" data-act="grocdel" data-id="${g.id}" aria-label="Remove ${g.name}">×</button></li>`;
  const aisles = [...new Set([...AISLES, ...todo.map((g) => g.aisle)])];
  return html`<div class="between"><h1>Groceries</h1>${S.grocery.length ? html`<div class="row"><button data-act="groccopy">Share list</button><button data-act="grocclear">Clear all</button></div>` : ''}</div>
    <form data-form="grocery" class="quick"><input id="gname" name="name" placeholder="Add an item, e.g. 2 lemons" aria-label="Item to add" required autocomplete="off"><button>Add</button></form>
    ${!S.grocery.length ? html`<section class="empty small"><h2>Nothing to buy</h2><p>Add items here, or plan some meals and Larder will list what you're missing.</p><p><a href="#/plan">Go to the plan</a></p></section>` : ''}
    <div class="aisles">${aisles.map((a) => { const l = todo.filter((g) => g.aisle === a); return l.length ? html`<section><h2>${a}</h2><ul class="shop">${l.map(row)}</ul></section>` : ''; })}</div>
    ${done.length ? html`<section class="basket"><div class="between"><h2>In the basket</h2><div class="row"><button class="primary" data-act="putaway">Put away in my kitchen</button><button data-act="clearchecked">Just clear</button></div></div><ul class="shop">${done.map(row)}</ul></section>` : ''}`;
}

// ---------- settings ----------
function settingsPage() {
  const s = S.settings;
  return html`<h1>Settings</h1>
    <section><h2>Your household</h2><form data-form="settings"><div class="fields"><label>Usual servings<input id="sserv" type="number" name="servings" min="1" max="50" value="${s.servings}"></label><label>Units<select name="units">${[['original', 'As written'], ['us', 'US cups and ounces'], ['metric', 'Metric']].map(([k, n]) => html`<option value="${k}" ${s.units === k ? html`selected` : ''}>${n}</option>`)}</select></label></div>
      <label>Never include<input id="savoid" name="avoid" value="${s.avoid.join(', ')}" placeholder="nuts, shellfish, cilantro"><small>Understands groups such as dairy, gluten, nuts, egg, shellfish, fish, soy, sesame and meat. It checks ingredient names only, so always read labels if someone has an allergy.</small></label>
      <label>What you like<textarea id="spref" name="preferences" rows="2" placeholder="Quick weeknights, lots of vegetables, one new thing a week">${s.preferences}</textarea></label>
      <fieldset><legend>Cookware you own</legend><p class="sub">Used for the "Cook in" choices and to plan only what you can make.</p><div class="checks">${COOKWARE.map((c) => html`<label class="checkbox"><input type="checkbox" name="cookware" value="${c.id}" ${s.cookware.includes(c.id) ? html`checked` : ''}>${c.name}</label>`)}</div></fieldset>
      <label>Always in the cupboard<input id="sstap" name="staples" value="${s.staples.join(', ')}"><small>Never added to grocery lists.</small></label><p class="error" role="alert"></p><button class="primary">Save</button></form></section>
    <section><h2>Connect Claude</h2><p>Claude can look through your recipes and kitchen, then write a meal plan or grocery list straight into Larder.</p><div id="links"><p class="sub">Loading…</p></div></section>
    <section><h2>Save from other apps</h2><p>Add Larder to your phone's share menu, so you can save a post without leaving Instagram.</p><p><a class="button" href="#/share">Set it up</a></p></section>
    <section><h2>Built-in AI</h2><p>${S.ai ? 'On. Larder can read photos and videos, plan meals and adapt recipes to your pans.' : 'Off. To read photos and videos, plan with AI and adapt recipes to your pans, set ANTHROPIC_API_KEY on the server and restart. Everything else works without it.'}</p>${S.video ? '' : html`<p class="sub">yt-dlp isn't installed on the server, so Larder can read captions but not the videos themselves.</p>`}</section>
    <section><h2>Backup</h2><p>Your recipes belong to you. The backup holds everything, photos included.</p><div class="row"><a class="button" href="/api/backup" download>Download backup</a><label class="button">Restore a backup<input type="file" accept="application/json,.json" data-change="restore" class="hide"></label></div></section>
    ${S.locked ? html`<section><button data-act="logout">Sign out</button></section>` : ''}`;
}
// ---------- share menu setup ----------
const isIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(navigator.userAgent), installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
let installPrompt;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; if (route().page === 'share') render(); });
function sharePage() {
  const os = ui.phone ?? (isAndroid ? 'android' : 'iphone'), l = ui.links;
  const step = (n, body) => html`<li>${body}</li>`;
  return html`<h1>Save from Instagram and other apps</h1><p>Set this up once. After that, tap Share on any reel, video or web page and choose Larder.</p>
    <div class="chips" role="group" aria-label="Your phone">${[['iphone', 'iPhone'], ['android', 'Android']].map(([k, n]) => html`<button data-act="phone" data-k="${k}" aria-pressed="${os === k ? 'true' : 'false'}">${n}</button>`)}</div>
    ${l && !l.https ? html`<p class="check">Your phone can't reach this copy yet, because it's running on ${location.hostname}. Put Larder online first (see the README), then open this page there.</p>` : ''}
    ${os === 'android' ? html`<section><h2>Install Larder</h2><ol class="steps">${step(1, installPrompt ? html`<button class="primary" data-act="install">Install Larder</button>` : installed ? 'Done. Larder is installed.' : html`Open this page in Chrome, tap the menu, then <b>Add to Home screen</b> and <b>Install</b>.`)}${step(2, html`In Instagram, tap the paper plane, then <b>Share to…</b>, then the <b>Larder</b> icon. It can take a few minutes to appear after installing.`)}${step(3, 'Screenshots and screen recordings can be shared to Larder from your gallery the same way.')}</ol></section>`
    : html`<section><h2>Add the shortcut</h2><p class="sub">Apple doesn't let web apps into the share menu, so this uses Apple's own Shortcuts app.</p><ol class="steps">
      ${step(1, html`<button class="primary" data-act="copylink" data-k="share">Copy my private address</button>`)}
      ${step(2, html`Open <b>Shortcuts</b>, tap <b>+</b>, and name it <b>Save to Larder</b>. Tap its icon to pick a color and symbol.`)}
      ${step(3, html`Tap the info button and turn on <b>Show in Share Sheet</b>. Set it to receive <b>URLs</b> and <b>Safari web pages</b>.`)}
      ${step(4, html`Add the action <b>Get URLs from Input</b>, with <b>Shortcut Input</b> as the input. Then add <b>Get Contents of URL</b>. Paste your address into it, and right after it insert the variable <b>URLs</b>.`)}
      ${step(5, html`Add the action <b>Show Notification</b> and set it to show <b>Contents of URL</b>. This tells you it worked.`)}
      ${step(6, html`In Instagram, tap the paper plane, then <b>Share to…</b>, then <b>Save to Larder</b>. To keep it at the top, scroll down in the share menu, tap <b>Edit Actions</b> and add it to favorites.`)}</ol></section>
      <section><h2>For posts Instagram hides</h2><p>Make a second shortcut called <b>Save picture to Larder</b> that receives <b>Images</b> and <b>Media</b>. Use the same action and address, ending before <b>?url=</b>, set Method to <b>POST</b> and Request Body to <b>File</b>, and choose Shortcut Input as the file. Then share a screenshot or screen recording to it from Photos.</p></section>
      <section><h2>Put Larder on your Home Screen</h2><p>In Safari, tap Share, then <b>Add to Home Screen</b>. It opens like any other app and has its own icon.</p></section>`}
    <p class="sub">The private address can only add recipes. It can't read or change anything. <button class="link" data-act="rotate" data-k="import">Replace it</button> if it gets out.</p>`;
}
async function loadLinks() { if (!ui.links) { ui.links = await api('GET', '/links'); if (route().page === 'share') render(); } showLinks(); }
function showLinks() {
  const l = ui.links, el = $('#links');
  if (!el) return;
  el.innerHTML = html`${l.https ? html`<ol><li>In Claude, open <b>Settings → Connectors → Add custom connector</b>.</li><li>Paste this private link and save.</li><li>Ask: "Plan dinners this week from my Larder, using what expires first, then make the grocery list."</li></ol>`
    : html`<p class="check">The Claude app needs a public https address, and this copy is running on ${location.hostname}. Put Larder online first (see the README). Claude Code on this computer can use the link now.</p>`}
    <div class="secret"><code>${l.mcp.replace(/[^/]+$/, '••••••••')}</code><button data-act="copylink" data-k="mcp">Copy link</button><button data-act="rotate" data-k="mcp">Replace link</button></div><p class="sub">Anyone with this link can read and change your Larder. Replacing it disconnects whatever was using the old one.</p>
`;
}

// ---------- cook mode ----------
let wake, cook = null;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported or not allowed */ } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (cook) keepAwake(); if (S) attempt(async () => { await flush(); await load(); }); } });
function startCook(id) { cook = { id, step: 0 }; cookEl.hidden = false; document.body.classList.add('cooking'); keepAwake(); drawCook(); }
function stopCook() { cook = null; cookEl.hidden = true; cookEl.innerHTML = ''; document.body.classList.remove('cooking'); wake?.release(); wake = null; }
const TIME = /(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/gi;
function drawCook() {
  const r = recipe(cook.id); if (!r) return stopCook();
  const m = method(r), text = m.steps[cook.step], last = cook.step === m.steps.length - 1;
  const times = [...text.matchAll(TIME)].map((t) => ({ label: t[0], s: Math.round(+t[1] * (/^h/i.test(t[3]) ? 3600 : /^m/i.test(t[3]) ? 60 : 1)) })).filter((t) => t.s >= 20 && t.s <= 86400);
  cookEl.innerHTML = html`<div class="between"><strong>${r.title}${m.version ? ` (${m.chosen.map(cookwareName).join(' + ')})` : ''}</strong><button data-act="cookend">Close</button></div>
    <progress max="${m.steps.length}" value="${cook.step + 1}" aria-label="Step ${cook.step + 1} of ${m.steps.length}"></progress><p class="sub">Step ${cook.step + 1} of ${m.steps.length}</p><p class="big" tabindex="-1">${text}</p>
    ${times.length ? html`<div class="row">${times.map((t) => html`<button data-act="timer" data-s="${t.s}" data-label="${r.title}, step ${cook.step + 1}">Start ${t.label} timer</button>`)}</div>` : ''}
    <details ${cook.open ? html`open` : ''}><summary>Ingredients</summary>${ingredientList(r)}</details>
    <div class="cooknav"><button data-act="cookstep" data-d="-1" ${cook.step ? '' : html`disabled`}>Back</button>${last ? html`<button class="primary" data-act="cookdone">Done, I made this</button>` : html`<button class="primary" data-act="cookstep" data-d="1">Next step</button>`}</div>`;
  $('details', cookEl).ontoggle = (e) => { if (cook) cook.open = e.target.open; };
}
let timers = [], sound;
function drawTimers() {
  const el = $('#timers');
  el.innerHTML = timers.map((t) => { const left = Math.max(0, Math.ceil((t.end - Date.now()) / 1000)); const c = left >= 3600 ? `${Math.floor(left / 3600)}:${String(Math.floor(left / 60) % 60).padStart(2, '0')}` : Math.floor(left / 60); return html`<div class="${left ? '' : 'ring'}"><span>${t.label}</span><b>${left ? `${c}:${String(left % 60).padStart(2, '0')}` : 'Time!'}</b><button data-act="timerstop" data-id="${t.id}">${left ? 'Cancel' : 'Stop'}</button></div>`; }).join('');
}
function beep() {
  if (!sound) return;
  for (let i = 0; i < 3; i++) { const o = sound.createOscillator(), g = sound.createGain(); o.frequency.value = 880; g.gain.value = 0.2; o.connect(g).connect(sound.destination); o.start(sound.currentTime + i * 0.25); o.stop(sound.currentTime + i * 0.25 + 0.15); }
}
setInterval(() => { if (!timers.length) return; if (timers.some((t) => t.end <= Date.now())) { beep(); navigator.vibrate?.(300); } drawTimers(); }, 1000);

async function madeDialog(id, plan = '') {
  const r = recipe(id), n = byId('plan', plan)?.servings ?? ui.servings[id] ?? r.servings;
  const use = await api('GET', `/recipes/${id}/usage${n ? `?servings=${n}` : ''}`);
  openDialog(html`<form data-form="made" data-id="${id}" data-plan="${plan}"><h2>You made ${r.title}</h2>${use.length ? html`<p>Update your kitchen? Tick what's gone and correct any amount left.</p><ul class="proposal">${use.map((u) => html`<li><label><input type="checkbox" name="gone" value="${u.id}" ${u.left === 0 ? html`checked` : ''}><span><strong>${u.name}</strong><span class="sub">All gone</span></span></label>${u.qty !== null ? html`<label class="inline">Left<input type="number" step="any" min="0" name="left-${u.id}" value="${u.left ?? u.qty}"> ${u.unit}</label>` : ''}</li>`)}</ul>` : html`<p>Nothing from your kitchen list was used.</p>`}
    <p class="error" role="alert"></p><button class="primary">Save</button></form>`);
}

// ---------- actions ----------
const act = {
  phone: (d) => { ui.phone = d.k; render(); },
  install: async () => { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; render(); },
  hidetip: () => { localStorage.setItem('larder-share-tip', '1'); render(); },
  close: closeDialog,
  import: (d) => importDialog(d.url),
  write: () => editForm(null),
  retry: async (d) => { const j = byId('imports', d.id); await api('DELETE', `/import/${d.id}`); await api('POST', '/import', { url: j.url }); },
  dismiss: (d) => api('DELETE', `/import/${d.id}`),
  filter: (d) => { ui.filter = d.k; render(); },
  clearfilters: () => { Object.assign(ui, { q: '', filter: 'all', tag: '', pan: '' }); $('#q').value = ''; $('#q').defaultValue = ''; render(); },
  pan: (d) => { const r = recipe(d.id), cur = ui.pans[d.id] ?? r.cookware; ui.pans[d.id] = cur.includes(d.pan) ? cur.filter((x) => x !== d.pan) : [...cur, d.pan]; render(); },
  morepans: (d) => { ui.showAllPans[d.id] = true; render(); },
  panreset: (d) => { delete ui.pans[d.id]; render(); },
  adapt: (d, b) => busy(b, 'Rewriting…', async () => { await api('POST', `/recipes/${d.id}/cookware`, { cookware: ui.pans[d.id] }); await load(); }),
  serv: (d) => { const r = recipe(d.id), n = (ui.servings[d.id] ?? r.servings) + +d.d; if (n >= 1) ui.servings[d.id] = n; render(); },
  fav: (d) => api('PATCH', `/recipes/${d.id}`, { favorite: !recipe(d.id).favorite }),
  rate: (d) => api('PATCH', `/recipes/${d.id}`, { rating: recipe(d.id).rating === +d.n ? 0 : +d.n }),
  reviewed: (d) => api('PATCH', `/recipes/${d.id}`, { review: [] }),
  edit: (d) => editForm(recipe(d.id)),
  print: () => print(),
  del: async (d) => { const t = recipe(d.id).title; await api('DELETE', `/recipes/${d.id}`); location.hash = '#/'; toast(`Deleted ${t}`, () => api('POST', `/recipes/${d.id}/restore`)); },
  copy: async (d) => { const r = recipe(d.id), f = r.servings && ui.servings[d.id] ? ui.servings[d.id] / r.servings : 1; await share(r.title, [r.title, '', ...r.ingredients.map((i) => '- ' + formatIngredient(i, f, S.settings.units)), '', ...method(r).steps.map((s, i) => `${i + 1}. ${s}`), ...(r.source.url ? ['', r.source.url] : [])].join('\n')); },
  shop: async (d) => { const r = recipe(d.id), f = r.servings && ui.servings[d.id] ? ui.servings[d.id] / r.servings : 1; const l = S.match[r.id].missing.map((x) => r.ingredients[x]); await api('POST', '/grocery', { items: l.map((i) => ({ name: i.item, qty: i.qty === null ? null : (i.qtyMax ?? i.qty) * f, unit: i.unit, note: r.title })) }); toast(`Added ${plural(l.length, 'item')} to groceries`); },
  toplan: (d) => planAddDialog({ id: d.id }),
  made: (d) => madeDialog(d.id, d.plan),
  cook: (d) => startCook(d.id), cookend: stopCook,
  cookstep: (d) => { cook.step += +d.d; drawCook(); $('.big', cookEl).focus(); },
  cookdone: async () => { const { id } = cook; stopCook(); await madeDialog(id, S.plan.find((p) => p.recipe_id === id && p.date === S.today && !p.cooked)?.id); },
  timer: (d) => { sound ??= new (window.AudioContext || window.webkitAudioContext)(); sound.resume(); timers.push({ id: String(Date.now()), end: Date.now() + d.s * 1000, label: d.label }); drawTimers(); },
  timerstop: (d) => { timers = timers.filter((t) => t.id !== d.id); drawTimers(); },
  pantryedit: (d) => pantryDialog(byId('pantry', d.id)),
  pantrydel: async (d) => { const p = byId('pantry', d.id); closeDialog(); await api('DELETE', `/pantry/${d.id}`); toast(`Removed ${p.name}`, () => api('POST', '/pantry', { ...p, expires: p.expires })); },
  scan: () => openDialog(html`<form data-form="scan"><h2>Scan a receipt or shelf</h2>${S.ai ? html`<p>Take a photo of a grocery receipt, the packets, or an open fridge. You'll check the list before anything is added.</p><label>Photos<input type="file" name="photos" accept="image/*" multiple required></label><p class="error" role="alert"></p><button class="primary">Read it</button>` : html`<p>This needs an API key in the server settings. You can also send the photo to Claude once it's connected and ask it to update your kitchen.</p>`}</form>`),
  planner: (d) => plannerDialog(d.mode),
  week: (d) => { ui.week = +d.d ? ui.week + +d.d : 0; render(); },
  openplan: (d) => { const p = byId('plan', d.id); ui.servings[p.recipe_id] = p.servings; location.hash = `#/recipe/${p.recipe_id}`; },
  planadd: (d) => planAddDialog({ date: d.date }),
  planmove: (d) => planAddDialog({ edit: byId('plan', d.id) }),
  plandel: async (d) => { const p = byId('plan', d.id); closeDialog(); await api('DELETE', `/plan/${d.id}`); toast(`Removed ${p.title}`, () => api('POST', '/plan', p)); },
  grocerybuild: (d, b) => busy(b, 'Working it out…', async () => { const r = await api('POST', '/grocery/from-plan', { from: d.from, to: d.to }); await load(); location.hash = '#/groceries'; toast(r.items ? `${plural(r.items, 'item')} to buy for ${plural(r.meals, 'meal')}` : 'You have everything for these meals'); }),
  grocdel: async (d) => { const g = byId('grocery', d.id); await api('DELETE', `/grocery/${d.id}`); toast(`Removed ${g.name}`, () => api('POST', '/grocery', g)); },
  grocclear: async () => { const l = S.grocery; await api('POST', '/grocery/clear', { which: 'all' }); toast('List cleared', () => api('POST', '/grocery', { items: l })); },
  clearchecked: async () => { const l = S.grocery.filter((g) => g.checked); await flush(); await api('POST', '/grocery/clear', { which: 'checked' }); toast('Cleared', () => api('POST', '/grocery', { items: l })); },
  putaway: async () => { await flush(); const r = await api('POST', '/grocery/put-away'); toast(`Put away ${plural(r.moved, 'item')} with estimated dates`); },
  groccopy: () => share('Groceries', AISLES.concat([...new Set(S.grocery.map((g) => g.aisle))].filter((a) => !AISLES.includes(a))).map((a) => { const l = S.grocery.filter((g) => !g.checked && g.aisle === a); return l.length ? `${a}\n${l.map((g) => `- ${[g.qty !== null && formatAmount(g.qty, g.unit), g.name].filter(Boolean).join(' ')}`).join('\n')}` : ''; }).filter(Boolean).join('\n\n')),
  copylink: async (d) => { await navigator.clipboard.writeText(d.k === 'mcp' ? ui.links.mcp : `${ui.links.share}?url=`); toast('Copied. Keep it private.'); },
  rotate: (d) => openDialog(html`<h2>Replace this link?</h2><p>Whatever uses the current one stops working until you give it the new one.</p><div class="row"><button class="danger" data-act="rotateyes" data-k="${d.k}">Replace</button><button data-act="close">Cancel</button></div>`),
  rotateyes: async (d) => { ui.links = await api('POST', '/links/rotate', { which: d.k }); closeDialog(); showLinks(); toast('Replaced'); },
  logout: async () => { await api('POST', '/logout'); await caches?.delete('larder-data'); login(); },
};
async function share(title, text) {
  if (navigator.share) try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  await navigator.clipboard.writeText(text); toast('Copied');
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (!b) return; if (b.tagName === 'A') e.preventDefault(); attempt(() => act[b.dataset.act](b.dataset, b)); });

const all = (f, n) => f.getAll(n), optional = (v) => (v === '' || v === null ? null : Number(v));
const photos = async (f, n) => { const l = all(f, n).filter((x) => x.size); if (l.length > 12) throw new Error('Pick up to 12 photos at a time.'); const out = []; for (const x of l) out.push(await shrink(x)); return out; };
const parsed = (name) => { const i = parseIngredient(name); return { name: i.item, qty: i.qty, unit: i.unit }; };
const forms = {
  login: async (f) => { await api('POST', '/login', { password: f.get('password') }); await start(); },
  import: async (f) => {
    const video = all(f, 'photos').find((x) => x.type.startsWith('video/'));
    if (video) {
      if (all(f, 'photos').length > 1) throw new Error('Add one video at a time, or only photos.');
      let r; try { r = await fetch(`/api/import/video?url=${encodeURIComponent(f.get('url').trim())}`, { method: 'POST', headers: { 'Content-Type': video.type }, body: video }); } catch { throw new Error("The video didn't finish uploading. Check your connection and try again."); }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "That video couldn't be uploaded.");
      closeDialog(); location.hash = '#/'; await load(); return;
    }
    const images = await photos(f, 'photos'); const r = await api('POST', '/import', { url: f.get('url').trim(), text: f.get('text'), images }); closeDialog(); if (r.duplicate) { location.hash = `#/recipe/${r.duplicate}`; toast('You already saved this one'); } else { ui.watch = r.id; location.hash = '#/'; await load(); } },
  recipe: async (f, el) => {
    const [photo] = await photos(f, 'photo'), id = el.dataset.id, old = recipe(id);
    const text = (k) => f.get(k).trim(), url = text('url');
    const body = { title: text('title'), description: text('description'), servings: optional(f.get('servings')), prepMin: optional(f.get('prepMin')), cookMin: optional(f.get('cookMin')), totalMin: optional(f.get('totalMin')), ingredients: text('ingredients'), steps: text('steps').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean),
      tags: text('tags').split(','), cuisine: text('cuisine'), course: text('course'), notes: text('notes'), cookware: all(f, 'cookware'), source: { ...(old?.source ?? { kind: 'manual' }), url }, ...(photo ? { imageData: photo } : {}), review: [] };
    const r = await (id ? api('PATCH', `/recipes/${id}`, body) : api('POST', '/recipes', body)); closeDialog(); await load(); location.hash = `#/recipe/${r.id}`;
  },
  ask: async (f, el) => { const { answer } = await api('POST', `/recipes/${el.dataset.id}/ask`, { question: f.get('question') }); ui.answer = { id: el.dataset.id, text: answer }; render(); },
  pantry: async (f, el) => { await api('POST', '/pantry', { ...parsed(f.get('name')), expires: f.get('expires') || undefined }); el.reset(); $('#pname').focus(); },
  pantryedit: async (f, el) => { await api('PATCH', `/pantry/${el.dataset.id}`, { name: f.get('name'), qty: optional(f.get('qty')), unit: canonUnit(f.get('unit')), location: f.get('location'), ...(f.get('expires') !== (byId('pantry', el.dataset.id).expires ?? '') ? { expires: f.get('expires') || null } : {}) }); closeDialog(); },
  scan: async (f) => { const { items } = await api('POST', '/pantry/read', { images: await photos(f, 'photos') }); if (!items.length) throw new Error('No food could be read from that photo.'); ui.scan = items; openDialog(html`<form data-form="scanadd"><h2>Add these?</h2><ul class="proposal">${items.map((i, x) => html`<li><label><input type="checkbox" name="i" value="${x}" checked><span><strong>${i.name}</strong><span class="sub">${[formatAmount(i.qty, i.unit), cap(i.location)].filter(Boolean).join(' · ')}</span></span></label></li>`)}</ul><p class="error" role="alert"></p><button class="primary">Add to my kitchen</button></form>`); },
  scanadd: async (f) => { const l = all(f, 'i').map((x) => ui.scan[x]); if (l.length) await api('POST', '/pantry', { items: l }); closeDialog(); toast(`Added ${plural(l.length, 'item')}`); },
  planadd: async (f, el) => { const b = { date: f.get('date'), meal: f.get('meal'), servings: optional(f.get('servings')) }; if (el.dataset.id) await api('PATCH', `/plan/${el.dataset.id}`, b); else await api('POST', '/plan', { ...b, recipe_id: f.get('title').trim() ? null : f.get('recipe_id') || null, title: f.get('title') }); closeDialog(); toast(`Planned for ${nice(b.date).toLowerCase().replace(/^\w{3},.*/, () => nice(b.date))}`); },
  planner: async (f) => { const meals = all(f, 'meal'), slots = [...Array(Math.min(14, +f.get('days')))].flatMap((_, i) => meals.map((meal) => ({ date: addDays(f.get('start'), i), meal }))); proposalDialog(await api('POST', '/plan/propose', { slots, servings: +f.get('servings'), mode: f.get('mode'), allowNew: !!f.get('allowNew'), wishes: f.get('wishes') ?? '' })); },
  accept: async (f) => { const meals = all(f, 'm').map((i) => ui.proposal.meals[i]); if (!meals.length) throw new Error('Tick at least one meal.'); await api('POST', '/plan/accept', { meals }); closeDialog(); const d = daysBetween(weekStart(), meals[0].date); ui.week += Math.floor(d / 7); location.hash = '#/plan'; toast(`Planned ${plural(meals.length, 'meal')}`); },
  grocery: async (f, el) => { await api('POST', '/grocery', parsed(f.get('name'))); el.reset(); $('#gname').focus(); },
  made: async (f, el) => { const gone = all(f, 'gone'); const updates = [...el.querySelectorAll('[name=gone]')].map((x) => ({ id: x.value, left: gone.includes(x.value) ? 0 : optional(f.get(`left-${x.value}`)) ?? undefined })); await api('POST', `/recipes/${el.dataset.id}/cooked`, { updates, plan_id: el.dataset.plan || undefined }); closeDialog(); toast('Saved. Hope it was good.'); },
  settings: async (f) => { await api('PATCH', '/settings', { servings: +f.get('servings'), units: f.get('units'), avoid: f.get('avoid'), staples: f.get('staples'), preferences: f.get('preferences'), cookware: all(f, 'cookware') }); await load(); toast('Saved'); },
};
const WORKING = { import: 'Sending…', planner: 'Planning…', scan: 'Reading…', ask: 'Thinking…', login: 'Signing in…' };
document.addEventListener('submit', (e) => {
  const el = e.target.closest('[data-form]'); if (!el) return;
  e.preventDefault();
  const err = $('.error', el); if (err) err.textContent = '';
  busy(e.submitter ?? $('button', el), WORKING[el.dataset.form] ?? 'Saving…', () => forms[el.dataset.form](new FormData(el), el));
});
document.addEventListener('input', (e) => {
  const k = e.target.dataset.input;
  if (k === 'search') { ui.q = e.target.value; $('#grid').innerHTML = grid(); }
  if (k === 'guess') { const i = parsed(e.target.value), d = i.name && foodInfo(i.name).aisle !== 'Other' ? estimateDays(i.name) : null; $('#pdate').title = d ? `Leave empty to estimate (about ${plural(d, 'day')})` : ''; }
});
document.addEventListener('change', (e) => {
  const el = e.target, k = el.dataset.change;
  if (['sort', 'pan', 'tag'].includes(k)) { ui[k] = el.value; $('#grid').innerHTML = grid(); }
  if (k === 'tick') { byId('grocery', el.dataset.id).checked = el.checked; render(); tick(el.dataset.id, el.checked); }
  if (k === 'restore' && el.files[0]) attempt(async () => { let b; try { b = JSON.parse(await el.files[0].text()); } catch { throw new Error('That is not a Larder backup file.'); } const c = await api('POST', '/backup', b); await load(); toast(`Restored ${plural(c.recipes, 'recipe')}, ${plural(c.pantry, 'kitchen item')} and ${plural(c.plan, 'meal')}`); });
});
document.addEventListener('keydown', (e) => { if (!cook || dialog.open) return; if (e.key === 'Escape') stopCook(); if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const d = e.key === 'ArrowRight' ? 1 : -1, n = cook.step + d; if (n >= 0 && n < method(recipe(cook.id)).steps.length) act.cookstep({ d }); } });
addEventListener('online', () => { if (S) attempt(async () => { await flush(); await load(); }); });
addEventListener('offline', () => { if (S) { S.offline = true; render(); } });

// ---------- start ----------
async function start() {
  await attempt(async () => {
    await load();
    if (!S) return;
    listen();
    flush();
    if (!S.settings.timezone && !S.offline) await api('PATCH', '/settings', { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    const p = new URLSearchParams(location.search), shared = p.get('share_url') || p.get('share_text') || p.get('share_title');
    if (p.get('shared') || p.get('share_failed')) { history.replaceState(null, '', '/'); toast(p.get('shared') ? 'Importing…' : "That didn't reach Larder. Open Larder, sign in and share it again."); }
    if (shared) { history.replaceState(null, '', '/'); const hasLink = /https?:\/\//.test(shared); const r = await api('POST', '/import', hasLink ? { url: shared } : { text: shared }); if (r.duplicate) location.hash = `#/recipe/${r.duplicate}`; toast(r.duplicate ? 'You already saved this one' : 'Importing…'); }
  });
  if (!S && !$('.login')) main.innerHTML = html`<section class="empty"><h1>Can't reach Larder</h1><p>Check your connection, then reload.</p></section>`;
}
start();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
