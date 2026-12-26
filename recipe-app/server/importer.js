import fs from 'node:fs/promises';
import * as db from './db.js';
import * as ai from './ai.js';
import { UserError } from './errors.js';
import { fetchPage, safeFetch } from './fetch.js';
import { recipeFromJsonLd, recipeFromText, htmlToText, pageTitle, meta } from './extract.js';
import { platformOf, fetchPost, videoFrames, framesFrom, PLATFORM_NAME } from './social.js';

const usable = (r) => r && r.ingredients?.length && r.steps?.length;
async function keepImage(url) {
  if (!url) return '';
  try { const r = await safeFetch(url, { maxBytes: 10e6, headers: { accept: 'image/jpeg,image/png,image/webp' } }); return r.status === 200 ? db.saveImage(r.body) : ''; } catch { return ''; } // a picture is optional
}

async function fromWebsite(url, stage) {
  stage('Reading the page');
  const page = await fetchPage(url);
  const found = recipeFromJsonLd(page.html, page.url);
  if (found && (found.steps.length || !ai.aiReady())) {
    return [{ ...found, review: found.steps.length ? [] : ['The page listed no method. Add the steps yourself or check the original.'] }];
  }
  const text = htmlToText(page.html);
  const source = { url: page.url, name: meta(page.html, 'og:site_name') || new URL(page.url).hostname.replace(/^www\./, ''), kind: 'website' };
  if (!ai.aiReady()) {
    const guess = recipeFromText(text, pageTitle(page.html));
    if (usable(guess)) return [{ ...guess, title: pageTitle(page.html) || guess.title, source, review: ['Read without AI. Check it against the original.'] }];
    throw new UserError(`That page doesn't publish its recipe in a standard format. Reading it ${ai.NEEDS_AI}`, 422);
  }
  stage('Picking out the recipe');
  const list = await ai.extractRecipes({ text: `${pageTitle(page.html)}\n${text}`, what: 'web page' });
  if (!list.length) throw new UserError('No recipe found on that page.', 422);
  return list.map((r) => ({ ...r, source, imageUrl: list.length === 1 ? meta(page.html, 'og:image') : '' }));
}

