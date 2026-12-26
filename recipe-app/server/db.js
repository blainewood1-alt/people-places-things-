import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonUnit, estimateDays, foodInfo, addDays, isDate, parseIngredient, ingredientKey, convert } from '../shared/ingredients.js';
import { COOKWARE, cookwareKey, detectCookware, isCookware } from '../shared/cookware.js';
import { UserError } from './errors.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const IMAGE_DIR = path.join(DATA_DIR, 'images');
fs.mkdirSync(IMAGE_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'larder.db'));
db.exec(`
  PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, doc TEXT NOT NULL, source_url TEXT, created TEXT NOT NULL, updated TEXT NOT NULL, deleted TEXT);
  CREATE INDEX IF NOT EXISTS recipes_url ON recipes(source_url);
  CREATE TABLE IF NOT EXISTS pantry (id TEXT PRIMARY KEY, name TEXT NOT NULL, qty REAL, unit TEXT NOT NULL DEFAULT '', location TEXT NOT NULL,
    expires TEXT, estimated INTEGER NOT NULL DEFAULT 0, added TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plan (id TEXT PRIMARY KEY, date TEXT NOT NULL, meal TEXT NOT NULL, recipe_id TEXT, title TEXT NOT NULL, servings REAL,
    note TEXT NOT NULL DEFAULT '', cooked INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'you');
  CREATE INDEX IF NOT EXISTS plan_date ON plan(date);
  CREATE TABLE IF NOT EXISTS grocery (id TEXT PRIMARY KEY, name TEXT NOT NULL, qty REAL, unit TEXT NOT NULL DEFAULT '', aisle TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '', checked INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'you', added TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS imports (id TEXT PRIMARY KEY, kind TEXT NOT NULL, url TEXT, status TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '',
    error TEXT, recipe_ids TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
// Anything still running belonged to a process that has gone.
db.exec(`UPDATE imports SET status='failed', error='The app restarted during this import. Try it again.' WHERE status='working'`);

export const events = new EventEmitter();
events.setMaxListeners(0);
let quiet = 0;
const changed = (what) => { if (!quiet) events.emit('change', what); };
const all = (sql, ...a) => db.prepare(sql).all(...a);
const get = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const now = () => new Date().toISOString();

export function transaction(fn, what = 'all') {
  if (quiet) return fn();
  db.exec('BEGIN IMMEDIATE'); quiet++;
  try { const r = fn(); db.exec('COMMIT'); quiet--; changed(what); return r; }
  catch (e) { db.exec('ROLLBACK'); quiet--; throw e; }
}

// ---------- settings ----------
const DEFAULTS = {
  timezone: '', servings: 2, units: 'original', avoid: [], preferences: '', cookware: [],
  staples: ['salt', 'black pepper', 'water', 'olive oil', 'vegetable oil', 'sugar'],
};
export function getSettings() {
  const s = { ...DEFAULTS };
  for (const { key, value } of all('SELECT * FROM settings')) if (key in DEFAULTS) s[key] = JSON.parse(value);
  return s;
}
export function setSettings(patch) {
  const clean = {};
  const list = (v) => (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 100);
  if (patch.servings !== undefined) clean.servings = Math.min(50, Math.max(1, Number(patch.servings) || 2));
  if (['original', 'metric', 'us'].includes(patch.units)) clean.units = patch.units;
  if (patch.avoid !== undefined) clean.avoid = list(patch.avoid);
  if (patch.staples !== undefined) clean.staples = list(patch.staples);
  if (patch.cookware !== undefined) clean.cookware = COOKWARE.map((c) => c.id).filter((id) => list(patch.cookware).includes(id));
  if (patch.preferences !== undefined) clean.preferences = String(patch.preferences).slice(0, 2000);
  if (patch.timezone !== undefined) {
    try { new Intl.DateTimeFormat('en', { timeZone: patch.timezone }); clean.timezone = patch.timezone; } catch { throw new UserError('That time zone is not recognised.'); }
  }
  for (const [k, v] of Object.entries(clean)) setRaw(k, v);
  changed('settings');
  return getSettings();
}
const setRaw = (k, v) => run('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));

/** Random secrets kept with the data: 'mcp' (connected assistant), 'import' (phone share), 'session' (cookie signing). */
export function secret(name, rotate = false) {
  const row = get('SELECT value FROM settings WHERE key=?', 'secret:' + name);
  if (row && !rotate) return JSON.parse(row.value);
  const v = randomBytes(24).toString('base64url');
  setRaw('secret:' + name, v);
  return v;
}

export function today() {
  const timeZone = getSettings().timezone || process.env.TZ || undefined;
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// ---------- helpers ----------
const text = (v, max = 500) => (v === null || v === undefined ? '' : String(v).trim().slice(0, max));
const num = (v, max = 1e6) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? n : null; };
export const httpUrl = (u) => { try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) ? x.href : ''; } catch { return ''; } };

/** Same page, however it was shared: drop tracking parameters, hash and "www". */
export function canonicalUrl(u) {
  const href = httpUrl(u);
  if (!href) return '';
  const x = new URL(href);
  x.hash = '';
  x.hostname = x.hostname.replace(/^(www|m)\./, '');
  for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid|gclid|igsh|igshid|si$|feature$|mibextid|_r$|_t$|is_from|sender_|share_|ref$)/.test(k)) x.searchParams.delete(k);
  x.pathname = x.pathname.replace(/\/+$/, '') || '/';
  return x.href;
}

function cleanIngredient(i) {
  if (typeof i === 'string') return parseIngredient(i.slice(0, 500));
  return { qty: num(i.qty), qtyMax: num(i.qtyMax), unit: canonUnit(text(i.unit, 30)), item: text(i.item, 300), note: text(i.note, 300), section: text(i.section, 100) };
}
export function cleanRecipe(r, prev = {}) {
  const m = { ...prev, ...r };
  const title = text(m.title, 200);
  if (!title) throw new UserError('A recipe needs a title.');
  const doc = {
    title, description: text(m.description, 2000), image: /^[a-f0-9]{32}\.(jpg|png|webp|gif)$/.test(m.image ?? '') ? m.image : '',
    servings: num(m.servings, 1000) || null, yieldText: text(m.yieldText, 100),
    prepMin: num(m.prepMin, 1e5), cookMin: num(m.cookMin, 1e5), totalMin: num(m.totalMin, 1e5),
    cuisine: text(m.cuisine, 60), course: text(m.course, 60),
    tags: [...new Set((m.tags ?? []).map((t) => text(t, 40).toLowerCase()).filter(Boolean))].slice(0, 30),
    ingredients: (m.ingredients ?? []).slice(0, 200).map(cleanIngredient).filter((i) => i.item),
    steps: (m.steps ?? []).slice(0, 200).map((s) => text(s, 5000)).filter(Boolean),
    notes: text(m.notes, 5000), nutrition: text(m.nutrition, 500),
    source: { url: httpUrl(m.source?.url), name: text(m.source?.name, 200), kind: text(m.source?.kind, 30) || 'manual' },
    favorite: !!m.favorite, rating: Math.min(5, Math.round(num(m.rating) ?? 0)),
    review: (m.review ?? []).map((x) => text(x, 300)).filter(Boolean).slice(0, 10),
    cooked: (m.cooked ?? []).filter(isDate).slice(-200),
    versions: [],
  };
  // Cookware is read from the method unless someone has said what it is.
  const given = Array.isArray(m.cookware) ? m.cookware.filter(isCookware) : [];
  doc.cookware = given.length ? cookwareKey(given).split('+') : detectCookware(doc);
  for (const v of m.versions ?? []) {
    const key = cookwareKey(v.cookware ?? []);
    const steps = (v.steps ?? []).slice(0, 200).map((s) => text(s, 5000)).filter(Boolean);
    if (key && steps.length) doc.versions = [...doc.versions.filter((x) => cookwareKey(x.cookware) !== key), { cookware: key.split('+'), steps, changes: (v.changes ?? []).map((c) => text(c, 400)).filter(Boolean).slice(0, 12) }];
  }
  return doc;
}

// ---------- recipes ----------
const toRecipe = (row) => row && { id: row.id, created: row.created, updated: row.updated, ...JSON.parse(row.doc) };
export const listRecipes = () => all('SELECT * FROM recipes WHERE deleted IS NULL ORDER BY created DESC, rowid DESC').map(toRecipe);
export const getRecipe = (id) => toRecipe(get('SELECT * FROM recipes WHERE id=? AND deleted IS NULL', String(id)));
export function mustGetRecipe(id) { const r = getRecipe(id); if (!r) throw new UserError('That recipe no longer exists.', 404); return r; }
export const findByUrl = (url) => { const c = canonicalUrl(url); return c ? toRecipe(get('SELECT * FROM recipes WHERE source_url=? AND deleted IS NULL', c)) : undefined; };
export function addRecipe(r) {
  const doc = cleanRecipe(r), id = randomUUID(), t = now();
  run('INSERT INTO recipes VALUES (?,?,?,?,?,NULL)', id, JSON.stringify(doc), canonicalUrl(doc.source.url) || null, t, t);
  changed('recipes');
  return getRecipe(id);
}
export function updateRecipe(id, patch) {
  const { id: _i, created: _c, updated: _u, ...prev } = mustGetRecipe(id);
  const doc = cleanRecipe(patch, prev);
  // Versions for other pans were written from the old method, so they no longer hold.
  if (JSON.stringify([doc.steps, doc.ingredients]) !== JSON.stringify([prev.steps, prev.ingredients])) {
    if (!patch.versions) doc.versions = [];
    if (!patch.cookware && patch.steps) doc.cookware = detectCookware(doc);
  }
  run('UPDATE recipes SET doc=?, source_url=?, updated=? WHERE id=?', JSON.stringify(doc), canonicalUrl(doc.source.url) || null, now(), id);
  changed('recipes');
  return getRecipe(id);
}
/** Soft delete, so it can be undone. */
export function deleteRecipe(id) { mustGetRecipe(id); run('UPDATE recipes SET deleted=? WHERE id=?', now(), id); changed('recipes'); }
export function restoreRecipe(id) { run('UPDATE recipes SET deleted=NULL WHERE id=?', id); changed('recipes'); return mustGetRecipe(id); }

// ---------- pantry ----------
const LOCATIONS = ['fridge', 'freezer', 'pantry'];
const toPantry = (r) => r && { ...r, estimated: !!r.estimated };
export const listPantry = () => all('SELECT * FROM pantry ORDER BY expires IS NULL, expires, name').map(toPantry);
export const getPantry = (id) => toPantry(get('SELECT * FROM pantry WHERE id=?', id));
export function addPantry(i) {
  const name = text(i.name, 120);
  if (!name) throw new UserError('Give the item a name.');
  const location = LOCATIONS.includes(i.location) ? i.location : foodInfo(name).location;
  let expires = isDate(i.expires) ? i.expires : null, estimated = expires ? !!i.estimated : false;
  if (!expires && i.expires !== null) {
    const d = estimateDays(name, location);
    if (d) { expires = addDays(today(), d); estimated = true; }
  }
  const id = randomUUID();
  run('INSERT INTO pantry VALUES (?,?,?,?,?,?,?,?)', id, name, num(i.qty), canonUnit(text(i.unit, 30)), location, expires, +estimated, today());
  changed('pantry');
  return getPantry(id);
}
export function updatePantry(id, p) {
  const cur = getPantry(id);
  if (!cur) throw new UserError('That item is no longer in your kitchen.', 404);
  const n = { ...cur };
  if (p.name !== undefined) n.name = text(p.name, 120) || cur.name;
  if (p.qty !== undefined) n.qty = num(p.qty);
  if (p.unit !== undefined) n.unit = canonUnit(text(p.unit, 30));
  if (LOCATIONS.includes(p.location)) {
    n.location = p.location;
    // Moving something to or from the freezer resets an estimated date.
    if (p.location !== cur.location && p.expires === undefined && (cur.estimated || p.location === 'freezer')) {
      const d = estimateDays(n.name, n.location);
      n.expires = d ? addDays(today(), d) : null; n.estimated = !!d;
    }
  }
  if (p.expires !== undefined && p.expires !== cur.expires) { n.expires = isDate(p.expires) ? p.expires : null; n.estimated = false; }
  run('UPDATE pantry SET name=?, qty=?, unit=?, location=?, expires=?, estimated=? WHERE id=?', n.name, n.qty, n.unit, n.location, n.expires, +n.estimated, id);
  changed('pantry');
  return getPantry(id);
}
export function deletePantry(id) { run('DELETE FROM pantry WHERE id=?', id); changed('pantry'); }

// ---------- plan ----------
export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const PLAN_ORDER = `ORDER BY date, CASE meal WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1 WHEN 'dinner' THEN 2 ELSE 3 END, rowid`;
const toPlan = (r) => r && { ...r, cooked: !!r.cooked };
export const listPlan = (from = '0000-01-01', to = '9999-12-31') => all(`SELECT * FROM plan WHERE date>=? AND date<=? ${PLAN_ORDER}`, from, to).map(toPlan);
export const getPlan = (id) => toPlan(get('SELECT * FROM plan WHERE id=?', id));
export function addPlan(p) {
  if (!isDate(p.date)) throw new UserError('Pick a valid date (YYYY-MM-DD).');
  if (!MEALS.includes(p.meal)) throw new UserError(`Meal must be one of: ${MEALS.join(', ')}.`);
  const r = p.recipe_id ? mustGetRecipe(p.recipe_id) : null;
  const title = r?.title || text(p.title, 200);
  if (!title) throw new UserError('Pick a recipe or type what you are having.');
  const id = randomUUID();
  run('INSERT INTO plan (id,date,meal,recipe_id,title,servings,note,source) VALUES (?,?,?,?,?,?,?,?)', id, p.date, p.meal, r?.id ?? null, title,
    num(p.servings, 1000) || getSettings().servings, text(p.note), text(p.source, 20) || 'you');
  changed('plan');
  return getPlan(id);
}
export function updatePlan(id, p) {
  const c = getPlan(id);
  if (!c) throw new UserError('That meal is no longer in the plan.', 404);
  run('UPDATE plan SET date=?, meal=?, servings=?, note=?, cooked=? WHERE id=?', isDate(p.date) ? p.date : c.date, MEALS.includes(p.meal) ? p.meal : c.meal,
    p.servings !== undefined ? num(p.servings, 1000) || c.servings : c.servings, p.note !== undefined ? text(p.note) : c.note, +(p.cooked ?? c.cooked), id);
  changed('plan');
  return getPlan(id);
}
export function deletePlan(id) { run('DELETE FROM plan WHERE id=?', id); changed('plan'); }
export function clearPlanSlots(slots) { for (const s of slots) run('DELETE FROM plan WHERE date=? AND meal=? AND cooked=0', s.date, s.meal); changed('plan'); }

// ---------- grocery ----------
const toGrocery = (r) => r && { ...r, checked: !!r.checked };
export const listGrocery = () => all('SELECT * FROM grocery ORDER BY checked, name COLLATE NOCASE').map(toGrocery);
export const getGrocery = (id) => toGrocery(get('SELECT * FROM grocery WHERE id=?', id));
export function addGrocery(g) {
  const name = text(g.name, 120);
  if (!name) throw new UserError('Type what you need to buy.');
  const qty = num(g.qty), unit = canonUnit(text(g.unit, 30)), source = text(g.source, 20) || 'you';
  // Adding something already on the list tops it up instead of listing it twice.
  const same = listGrocery().find((x) => !x.checked && x.source === source && ingredientKey(x.name) === ingredientKey(name)
    && (qty === null ? x.qty === null : x.qty !== null && convert(qty, unit, x.unit) !== null));
  if (same) {
    if (qty !== null) run('UPDATE grocery SET qty=? WHERE id=?', same.qty + convert(qty, unit, same.unit), same.id);
    changed('grocery');
    return getGrocery(same.id);
  }
  const id = randomUUID();
  run('INSERT INTO grocery VALUES (?,?,?,?,?,?,0,?,?)', id, name, qty, unit, text(g.aisle, 40) || foodInfo(name).aisle, text(g.note, 200), source, now());
  changed('grocery');
  return getGrocery(id);
}
export function updateGrocery(id, p) {
  const c = getGrocery(id);
  if (!c) throw new UserError('That item is no longer on the list.', 404);
  run('UPDATE grocery SET name=?, qty=?, unit=?, checked=?, note=? WHERE id=?', text(p.name ?? c.name, 120) || c.name, p.qty !== undefined ? num(p.qty) : c.qty,
    p.unit !== undefined ? canonUnit(text(p.unit, 30)) : c.unit, +(p.checked ?? c.checked), p.note !== undefined ? text(p.note, 200) : c.note, id);
  changed('grocery');
  return getGrocery(id);
}
export function deleteGrocery(id) { run('DELETE FROM grocery WHERE id=?', id); changed('grocery'); }
export function clearGrocery(which) {
  if (which === 'checked') run('DELETE FROM grocery WHERE checked=1');
  else if (which === 'plan') run(`DELETE FROM grocery WHERE source='plan' AND checked=0`);
  else run('DELETE FROM grocery');
  changed('grocery');
}

// ---------- imports ----------
const toImport = (r) => r && { ...r, recipe_ids: JSON.parse(r.recipe_ids) };
export const listImports = () => all('SELECT * FROM imports ORDER BY created DESC LIMIT 20').map(toImport);
export const getImport = (id) => toImport(get('SELECT * FROM imports WHERE id=?', id));
export function addImport(kind, url) {
  const id = randomUUID();
  run(`INSERT INTO imports (id,kind,url,status,created) VALUES (?,?,?,'working',?)`, id, kind, url || null, now());
  run('DELETE FROM imports WHERE id NOT IN (SELECT id FROM imports ORDER BY created DESC LIMIT 100)');
  changed('imports');
  return getImport(id);
}
export function setImport(id, p) {
  const c = getImport(id);
  if (!c) return;
  run('UPDATE imports SET status=?, stage=?, error=?, recipe_ids=? WHERE id=?', p.status ?? c.status, p.stage ?? c.stage, p.error ?? null, JSON.stringify(p.recipe_ids ?? c.recipe_ids), id);
  changed('imports');
}
export function deleteImport(id) { run(`DELETE FROM imports WHERE id=? AND status<>'working'`, id); changed('imports'); }

// ---------- images ----------
export function imageType(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (/^GIF8[79]a/.test(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  return null;
}
export function saveImage(buf) {
  const ext = imageType(buf);
  if (!ext) throw new UserError('That file is not a JPEG, PNG, WebP or GIF image.');
  const name = createHash('sha256').update(buf).digest('hex').slice(0, 32) + '.' + ext;
  const file = path.join(IMAGE_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
  return name;
}

// ---------- backup ----------
export function exportAll() {
  const recipes = listRecipes(), images = {};
  for (const r of recipes) if (r.image) try { images[r.image] = fs.readFileSync(path.join(IMAGE_DIR, r.image)).toString('base64'); } catch { /* missing file */ }
  return { app: 'larder', version: 1, exported: now(), settings: getSettings(), recipes, pantry: listPantry(), plan: listPlan(), grocery: listGrocery(), images };
}
/** Adds what is missing. Nothing already in the app is overwritten or removed. */
export function importAll(b) {
  if (b?.app !== 'larder' || !Array.isArray(b.recipes)) throw new UserError('That is not a Larder backup file.');
  const counts = { recipes: 0, pantry: 0, plan: 0, grocery: 0 };
  transaction(() => {
    for (const data of Object.values(b.images ?? {})) try { saveImage(Buffer.from(String(data), 'base64')); } catch { /* skip a bad image */ }
    const has = (table, id) => !!get(`SELECT 1 FROM ${table} WHERE id=?`, String(id));
    for (const r of b.recipes) {
      const old = get('SELECT deleted FROM recipes WHERE id=?', String(r.id));
      if (old && !old.deleted) continue;
      const doc = cleanRecipe(r);
      run('INSERT OR REPLACE INTO recipes VALUES (?,?,?,?,?,NULL)', String(r.id || randomUUID()), JSON.stringify(doc), canonicalUrl(doc.source.url) || null, text(r.created) || now(), now());
      counts.recipes++;
    }
    for (const [table, add] of [['pantry', addPantry], ['plan', addPlan], ['grocery', addGrocery]]) {
      for (const row of b[table] ?? []) {
        if (has(table, row.id)) continue;
        let made;
        try { made = add(table === 'plan' && row.recipe_id && !getRecipe(row.recipe_id) ? { ...row, recipe_id: null } : row); } catch { continue; }
        if (!has(table, row.id)) run(`UPDATE ${table} SET id=? WHERE id=?`, String(row.id || made.id), made.id);
        if (table === 'plan' && row.cooked) run('UPDATE plan SET cooked=1 WHERE id=?', String(row.id));
        if (table === 'grocery' && row.checked) run('UPDATE grocery SET checked=1 WHERE id=?', String(row.id));
        counts[table]++;
      }
    }
  });
  return counts;
}
