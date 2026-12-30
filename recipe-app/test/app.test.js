import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'larder-test-'));
process.env.DATA_DIR = dir;
process.env.LARDER_ALLOW_PRIVATE_FETCH = '1';
process.env.LARDER_TEST_GAP = '0'; process.env.LARDER_TEST_RETRY = '0.001,0.001';
process.env.YTDLP_PATH = path.join(dir, 'yt-dlp'); // a stand-in, written below
process.env.APP_PASSWORD = 'correct horse';
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE']) delete process.env[k];

const REEL = path.join(dir, 'reel.json'), CALLS = path.join(dir, 'calls'), FAIL = path.join(dir, 'fail');
fs.writeFileSync(process.env.YTDLP_PATH, `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2);
if (a[0] === '--version') { console.log('2026.12.12'); process.exit(); }
fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify(a) + '\\n');
const fails = fs.existsSync(${JSON.stringify(FAIL)}) ? fs.readFileSync(${JSON.stringify(FAIL)}, 'utf8').split('\\n').filter(Boolean) : [];
if (fails.length) { fs.writeFileSync(${JSON.stringify(FAIL)}, fails.slice(1).join('\\n')); console.error(fails[0]); process.exit(1); }
if (a.includes('--dump-single-json')) process.stdout.write(fs.readFileSync(${JSON.stringify(REEL)}));
else fs.copyFileSync(${JSON.stringify(path.join(dir, 'v.mp4'))}, a[a.indexOf('-o') + 1].replace('%(ext)s', 'mp4'));
`, { mode: 0o755 });
const { createApp } = await import('../server/app.js');
const db = await import('../server/db.js');
const planner = await import('../server/planner.js');
const { startImport } = await import('../server/importer.js');
const { isPrivateAddress, safeFetch } = await import('../server/fetch.js');
const { readPost, framesFrom, platformOf, explain } = await import('../server/social.js');
const { recipeFromText } = await import('../server/extract.js');
const { parseIngredient, matches, avoidHits, addDays, formatIngredient, convertTemps } = await import('../shared/ingredients.js');
const { detectCookware, cookwareKey } = await import('../shared/cookware.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

let app, base, site, siteUrl, cookie;
let aiReply = null; const aiRequests = [];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const LD = { '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, { '@type': ['Recipe'], name: 'Braised Chicken &amp; Spinach', recipeYield: ['4', '4 servings'], prepTime: 'PT15M', totalTime: 'PT1H15M', image: { url: '/pic.png' }, author: { name: 'Ana' },
  recipeIngredient: ['1½ lb chicken thighs', '5 oz spinach', '2 cloves garlic, minced', '1 cup heavy cream', 'Salt to taste'],
  recipeInstructions: [{ '@type': 'HowToSection', name: 'Brown', itemListElement: [{ '@type': 'HowToStep', text: 'Heat a <b>Dutch oven</b> over medium.' }, { text: 'Brown the chicken.' }] }, { '@type': 'HowToStep', text: 'Add cream and simmer 40 minutes.' }] }] };
const listen = (h) => new Promise((ok) => { const s = http.createServer(h).listen(0, '127.0.0.1', () => ok(s)); });

