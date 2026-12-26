import express from 'express';
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as db from './db.js';
import * as ai from './ai.js';
import * as planner from './planner.js';
import { startImport } from './importer.js';
import { handleMcp } from './mcp.js';
import { ytdlpAvailable } from './social.js';
import { UserError } from './errors.js';
import { parseIngredientBlock } from '../shared/ingredients.js';
import { cookwareKey, isCookware } from '../shared/cookware.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sameText = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
const password = () => process.env.APP_PASSWORD || '';
const SESSION_DAYS = 90;
// Changing the password signs everyone out, because it's part of the signing key.
const sign = (exp) => createHmac('sha256', db.secret('session') + password()).update(String(exp)).digest('base64url');
const cookie = (req) => /(?:^|;\s*)larder=(\d+)\.([\w-]+)/.exec(req.headers.cookie ?? '');
const signedIn = (req) => { if (!password()) return true; const c = cookie(req); return !!c && +c[1] > Date.now() && sameText(c[2], sign(c[1])); };

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
    // With no password the app is for this computer only; checking the name stops other sites reaching it through DNS tricks.
    if (!password() && !['localhost', '127.0.0.1', '[::1]'].includes(req.headers.host?.replace(/:\d+$/, ''))) return res.status(403).json({ error: 'Set APP_PASSWORD to use Larder from another device.' });
    next();
  });
  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // ----- connected assistants: secret link, or bearer token -----
  const bearer = (req) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const mcp = [(req, res, next) => (sameText(req.params.token ?? bearer(req), db.secret('mcp')) ? next() : res.status(401).json({ error: 'Unauthorized' })), express.json({ limit: '4mb' }),
    (req, res) => (req.method === 'POST' ? handleMcp(req, res) : res.status(405).set('Allow', 'POST').json({ error: 'Use POST' }))];
  app.all('/mcp', ...mcp);
  app.all('/mcp/:token', ...mcp);

  // ----- sign in -----
  const tries = new Map();
  app.post('/api/login', express.json({ limit: '2kb' }), (req, res) => {
    const now = Date.now(), t = tries.get(req.ip);
    if (tries.size > 10000) tries.clear();
    const cur = t && t.until > now ? t : { n: 0, until: now + 15 * 60e3 };
    if (cur.n >= 10) throw new UserError('Too many tries. Wait 15 minutes.', 429);
    if (!password() || !sameText(req.body?.password ?? '', password())) { cur.n++; tries.set(req.ip, cur); throw new UserError('That password is not right.', 401); }
    tries.delete(req.ip);
    const exp = now + SESSION_DAYS * 864e5;
    res.cookie('larder', `${exp}.${sign(exp)}`, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 864e5 }).json({ ok: true });
  });
  app.post('/api/logout', (req, res) => res.clearCookie('larder').json({ ok: true }));

  // ----- phone share shortcut: may only start imports -----
  app.post('/api/share', (req, res, next) => (sameText(bearer(req), db.secret('import')) ? next() : res.status(401).json({ error: 'Unauthorized' })), express.json({ limit: '40mb' }), (req, res) => {
    const j = startImport(req.body ?? {});
    res.status(202).json({ message: j.duplicate ? `Already saved: ${j.duplicate.title}` : 'Importing. It will be in Larder in a minute.' });
  });

  // ----- everything else needs a session -----
  const api = express.Router();
  api.use((req, res, next) => (signedIn(req) ? next() : res.status(401).json({ error: 'Please sign in.' })));
  // Requiring JSON means another site can't submit a form here with your cookie.
  api.use((req, res, next) => (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json') ? res.status(415).json({ error: 'Send JSON.' }) : next()));
  api.use('/backup', express.json({ limit: '500mb' }));
  api.use(['/import', '/pantry/read'], express.json({ limit: '60mb' }));
  api.use(express.json({ limit: '1mb' }));

  api.get('/state', async (req, res) => {
    const recipes = db.listRecipes();
    res.set('Cache-Control', 'no-store').json({ today: db.today(), settings: db.getSettings(), recipes, match: planner.matchAll(recipes), pantry: db.listPantry(), plan: db.listPlan(), grocery: db.listGrocery(),
      imports: db.listImports(), ai: ai.aiReady(), video: await ytdlpAvailable(), locked: !!password() });
  });
  api.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' }).flushHeaders();
    res.write('retry: 3000\n\n');
    const send = (w) => res.write(`data: ${w}\n\n`), ping = setInterval(() => res.write(': ping\n\n'), 25000);
    db.events.on('change', send);
    res.on('close', () => { clearInterval(ping); db.events.off('change', send); });
  });

  api.post('/import', (req, res) => { const j = startImport(req.body ?? {}); res.status(202).json(j.duplicate ? { duplicate: j.duplicate.id } : { id: j.import.id }); });
  api.delete('/import/:id', (req, res) => { db.deleteImport(req.params.id); res.json({ ok: true }); });

  const body = (b) => ({ ...b, ...(typeof b.ingredients === 'string' ? { ingredients: parseIngredientBlock(b.ingredients) } : {}), ...(b.imageData ? { image: db.saveImage(Buffer.from(String(b.imageData).replace(/^data:[^,]*,/, ''), 'base64')) } : {}) });
  api.post('/recipes', express.json({ limit: '20mb' }), (req, res) => res.status(201).json(db.addRecipe(body(req.body))));
  api.patch('/recipes/:id', (req, res) => res.json(db.updateRecipe(req.params.id, body(req.body))));
  api.delete('/recipes/:id', (req, res) => { db.deleteRecipe(req.params.id); res.json({ ok: true }); });
  api.post('/recipes/:id/restore', (req, res) => res.json(db.restoreRecipe(req.params.id)));
  api.get('/recipes/:id/usage', (req, res) => res.json(planner.usageFor(db.mustGetRecipe(req.params.id), Number(req.query.servings) || null)));
  api.post('/recipes/:id/cooked', (req, res) => res.json(planner.markCooked(req.params.id, req.body)));
  api.post('/recipes/:id/ask', async (req, res) => { const q = String(req.body.question ?? '').trim(); if (!q) throw new UserError('Type a question first.'); res.json({ answer: await ai.askAboutRecipe(db.mustGetRecipe(req.params.id), q, db.getSettings()) }); });
  api.post('/recipes/:id/cookware', async (req, res) => {
    const r = db.mustGetRecipe(req.params.id), ids = (req.body.cookware ?? []).filter(isCookware), key = cookwareKey(ids);
    if (!key) throw new UserError('Choose at least one pan.');
    if (!r.steps.length) throw new UserError('Add the method first, then it can be adapted.');
    if (!r.versions.some((v) => cookwareKey(v.cookware) === key)) {
      const made = await ai.adaptToCookware(r, key.split('+'));
      const now = db.mustGetRecipe(r.id); // it may have been edited while the AI worked
      if (JSON.stringify([now.steps, now.ingredients]) !== JSON.stringify([r.steps, r.ingredients])) throw new UserError('The recipe changed while this was being written. Try again.', 409);
      db.updateRecipe(r.id, { versions: [...now.versions, { cookware: ids, ...made }] });
    }
    res.json(db.getRecipe(r.id));
  });

  api.post('/pantry', (req, res) => res.status(201).json(db.transaction(() => (Array.isArray(req.body.items) ? req.body.items : [req.body]).slice(0, 200).map(db.addPantry))));
  api.post('/pantry/read', async (req, res) => {
    const images = (req.body.images ?? []).slice(0, 6).map((d) => Buffer.from(String(d).replace(/^data:[^,]*,/, ''), 'base64'));
    if (!images.length || images.some((b) => !db.imageType(b))) throw new UserError('Add a JPEG, PNG or WebP photo.');
    res.json({ items: await ai.readFoodItems({ images, today: db.today() }) });
  });
  api.patch('/pantry/:id', (req, res) => res.json(db.updatePantry(req.params.id, req.body)));
  api.delete('/pantry/:id', (req, res) => { db.deletePantry(req.params.id); res.json({ ok: true }); });

  api.post('/plan', (req, res) => res.status(201).json(db.addPlan(req.body)));
  api.post('/plan/propose', async (req, res) => res.json(await planner.proposePlan(req.body)));
  api.post('/plan/accept', (req, res) => { if (!Array.isArray(req.body.meals)) throw new UserError('Nothing to save.'); res.json(planner.acceptPlan(req.body.meals.slice(0, 60))); });
  api.patch('/plan/:id', (req, res) => res.json(db.updatePlan(req.params.id, req.body)));
  api.delete('/plan/:id', (req, res) => { db.deletePlan(req.params.id); res.json({ ok: true }); });

  api.post('/grocery', (req, res) => res.status(201).json(db.transaction(() => (Array.isArray(req.body.items) ? req.body.items : [req.body]).slice(0, 200).map(db.addGrocery))));
  api.post('/grocery/from-plan', (req, res) => res.json(planner.groceryFromPlan(req.body.from, req.body.to)));
  api.post('/grocery/put-away', (req, res) => res.json(planner.putAway()));
  api.post('/grocery/clear', (req, res) => { db.clearGrocery(req.body.which); res.json({ ok: true }); });
  api.patch('/grocery/:id', (req, res) => res.json(db.updateGrocery(req.params.id, req.body)));
  api.delete('/grocery/:id', (req, res) => { db.deleteGrocery(req.params.id); res.json({ ok: true }); });

  api.patch('/settings', (req, res) => res.json(db.setSettings(req.body)));
  const links = (req) => { const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.headers.host}`).replace(/\/+$/, ''); return { mcp: `${base}/mcp/${db.secret('mcp')}`, share: `${base}/api/share`, shareToken: db.secret('import'), https: base.startsWith('https:') }; };
  api.get('/links', (req, res) => res.set('Cache-Control', 'no-store').json(links(req)));
  api.post('/links/rotate', (req, res) => { if (!['mcp', 'import'].includes(req.body.which)) throw new UserError('Unknown link.'); db.secret(req.body.which, true); res.json(links(req)); });
  api.get('/backup', (req, res) => res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="larder-${db.today()}.json"` }).json(db.exportAll()));
  api.post('/backup', (req, res) => res.json(db.importAll(req.body)));
  api.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use('/api', api);

  app.use('/images', (req, res, next) => (signedIn(req) ? next() : res.status(401).end()), express.static(db.IMAGE_DIR, { immutable: true, maxAge: '365d', index: false }));
  app.use('/shared', express.static(path.join(ROOT, 'shared')));
  app.use(express.static(path.join(ROOT, 'public')));
  app.use((req, res) => res.status(404).type('txt').send('Not found'));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500 && !(err instanceof UserError)) console.error(`${req.method} ${req.path.replace(/^\/mcp\/.*/, '/mcp')}:`, err);
    const message = err instanceof UserError ? err.message : err.type === 'entity.too.large' ? 'That file is too large.' : status < 500 ? 'That request was not valid.' : 'Something went wrong. Try again.';
    res.status(status).json({ error: message });
  });
  return app;
}