const words = (s) => new Set(String(s).toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !/^(recipe|easy|best|make|with|this|that|from|video|homemade|quick|full)$/.test(w)) ?? []);
/** Creators often link the written recipe. Use it only if it's clearly the same dish. */
async function fromLinkedRecipe(post) {
  const links = [...new Set(post.caption.match(/https?:\/\/[^\s)\]}>"']+/g) ?? [])].filter((u) => !platformOf(u) && !/amzn|amazon|patreon|discord|spotify|linktr\.ee|beacons|paypal|twitter|x\.com|threads|pinterest/.test(u)).slice(0, 4);
  const about = words(post.title + ' ' + post.caption.split('\n')[0]);
  for (const link of links) try {
    const page = await fetchPage(link, { timeout: 12000 });
    const r = recipeFromJsonLd(page.html, page.url);
    const w = [...words(r?.title)];
    if (usable(r) && w.length && w.filter((x) => about.has(x)).length >= Math.min(2, w.length)) return r;
  } catch { /* try the next link */ }
  return null;
}

async function fromSocial(url, stage) {
  const platform = platformOf(url), name = PLATFORM_NAME[platform];
  stage(`Opening ${name}`);
  const post = await fetchPost(url);
  const source = { url, name: post.author || name, kind: platform };
  const finish = (r, extra = {}) => ({ ...r, source, imageUrl: post.image || r.imageUrl, ...extra });

  const written = [recipeFromText(post.caption, post.title), recipeFromText(post.comments, post.title)].sort((a, b) => !!usable(b) - !!usable(a))[0];
  if (!ai.aiReady() && usable(written)) return [finish(written, { review: ['Read from the post without AI. Check it against the original.'] })];
  let partial = [];
  if (ai.aiReady()) {
    stage('Reading the caption' + (post.transcript ? ' and transcript' : ''));
    const text = `Title: ${post.title}\n\nCaption:\n${post.caption}${post.comments ? `\n\nThe creator's own comments:\n${post.comments}` : ''}${post.transcript ? `\n\nTranscript of what is said:\n${post.transcript}` : ''}`;
    partial = await ai.extractRecipes({ text, what: `${name} post` });
    if (partial.length && partial.every(usable)) return partial.map((r) => finish(r));
    stage('Looking for a linked recipe');
    const linked = await fromLinkedRecipe(post);
    if (linked) return [finish(linked, { notes: `Written recipe: ${linked.source.url}` })];
    if (post.slides.length) {
      stage(post.slides.length > 1 ? `Reading ${post.slides.length} slides` : 'Reading the picture');
      const pics = (await Promise.all(post.slides.map((u) => safeFetch(u, { maxBytes: 10e6 }).then((r) => (r.status === 200 && db.imageType(r.body) ? r.body : null), () => null)))).filter(Boolean);
      if (pics.length) {
        const seen = await ai.extractRecipes({ text, images: pics, what: `${name} post (caption plus its pictures in order)` });
        if (seen.length) partial = seen;
      }
    } else if (post.video) {
      stage('Watching the video');
      const frames = await videoFrames(url, { duration: post.duration, info: post.info });
      if (frames.length) {
        const seen = await ai.extractRecipes({ text, images: frames, what: `${name} video (caption plus frames in order)` });
        if (seen.length) partial = seen;
      }
    }
    if (partial.length) return partial.map((r) => finish(r, usable(r) ? {} : { review: [...r.review, r.ingredients.length ? 'No method was found in the post.' : 'No ingredient list was found in the post.'] }));
  } else {
    stage('Looking for a linked recipe');
    const linked = await fromLinkedRecipe(post);
    if (linked) return [finish(linked, { notes: `Written recipe: ${linked.source.url}` })];
    if (written) return [finish(written, { review: ['No method was found in the caption. Watch the video and add the steps.'] })];
    throw new UserError(`The caption doesn't lay out the recipe. Reading the video itself ${ai.NEEDS_AI}`, 422);
  }
  throw new UserError(`The recipe isn't written in this ${name} post or shown on screen. If it's spoken aloud, turn on captions and add a screen recording, or paste the text.`, 422);
}

async function fromImages(images, stage, url) {
  stage(images.length > 1 ? `Reading ${images.length} photos` : 'Reading the photo');
  if (!ai.aiReady()) throw new UserError(`Reading photos ${ai.NEEDS_AI}`, 503);
  const list = await ai.extractRecipes({ images, what: 'photo or screenshot' });
  if (!list.length) throw new UserError('No recipe could be read from that photo. Try a sharper, straighter shot in good light.', 422);
  return list.map((r) => ({ ...r, source: { url, name: PLATFORM_NAME[platformOf(url ?? '')] ?? 'Photo', kind: platformOf(url ?? '') ?? 'photo' } }));
}
async function fromVideo(file, stage, url) {
  stage('Watching the recording');
  if (!ai.aiReady()) throw new UserError(`Reading a video ${ai.NEEDS_AI}`, 503);
  let frames;
  try { frames = await framesFrom(file, 32); } catch { throw new UserError("That video couldn't be opened. Use an MP4 or MOV.", 422); }
  const list = await ai.extractRecipes({ images: frames, what: 'screen recording or video of a social media post. It may show the caption, comments, subtitles or on-screen text' });
  if (!list.length) throw new UserError('No recipe could be read from that recording. Open the full caption and scroll through it slowly while you record.', 422);
  const platform = platformOf(url ?? '');
  return list.map((r) => ({ ...r, source: { url, name: PLATFORM_NAME[platform] ?? 'Video', kind: platform ?? 'video' } }));
}
async function fromText(text, stage, url) {
  stage('Reading the text');
  const source = { url, name: url ? PLATFORM_NAME[platformOf(url)] ?? '' : 'Pasted text', kind: platformOf(url ?? '') ?? 'text' };
  const list = ai.aiReady() ? await ai.extractRecipes({ text, what: 'pasted text' }) : [recipeFromText(text)].filter(Boolean).map((r) => ({ ...r, review: ['Read without AI. Check it over.'] }));
  if (!list.length) throw new UserError(ai.aiReady() ? 'No recipe found in that text.' : 'Label the lists "Ingredients" and "Method" so they can be told apart.', 422);
  return list.map((r) => ({ ...r, source }));
}

let running = 0;
const waiting = [];
const slot = async () => { if (running >= 2) await new Promise((r) => waiting.push(r)); else running++; };
const release = () => { const next = waiting.shift(); if (next) next(); else running--; };
// How long to leave a site alone after it limits us, in minutes.
const RETRY = (process.env.LARDER_TEST_RETRY ?? '2,10,45').split(',').map(Number);
/** Starts an import and returns straight away. Progress shows up on the import's row; `done` resolves with the final row. */
export function startImport({ url, text, images, video }) {
  let link = db.httpUrl(url);
  // Share sheets often send "Check this out! https://..."
  if (!link && url) link = db.httpUrl(/https?:\/\/\S+/.exec(url)?.[0]?.replace(/[)\].,]+$/, ''));
  if (!link && url && /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(url.trim())) link = db.httpUrl('https://' + url.trim());
  const bufs = (images ?? []).slice(0, 12).map((d) => Buffer.from(String(d).replace(/^data:[^,]*,/, ''), 'base64'));
  if (bufs.some((b) => !db.imageType(b))) throw new UserError('Photos must be JPEG, PNG, WebP or GIF.');
  const body = String(text ?? '').trim();
  if (!link && !body && !bufs.length && !video) throw new UserError(url ? 'That does not look like a link.' : 'Add a link, some text or a photo.');
  const own = !!(body || bufs.length || video); // the person supplied the recipe, so the link is only its source
  if (link && !own) {
    const dupe = db.findByUrl(link);
    if (dupe) return { duplicate: dupe, done: Promise.resolve(null) };
  }
  if (waiting.length >= 50) throw new UserError('Too many imports are waiting. Let some finish first.', 429);
  if (link) for (const old of db.listImports()) if (old.url === link && ['failed', 'waiting'].includes(old.status)) db.deleteImport(old.id);
  const row = db.addImport(video ? 'video' : bufs.length ? 'photo' : body ? 'text' : platformOf(link) ?? 'website', link);
  const stage = (s) => db.setImport(row.id, { stage: s });
  const read = () => (video ? fromVideo(video, stage, link) : bufs.length ? fromImages(bufs, stage, link) : body ? fromText(body, stage, link) : platformOf(link) ? fromSocial(link, stage) : fromWebsite(link, stage));
  const done = (async () => {
    for (let attempt = 0; ; attempt++) {
      let wait = null;
      await slot();
      try {
        if (!db.getImport(row.id)) return null; // dismissed while waiting
        db.setImport(row.id, { status: 'working' });
        const found = await read();
        stage('Saving');
        const ids = [];
        for (const { imageUrl, ...r } of found.slice(0, 20)) ids.push(db.addRecipe({ ...r, title: r.title || 'Untitled recipe', image: await keepImage(imageUrl) }).id);
        db.setImport(row.id, { status: 'done', stage: '', recipe_ids: ids });
      } catch (e) {
        if (!(e instanceof UserError)) console.error('Import failed:', e);
        if (e.retry && attempt < RETRY.length) {
          wait = RETRY[attempt];
          db.setImport(row.id, { status: 'waiting', stage: `Trying again in ${Math.round(wait)} minutes`, error: `${e.message} Larder will keep trying. To have it now, paste the caption, or add screenshots or a screen recording.` });
        } else db.setImport(row.id, { status: 'failed', stage: '', error: !(e instanceof UserError) ? 'Something went wrong reading that. Try again, or paste the text.' : e.retry ? `${e.message} Try again later, paste the caption, or add screenshots or a screen recording.` : e.message });
      } finally { release(); }
      if (wait === null) return db.getImport(row.id);
      await new Promise((r) => setTimeout(r, wait * 60e3).unref());
    }
  })().finally(() => { if (video) return fs.rm(video, { force: true }); });
  return { import: row, done };
}
/** Picks up links that were waiting for a site when the app last stopped. */
export function resumeImports() {
  for (const i of db.listImports()) if (i.status === 'waiting') { db.deleteImport(i.id); startImport({ url: i.url }); }
}