before(async () => {
  site = await listen((req, res) => {
    if (req.url.startsWith('/recipe')) return res.setHeader('content-type', 'text/html').end(`<html><title>x</title><script type="application/ld+json">${JSON.stringify(LD)}</script></html>`);
    if (req.url === '/hop') return res.writeHead(302, { location: '/recipe' }).end();
    if (req.url === '/plain') return res.setHeader('content-type', 'text/html').end('<title>Nice soup</title><p>Just a story about soup.</p>');
    if (req.url === '/blocked') return res.writeHead(403).end();
    if (req.url === '/pic.png') return res.setHeader('content-type', 'image/png').end(PNG);
    if (req.url.startsWith('/v1/messages')) { // stand-in for the Claude API
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
        const j = JSON.parse(b); aiRequests.push({ ...j, beta: req.headers['anthropic-beta'] });
        const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
        const reply = typeof aiReply === 'function' ? aiReply(j) : aiReply;
        res.setHeader('content-type', 'text/event-stream');
        ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: JSON.stringify(reply) } });
        ev('content_block_stop', { index: 0 });
        ev('message_delta', { delta: { stop_reason: reply ? 'end_turn' : 'refusal', stop_sequence: null }, usage: { output_tokens: 5 } });
        ev('message_stop', {}); res.end();
      });
      return;
    }
    res.writeHead(404).end();
  });
  siteUrl = `http://127.0.0.1:${site.address().port}`;
  app = createApp().listen(0, '127.0.0.1'); await new Promise((r) => app.on('listening', r));
  base = `http://127.0.0.1:${app.address().port}`;
  db.setSettings({ timezone: 'America/New_York' });
});
after(() => { app.close(); app.closeAllConnections(); site.close(); site.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
const withAi = async (reply, fn) => { process.env.ANTHROPIC_API_KEY = 'test'; process.env.ANTHROPIC_BASE_URL = siteUrl; aiReply = reply; aiRequests.length = 0; try { return await fn(); } finally { delete process.env.ANTHROPIC_API_KEY; } };
const call = async (method, p, body, headers = {}) => { const r = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null), headers: r.headers }; };
const wipe = () => { for (const r of db.listRecipes()) db.deleteRecipe(r.id); for (const p of db.listPantry()) db.deletePantry(p.id); for (const p of db.listPlan()) db.deletePlan(p.id); db.clearGrocery('all'); db.setSettings({ avoid: [], cookware: [] }); };
const aiRecipe = (o = {}) => ({ title: 'Lemon pasta', description: '', servings: 2, prep_min: null, cook_min: null, total_min: 20, cuisine: 'Italian', course: 'dinner', tags: ['pasta'], cookware: ['skillet'], ingredients: [{ section: '', quantity: 200, quantity_max: null, unit: 'grams', item: 'spaghetti', note: '' }, { section: '', quantity: 1, quantity_max: null, unit: '', item: 'lemon', note: 'juiced' }], steps: ['Boil.', 'Toss in a skillet.'], notes: '', check: ['Salt amount not given'], ...o });

test('ingredient lines', () => {
  const p = (s) => { const { qty, qtyMax, unit, item } = parseIngredient(s); return [qty, qtyMax, unit, item]; };
  assert.deepEqual(p('1½ cups flour, sifted'), [1.5, null, 'cup', 'flour']);
  assert.deepEqual(p('2-3 cloves garlic'), [2, 3, 'clove', 'garlic']);
  assert.deepEqual(p('1 (14 oz) can tomatoes'), [1, null, 'can', 'tomatoes']);
  assert.deepEqual(p('2 x 400g tins chopped tomatoes'), [800, null, 'g', 'chopped tomatoes']);
  assert.deepEqual(p('Pepper to taste'), [null, null, '', 'Pepper']);
  assert.equal(formatIngredient(parseIngredient('1 cup milk'), 1.5, 'metric'), '355 ml milk');
  assert.equal(convertTemps('Bake at 350°F.', 'metric'), 'Bake at 175°C.');
});
test('matching does not confuse different foods', () => {
  for (const [a, b] of [['boneless chicken breasts', 'chicken'], ['red onion', 'onions'], ['baby spinach', 'spinach'], ['scallions', 'green onions']]) assert.ok(matches(a, b), `${a} / ${b}`);
  for (const [a, b] of [['coconut milk', 'milk'], ['chicken stock', 'chicken'], ['chicken breast', 'chicken thighs'], ['peanut butter', 'butter'], ['tomato paste', 'tomatoes'], ['sweet potato', 'potatoes']]) assert.ok(!matches(a, b), `${a} / ${b}`);
});
test('avoid list', () => {
  assert.equal(avoidHits(['coconut milk', 'peanut butter'], ['dairy']).length, 0);
  assert.equal(avoidHits(['heavy cream', 'large eggs'], ['dairy', 'eggs']).length, 2);
  assert.equal(avoidHits(['fresh cilantro'], ['cilantro']).length, 1);
});
test('private addresses are refused', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd00::1']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
  delete process.env.LARDER_ALLOW_PRIVATE_FETCH;
  try { for (const u of [siteUrl, 'http://localhost/', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd']) await assert.rejects(safeFetch(u), /private|Only http/, u); } finally { process.env.LARDER_ALLOW_PRIVATE_FETCH = '1'; }
});

test('sign-in is required and guarded', async () => {
  assert.equal((await fetch(base + '/api/state')).status, 401);
  assert.equal((await fetch(base + '/images/x.png')).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'nope' })).status, 401);
  const r = await call('POST', '/api/login', { password: 'correct horse' });
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.equal((await call('GET', '/api/state')).status, 200);
  assert.equal((await fetch(base + '/api/state', { headers: { cookie: cookie.replace(/=\d+/, '=9999999999999') } })).status, 401);
  assert.equal((await fetch(base + '/api/pantry', { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{"name":"x"}' })).status, 415);
});

test('website import, with picture and duplicate check', async () => {
  wipe();
  const j = await startImport({ url: 'Look at this! ' + siteUrl + '/hop' }).done;
  assert.equal(j.status, 'done', j.error);
  const r = db.getRecipe(j.recipe_ids[0]);
  assert.equal(r.title, 'Braised Chicken & Spinach');
  assert.equal(r.servings, 4); assert.equal(r.totalMin, 75); assert.equal(r.ingredients.length, 5);
  assert.deepEqual(r.steps, ['Brown: Heat a Dutch oven over medium.', 'Brown the chicken.', 'Add cream and simmer 40 minutes.']);
  assert.deepEqual(r.cookware, ['dutch-oven']);
  assert.match(r.image, /\.png$/);
  assert.equal(startImport({ url: siteUrl + '/recipe?utm_source=ig#top' }).duplicate.id, r.id);
  assert.match((await startImport({ url: siteUrl + '/blocked' }).done).error, /blocked the request/);
  assert.match((await startImport({ url: siteUrl + '/plain' }).done).error, /API key/);
});

test('captions from each platform', () => {
  const cap = 'Easy lemon pasta 🍋\n\nIngredients:\n- 200g spaghetti\n- 1 lemon\n- 50g butter\n\nMethod:\n1. Boil the pasta.\n2. Toss in a skillet.\n#pasta #easydinner';
  const check = (post) => { const r = recipeFromText(post.caption, post.title); assert.equal(r.ingredients.length, 3); assert.equal(r.steps.length, 2); assert.equal(r.steps[0], 'Boil the pasta.'); };
  check(readPost('youtube', `<script>var ytInitialPlayerResponse = ${JSON.stringify({ x: '}{"', videoDetails: { title: 'Pasta', shortDescription: cap, author: 'A', lengthSeconds: '60' } })};var a={}</script>`, 'https://youtu.be/x'));
  check(readPost('tiktok', `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { desc: cap, author: { nickname: 'A' }, video: { cover: '', duration: 9 } } } } } })}</script>`, 'https://www.tiktok.com/@a/video/1'));
  check(readPost('instagram', `<div class="Caption"><a>ana</a><br><br>${cap.replace(/\n/g, '<br>')}<div class="CaptionComments">x</div></div>`, 'https://www.instagram.com/reel/x/'));
  check(readPost('instagram', `<meta property="og:title" content="Ana on Instagram: &quot;x&quot;"><meta property="og:description" content="1K likes, 2 comments - ana on May 1, 2026: &quot;${cap}&quot;. ">`, 'https://www.instagram.com/reel/x/'));
  check(readPost('facebook', `<meta property="og:description" content='${cap}'>`, 'https://www.facebook.com/reel/1'));
  assert.equal(platformOf('https://vm.tiktok.com/abc'), 'tiktok'); assert.equal(platformOf('https://fb.watch/x'), 'facebook'); assert.equal(platformOf('https://nottiktok.com/x'), null);
});
test('a caption flattened onto one line', () => {
  const r = recipeFromText('So good! \u2063 INGREDIENTS \u2063 ▪️270g cherry tomatoes\u2063 ▪️6 cloves of garlic\u2063 ▪️2 tbsp olive oil \u2063 ▪️300g cottage cheese \u2063 METHOD \u2063 ▪️Preheat oven to 200c\u2063 ▪️Roast the first 3 ingredients for 25-30 minutes and then blend with the cottage cheese until it is completely smooth\u2063 #pasta #tomatoes');
  assert.deepEqual(r.ingredients.map((i) => i.item), ['cherry tomatoes', 'garlic', 'olive oil', 'cottage cheese']);
  assert.equal(r.steps.length, 2); assert.equal(r.title, 'So good!'); assert.deepEqual(r.tags, ['pasta', 'tomatoes']);
});
test('captions the way creators really write them', () => {
  const steps = (r) => r?.steps.length, items = (r) => r?.ingredients.map((i) => i.item);
  let r = recipeFromText('Here’s a 5-ingredient meal you can make from Trader Joe’s, part 188 🍅🥣Creamy Tomato Tortellini Soup with Chicken Sausage\n\nYou’ll need:\n1 package cheese tortellini\n1 package chicken sausage, casing removed\n3 cups baby spinach\n1 carton Organic Creamy Tomato Soup\n2 cups low-sodium chicken broth\n\nWhat to do:\n1️⃣Crumble the sausage into a large pot over medium-high heat. Cook, breaking it up as it browns, until it reaches 165°F.\n2️⃣Pour in the tomato soup and chicken broth. Stir and bring to a gentle simmer.\n3️⃣Add the tortellini and simmer according for 5 minutes until tender.\n4️⃣Stir in the spinach and cook for 1–2 minutes, until wilted. Ladle into bowls and serve.\n\nThis Creamy Tomato Tortellini Soup with Chicken Sausage is cozy, hearty and balance with ✔️protein, ✔️veggies & ✔️flavor.\n', 'Video by mia');
  assert.equal(r.title, 'Creamy Tomato Tortellini Soup with Chicken Sausage'); assert.equal(r.ingredients.length, 5); assert.equal(r.steps.length, 4);
  assert.match(r.steps[0], /^Crumble/); assert.match(r.steps[3], /serve\.$/, 'the sign-off is not a step');
  r = recipeFromText('Garlic noodles 🍜\n\n8 oz noodles\n4 cloves garlic\n2 tbsp butter\nSalt to taste\n\n1. Boil noodles.\n2. Fry garlic in butter\nuntil golden.\n\nFollow for more!');
  assert.deepEqual(items(r), ['noodles', 'garlic', 'butter', 'Salt to taste'].map((x, i) => (i === 3 ? r.ingredients[3].item : x))); assert.deepEqual(r.steps, ['Boil noodles.', 'Fry garlic in butter until golden.']); assert.equal(r.title, 'Garlic noodles');
  r = recipeFromText('Dinner\nWhat you’ll need:\n- 1.5 cups rice\n- 2 eggs\nHere’s how:\nCook rice.\nFry eggs.'); assert.equal(r.ingredients.length, 2); assert.equal(steps(r), 2); assert.equal(r.ingredients[0].item, 'rice');
  for (const t of ['You need to try this place!\nSo good.', '3 reasons I love fall\n2 dogs\n1 cozy blanket\n5 candles', 'Comment SOUP and I will send you the recipe']) assert.equal(recipeFromText(t), null, t);
});
test('video stills', async () => {
  const f = path.join(dir, 'v.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=6:size=720x1280:rate=10', f]);
  const frames = await framesFrom(f, 8);
  assert.ok(frames.length >= 7 && frames.length <= 8); assert.equal(db.imageType(frames[0]), 'jpg');
});

test('photo import sends the picture to Claude and keeps its doubts', async () => {
  wipe();
  await withAi({ recipes: [aiRecipe()] }, async () => {
    const j = await startImport({ images: ['data:image/png;base64,' + PNG.toString('base64')] }).done;
    assert.equal(j.status, 'done', j.error);
    const r = db.getRecipe(j.recipe_ids[0]), q = aiRequests[0];
    assert.equal(r.ingredients[0].unit, 'g'); assert.deepEqual(r.review, ['Salt amount not given']); assert.deepEqual(r.cookware, ['skillet']);
    assert.equal(q.messages[0].content[0].type, 'image'); assert.equal(q.output_config.format.type, 'json_schema'); assert.equal(q.fallbacks, 'default'); assert.match(q.beta, /server-side-fallback-2026-07-01/);
  });
  assert.match((await startImport({ images: [PNG.toString('base64')] }).done).error, /API key/);
  assert.throws(() => startImport({ images: [Buffer.from('hello').toString('base64')] }), /JPEG/);
  await withAi(null, async () => assert.match((await startImport({ text: 'x' }).done).error, /declined/));
});

const reel = (info, fails = []) => { fs.writeFileSync(REEL, JSON.stringify({ channel: 'ana', uploader: 'Ana', title: 'Video by ana', formats: [{ url: 'x' }], thumbnail: siteUrl + '/pic.png', duration: 6, ...info })); fs.writeFileSync(FAIL, fails.join('\n')); fs.rmSync(CALLS, { force: true }); };
const calls = () => fs.readFileSync(CALLS, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const IG = (n) => `https://www.instagram.com/reel/${n}/?igsh=abc`;
const FULL = 'Best pasta\nIngredients:\n200g spaghetti\n1 lemon\nMethod:\n1. Boil.\n2. Toss.';
test('Instagram: caption, or the recipe in the creator\'s own comments', async () => {
  wipe(); reel({ description: FULL });
  let r = db.getRecipe((await startImport({ url: IG('a1') }).done).recipe_ids[0]);
  assert.equal(r.steps.length, 2); assert.equal(r.source.name, 'Ana'); assert.match(r.image, /png$/);
  reel({ description: 'Recipe in the comments!', comments: [{ author: 'troll', text: FULL.replace('Boil', 'Burn') }, { author: 'ana', text: FULL }] });
  r = db.getRecipe((await startImport({ url: IG('a2') }).done).recipe_ids[0]);
  assert.equal(r.steps[0], 'Boil.');
});
test('Instagram: reads carousel slides, and video frames without asking twice', async () => {
  wipe();
  const answer = (j) => ({ recipes: j.messages[0].content.some((c) => c.type === 'image') ? [aiRecipe()] : [] });
  await withAi(answer, async () => {
    reel({ _type: 'playlist', description: 'Swipe!', formats: undefined, entries: [1, 2, 3].map(() => ({ thumbnails: [{ url: siteUrl + '/pic.png' }] })) });
    assert.equal((await startImport({ url: IG('b1') }).done).status, 'done');
    assert.equal(aiRequests.at(-1).messages[0].content.filter((c) => c.type === 'image').length, 3);
    reel({ description: 'So good' });
    assert.equal((await startImport({ url: IG('b2') }).done).status, 'done');
    assert.ok(aiRequests.at(-1).messages[0].content.filter((c) => c.type === 'image').length >= 14);
    assert.equal(calls().length, 2); assert.ok(calls()[1].includes('--load-info-json')); assert.ok(!calls()[1].some((x) => x.includes('instagram.com')));
  });
});
test('Instagram: waits and retries when limited, says so when a post is hidden', async () => {
  wipe(); const limited = 'ERROR: [Instagram] x: HTTP Error 429: Too Many Requests';
  reel({ description: FULL }, [limited, limited]);
  const j = startImport({ url: IG('c1') }); let waited; db.events.on('change', () => { waited ??= db.getImport(j.import.id)?.status === 'waiting' ? db.getImport(j.import.id) : undefined; });
  assert.equal((await j.done).status, 'done'); assert.match(waited.error, /limiting requests.*keep trying/); assert.equal(calls().length, 3);
  reel({}, [limited, limited, limited]); assert.match((await startImport({ url: IG('c2') }).done).error, /Try again later/); assert.equal(calls().length, 3, 'one request per try');
  assert.equal(explain('instagram', "This content isn't available to everyone").retry, false); assert.match(explain('instagram', 'Instagram sent an empty media response').message, /signed in/);
});
test('a screen recording or screenshot of a reel works without Instagram', async () => {
  wipe(); fs.rmSync(CALLS, { force: true }); const v = fs.readFileSync(path.join(dir, 'v.mp4'));
  const settle = async () => { while (db.listImports().some((i) => i.status === 'working')) await new Promise((r) => setTimeout(r, 20)); };
  await withAi({ recipes: [aiRecipe()] }, async () => {
    const r = await fetch(base + '/api/import/video?url=' + encodeURIComponent(IG('d1')), { method: 'POST', headers: { cookie, 'content-type': 'video/mp4' }, body: v });
    assert.equal(r.status, 202); await settle();
    const [saved] = db.listRecipes(); assert.equal(saved.source.name, 'Instagram'); assert.match(saved.source.url, /d1/); assert.ok(aiRequests[0].messages[0].content.length > 25);
    const headers = { authorization: `Bearer ${db.secret('import')}` };
    assert.equal((await fetch(base + '/api/share', { method: 'POST', headers: { ...headers, 'content-type': 'image/png' }, body: PNG })).status, 202);
    assert.equal((await fetch(base + '/api/share', { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: v })).status, 202);
    await settle(); assert.equal(db.listRecipes().length, 3); assert.ok(!fs.existsSync(CALLS));
    await new Promise((r) => setTimeout(r, 200)); assert.equal(fs.readdirSync(os.tmpdir()).filter((f) => /^larder-.*\.video$/.test(f)).length, 0, 'uploads are deleted');
    await fetch(base + '/api/import/video', { method: 'POST', headers: { cookie, 'content-type': 'video/mp4' }, body: '#EXTM3U\nfile:///etc/passwd' }); await settle();
    assert.match(db.listImports()[0].error, /couldn't be opened/);
  });
});

const seed = () => {
  wipe(); const t = db.today();
  const mk = (title, ingredients, extra = {}) => db.addRecipe({ title, ingredients, steps: ['Cook it.'], servings: 2, ...extra });
  const r = { spinach: mk('Spinach omelette', ['5 oz spinach', '4 eggs']), chili: mk('Bean chili', ['1 can black beans', '1 onion', '1 can tomatoes']), shrimp: mk('Shrimp rice', ['1 lb shrimp', '1 cup rice']), salmon: mk('Salmon bowl', ['2 fillets salmon', '1 cup rice']) };
  db.addPantry({ name: 'baby spinach', qty: 5, unit: 'oz', expires: addDays(t, 1) });
  db.addPantry({ name: 'eggs', qty: 6, expires: addDays(t, 20) });
  db.addPantry({ name: 'salmon', qty: 2, unit: 'fillet', expires: addDays(t, -1) });
  db.addPantry({ name: 'black beans', qty: 1, unit: 'can', expires: addDays(t, 300) });
  return { t, r };
};
test('planning uses the soonest to expire first, once, and never past its date', async () => {
  const { t } = seed();
  const p = await planner.proposePlan({ slots: [2, 0, 1].map((n) => ({ date: addDays(t, n), meal: 'dinner' })), mode: 'pantry', servings: 2 });
  assert.deepEqual(p.meals.map((m) => m.date), [0, 1, 2].map((n) => addDays(t, n)));
  assert.equal(p.meals[0].title, 'Spinach omelette'); assert.match(p.meals[0].reason, /1 day left/);
  assert.equal(p.meals[1].title, 'Bean chili');
  assert.equal(new Set(p.meals.map((m) => m.title)).size, 3, 'no repeats while there are other choices');
  assert.equal(p.unused.length, 0); assert.equal(p.usedAi, false);
  assert.equal(db.listPlan().length, 0, 'a proposal saves nothing');
  assert.ok(!planner.useFirst().some((x) => x.recipe.title === 'Salmon bowl'), 'food past its date is not suggested');
});
test('AI plans are checked before anyone sees them', async () => {
  const { t, r } = seed(); db.setSettings({ avoid: ['shellfish'] });
  const slots = [0, 1, 2].map((n) => ({ date: addDays(t, n), meal: 'dinner' }));
  const reply = { note: 'ok', meals: [{ ...slots[0], recipe_id: r.shrimp.id, new_recipe: null, reason: 'x' }, { ...slots[1], recipe_id: 'made-up', new_recipe: null, reason: 'x' }, { ...slots[2], recipe_id: '', new_recipe: aiRecipe(), reason: 'New' }, { date: '2020-01-01', meal: 'dinner', recipe_id: r.chili.id, new_recipe: null, reason: '' }] };
  await withAi(reply, async () => {
    const p = await planner.proposePlan({ slots, mode: 'pantry', allowNew: true });
    assert.ok(p.usedAi); assert.deepEqual(p.meals.map((m) => m.title), ['', '', 'Lemon pasta']);
    assert.deepEqual(p.unused.map((u) => u.name), ['baby spinach']);
    const sent = aiRequests[0].messages[0].content;
    assert.ok(!sent.includes('Shrimp rice'), 'avoided recipes are never offered'); assert.match(sent, /"past_date":\["salmon"\]/); assert.match(sent, /"days_left":1/);
    const before = db.listRecipes().length;
    planner.acceptPlan([p.meals[2]]); assert.equal(db.listRecipes().length, before + 1); assert.equal(db.listPlan()[0].title, 'Lemon pasta');
  });
});
test('grocery list subtracts what is on hand, merges, and rebuilds cleanly', () => {
  const { t, r } = seed();
  db.addPlan({ date: t, meal: 'dinner', recipe_id: r.spinach.id, servings: 4 });
  db.addPlan({ date: addDays(t, 1), meal: 'dinner', recipe_id: r.shrimp.id, servings: 2 });
  db.addPlan({ date: addDays(t, 2), meal: 'dinner', recipe_id: r.salmon.id, servings: 2 });
  db.addGrocery({ name: 'coffee' });
  const list = () => Object.fromEntries(db.listGrocery().filter((g) => !g.checked).map((g) => [g.name, [g.qty, g.unit]]));
  planner.groceryFromPlan(t, addDays(t, 6));
  assert.deepEqual(list(), { coffee: [null, ''], eggs: [2, ''], rice: [2, 'cup'], salmon: [2, 'fillet'], shrimp: [1, 'lb'], spinach: [5, 'oz'] });
  db.updateGrocery(db.listGrocery().find((g) => g.name === 'rice').id, { checked: true });
  planner.groceryFromPlan(t, addDays(t, 6));
  assert.equal(list().rice, undefined, 'already in the basket'); assert.equal(Object.keys(list()).length, 5);
  planner.putAway();
  assert.equal(db.listPantry().find((p) => p.name === 'rice').qty, 2);
});
test('cooking takes food out of the kitchen', () => {
  const { r } = seed(), use = planner.usageFor(r.spinach, 2);
  assert.deepEqual(use.map((u) => [u.name, u.left]), [['baby spinach', 0], ['eggs', 2]]);
  planner.markCooked(r.spinach.id, { updates: use });
  assert.ok(!db.listPantry().some((p) => p.name === 'baby spinach')); assert.equal(db.getRecipe(r.spinach.id).cooked.length, 1);
});

test('cook in a Dutch oven, a skillet, or both', async () => {
  wipe();
  assert.deepEqual(detectCookware({ title: '', steps: ['Sear in a cast-iron skillet, then move to the Dutch oven.'] }), ['dutch-oven', 'skillet']);
  assert.equal(cookwareKey(['skillet', 'dutch-oven']), cookwareKey(['dutch-oven', 'skillet']));
  const r = db.addRecipe({ title: 'Stew', ingredients: ['1 lb beef'], steps: ['Brown in a Dutch oven.'] });
  assert.equal((await call('POST', `/api/recipes/${r.id}/cookware`, { cookware: ['skillet'] })).status, 503);
  await withAi({ steps: ['Sear in the skillet.', 'Braise in the Dutch oven.'], changes: ['Better browning'] }, async () => {
    const a = await call('POST', `/api/recipes/${r.id}/cookware`, { cookware: ['skillet', 'dutch-oven'] });
    assert.equal(a.data.versions[0].steps.length, 2); assert.deepEqual(a.data.steps, ['Brown in a Dutch oven.']);
    await call('POST', `/api/recipes/${r.id}/cookware`, { cookware: ['dutch-oven', 'skillet'] }); assert.equal(aiRequests.length, 1, 'reuses the saved version');
  });
  assert.equal(db.updateRecipe(r.id, { favorite: true }).versions.length, 1);
  assert.equal(db.updateRecipe(r.id, { steps: ['Grill it.'] }).versions.length, 0, 'an edited method drops stale versions');
});

test('a connected assistant can read recipes and write plans and lists', async () => {
  const { t, r } = seed();
  const links = (await call('GET', '/api/links')).data;
  assert.equal((await fetch(base + '/mcp/wrong', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const c = new Client({ name: 'test', version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(links.mcp)));
  const use = async (name, args = {}) => { const x = await c.callTool({ name, arguments: args }); return x.isError ? { error: x.content[0].text } : JSON.parse(x.content[0].text); };
  assert.ok((await c.listTools()).tools.length >= 14);
  assert.equal((await use('search_recipes', { sort: 'use_first' })).recipes[0].title, 'Spinach omelette');
  assert.equal((await use('get_kitchen')).items.find((i) => i.name === 'baby spinach').days_left, 1);
  assert.equal((await use('get_recipe', { id: r.spinach.id })).ingredients[0].on_hand, true);
  let changes = 0; db.events.on('change', () => changes++);
  await use('write_meal_plan', { meals: [{ date: t, meal: 'dinner', recipe_id: r.spinach.id, note: 'Uses the spinach' }, { date: addDays(t, 1), meal: 'dinner', recipe_id: r.shrimp.id }] });
  assert.equal(changes, 1, 'the open app hears about it');
  await use('write_meal_plan', { replace: true, meals: [{ date: t, meal: 'dinner', title: 'Leftovers' }] });
  assert.deepEqual(db.listPlan().map((p) => p.title), ['Leftovers', 'Shrimp rice']);
  assert.ok((await use('build_grocery_list', { from: t, to: addDays(t, 3) })).list.some((g) => g.name === 'shrimp'));
  await use('add_grocery_items', { items: [{ name: 'lemons', qty: 2 }] }); assert.ok(db.listGrocery().some((g) => g.name === 'lemons'));
  await use('save_cookware_version', { id: r.chili.id, cookware: ['skillet'], steps: ['Simmer.'], changes: [] }); assert.equal(db.getRecipe(r.chili.id).versions.length, 1);
  db.setSettings({ avoid: ['shellfish'] });
  assert.match((await use('write_meal_plan', { meals: [{ date: t, meal: 'lunch', recipe_id: r.chili.id }, { date: t, meal: 'lunch', recipe_id: r.shrimp.id }] })).error, /avoids shellfish/);
  assert.ok(!db.listPlan().some((p) => p.meal === 'lunch'), 'all or nothing');
  await c.close();
  await call('POST', '/api/links/rotate', { which: 'mcp' });
  assert.equal((await fetch(links.mcp, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
});
test('the phone share address can import and nothing else', async () => {
  wipe(); const { share } = (await call('GET', '/api/links')).data, token = share.split('/').at(-1), json = { 'content-type': 'application/json' };
  const get = await fetch(`${share}?url=${siteUrl}/recipe?a=1&utm_source=ig`); // unescaped, as Shortcuts sends it
  assert.equal(get.status, 202); assert.equal(await get.text(), 'Saving to Larder');
  while (db.listImports().some((i) => i.status === 'working')) await new Promise((r) => setTimeout(r, 20));
  assert.equal(db.listImports()[0].url, `${siteUrl}/recipe?a=1&utm_source=ig`);
  assert.equal((await fetch(base + '/api/share/wrong?url=https://example.com')).status, 401);
  const headers = { ...json, authorization: `Bearer ${token}` };
  assert.equal((await fetch(base + '/api/state', { headers })).status, 401); assert.equal((await fetch(base + '/mcp', { method: 'POST', headers, body: '{}' })).status, 401);
});
test('backup restores everything into an empty app', async () => {
  const { t, r } = seed(); db.updateRecipe(r.chili.id, { image: db.saveImage(PNG) }); db.addPlan({ date: t, meal: 'dinner', recipe_id: r.chili.id }); db.addGrocery({ name: 'milk' });
  const b = (await call('GET', '/api/backup')).data; assert.ok(!JSON.stringify(b).includes(db.secret('mcp')), 'no secrets in backups');
  wipe();
  assert.deepEqual((await call('POST', '/api/backup', b)).data, { recipes: 4, pantry: 4, plan: 1, grocery: 1 });
  assert.equal(db.listPlan()[0].recipe_id, r.chili.id); assert.deepEqual((await call('POST', '/api/backup', b)).data, { recipes: 0, pantry: 0, plan: 0, grocery: 0 });
});
test('deleted recipes can be restored', async () => {
  const { r } = seed(); await call('DELETE', `/api/recipes/${r.chili.id}`); assert.equal(db.getRecipe(r.chili.id), undefined);
  assert.equal((await call('POST', `/api/recipes/${r.chili.id}/restore`, {})).data.title, 'Bean chili');
});
