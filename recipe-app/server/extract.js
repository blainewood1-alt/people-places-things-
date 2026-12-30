// Turns web pages and captions into recipe data without AI where possible.
import { parseIngredient, parseIngredientBlock } from '../shared/ingredients.js';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', mdash: '—',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', eacute: 'é', egrave: 'è', ntilde: 'ñ', hellip: '…', times: '×', frasl: '/', bull: '•' };
export const decode = (s) => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => cp(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => cp(+d))
  .replace(/&([a-z]+\d*);/gi, (m, n) => ENT[n] ?? m);
const cp = (n) => { try { return String.fromCodePoint(n); } catch { return ''; } };
const plain = (s) => decode(decode(String(s ?? '').replace(/<br\s*\/?>|<\/(p|li|div)>/gi, '\n').replace(/<[^>]+>/g, ''))).replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const arr = (v) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);

export function htmlToText(html) {
  return decode(html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|nav|footer|form|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(p|div|li|ul|ol|br|h\d|tr|section|article)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}
export function meta(html, name) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attr = (a) => { const m = tag.match(new RegExp(`\\b${a}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')); return m ? m[1] ?? m[2] : null; };
    if ([attr('property'), attr('name')].includes(name)) { const c = attr('content'); if (c) return decode(c); }
  }
  return '';
}
export const pageTitle = (html) => meta(html, 'og:title') || plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]);

const minutes = (iso) => {
  const m = /^P(?:(\d+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:[\d.]+S)?)?$/i.exec(String(iso ?? '').trim());
  const n = m ? (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  return n ? Math.round(n) : null;
};
function* walk(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return;
  if (Array.isArray(node)) { for (const n of node) yield* walk(n, depth + 1); return; }
  yield node;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) if (node[k]) yield* walk(node[k], depth + 1);
}
function instructions(v, heading = '') {
  return arr(v).flatMap((s) => {
    if (typeof s === 'string') return plain(s).split('\n').filter(Boolean);
    if (arr(s['@type']).includes('HowToSection')) return instructions(s.itemListElement, plain(s.name)).map((x, i) => (i === 0 && s.name ? `${plain(s.name)}: ${x}` : x));
    if (s.itemListElement && !s.text) return instructions(s.itemListElement, heading);
    return [plain(s.text || s.name)].filter(Boolean);
  });
}
const imageUrl = (v) => { const i = arr(v)[0]; return typeof i === 'string' ? i : i?.url ? imageUrl(i.url) : ''; };

/** schema.org Recipe data, which most recipe sites publish. */
export function recipeFromJsonLd(html, url) {
  let best = null;
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    const src = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/[\u0000-\u001f]+/g, ' ');
    try { data = JSON.parse(src); } catch { try { data = JSON.parse(src.replace(/,\s*([}\]])/g, '$1')); } catch { continue; } }
    for (const n of walk(data)) {
      if (!arr(n['@type']).some((t) => /(^|\/)Recipe$/.test(t))) continue;
      if (!best || arr(n.recipeIngredient).length > arr(best.recipeIngredient).length) best = n;
    }
  }
  if (!best || !arr(best.recipeIngredient ?? best.ingredients).length) return null;
  const yields = arr(best.recipeYield).map(String);
  const servings = yields.map((y) => /\d+/.exec(y)?.[0]).find(Boolean);
  const nut = best.nutrition ?? {};
  const img = imageUrl(best.image) || meta(html, 'og:image');
  return {
    title: plain(best.name) || pageTitle(html), description: plain(best.description).slice(0, 600),
    servings: servings ? +servings : null, yieldText: yields.sort((a, b) => b.length - a.length)[0] ?? '',
    prepMin: minutes(best.prepTime), cookMin: minutes(best.cookTime), totalMin: minutes(best.totalTime),
    cuisine: plain(arr(best.recipeCuisine)[0]), course: plain(arr(best.recipeCategory)[0]),
    tags: arr(best.keywords).flatMap((k) => (typeof k === 'string' ? k.split(',') : [])).map(plain).filter((t) => t && t.length < 30).slice(0, 8),
    ingredients: arr(best.recipeIngredient ?? best.ingredients).map((i) => parseIngredient(plain(i))),
    steps: instructions(best.recipeInstructions),
    nutrition: [['calories', ''], ['proteinContent', ' protein'], ['carbohydrateContent', ' carbs'], ['fatContent', ' fat']]
      .filter(([k]) => nut[k]).map(([k, l]) => plain(nut[k]) + l).join(', '),
    imageUrl: img ? new URL(img, url).href : '',
    source: { url, name: plain(arr(best.author)[0]?.name) || meta(html, 'og:site_name') || new URL(url).hostname.replace(/^www\./, ''), kind: 'website' },
  };
}

// Headings as creators write them. The second half of each must be the whole line, so "You need to try this" isn't one.
const ING = /^(the\s+)?(ingredients?|what you ?(ll|will)? need)\b|^(you ?(ll|will)? need|(shopping|grocery) list|what ?s in it|what goes in)\s*:?$/i;
const STEP = /^(the\s+)?(instructions?|directions?|method|steps|preparation|how to make( it)?)\b|^(what (to|you) do|how to( (cook|prep|do it|prepare))?( it)?|here ?s how( to make it)?|to (make|cook|prepare)( it)?|(the )?process|let ?s (cook|make it)|recipe steps)\s*:?$/i;
const END = /^(notes?|tips?|nutrition|macros?|follow|save this)\b/i;
const NUMBERED = /^(?:step\s*)?\d{1,2}\s*(?:[.):-]\s+|[.)](?=\p{L}))(?=\S)|^step\s*\d{1,2}\b/iu;
const BULLET = /^[•▪●▢◦*✅✔☑🔸🔹▫–-]+\s*/u;

/** Finds an ingredient list nobody labelled: three or more short lines together that start with amounts. */
function unlabelled(lines) {
  let start = -1, last = -1, found = [];
  const enough = () => found.length >= 3 && found.filter((x) => x.unit).length >= 2;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(BULLET, '');
    if (!l) continue;
    const x = l.length < 100 && !NUMBERED.test(l) && /^[\d½¼¾⅓⅔⅛]/.test(l) ? parseIngredient(l) : null;
    if (x?.item) { if (start < 0) start = i; last = i; found.push(x); continue; }
    if (start >= 0 && ((/:$/.test(l) && l.length < 40) || (l.length < 40 && i === last + 1 && !NUMBERED.test(l)))) continue; // "For the sauce:", "Salt to taste"
    if (enough()) break;
    start = last = -1; found = [];
  }
  return enough() ? start - 1 : null;
}

/** Reads a caption or pasted text that lists its ingredients. Returns null when it isn't clearly a recipe. */
export function recipeFromText(text, fallbackTitle = '') {
  text = decode(text).replace(/\r/g, '').replace(/[\u200b-\u200d\u2060-\u2064\ufe0f]/g, '')
    .replace(/🔟\s*/gu, '\n10. ').replace(/(\d)\u20e3\s*/g, '\n$1. '); // emoji numbers
  // TikTok flattens captions onto one line, so put the breaks back around headings, bullets and numbers.
  if (text.split('\n').some((l) => l.length > 250)) {
    text = text.replace(/\b((?:ingredients?|method|instructions?|directions?|steps)\s*(?:\([^)]{1,30}\))?\s*:|(?:you['’]?ll need|what to do)\s*:|INGREDIENTS?|METHOD|INSTRUCTIONS?|DIRECTIONS?|STEPS)(?=\W)/gi, (m, h) => (h.endsWith(':') || h === h.toUpperCase() ? `\n${h}\n` : m))
      .replace(/\s+[-–*•▪●▢◦]\s+(?=\S)|\s*[•▪●▢]\s*/g, '\n- ').replace(/\s+(\d{1,2}[.)])\s+(?=\p{Lu})/gu, '\n$1 ').replace(/\s+(#\w+)/g, '\n$1');
  }
  const lines = text.split('\n').map((l) => l.trim());
  const isHead = (l, re) => l.length < 50 && re.test(l.replace(/[^\p{L}\s:]/gu, '').trim());
  let a = lines.findIndex((l) => isHead(l, ING));
  if (a < 0) a = unlabelled(lines);
  if (a === null) return null;
  const until = (from) => { const e = lines.findIndex((l, i) => i > from && (isHead(l, END) || /^#\w+/.test(l))); return e < 0 ? lines.length : e; };
  let b = lines.findIndex((l, i) => i > a && isHead(l, STEP));
  if (b < 0) { // no heading for the method, so look for numbered steps under the ingredients
    const n = lines.findIndex((l, i) => i > a + 2 && NUMBERED.test(l));
    if (n > 0 && lines.slice(a + 1, n).filter((l) => NUMBERED.test(l)).length === 0) b = n - 1;
  }
  const listEnd = b > a ? (NUMBERED.test(lines[b + 1] ?? '') && !isHead(lines[b], STEP) ? b + 1 : b) : until(a);
  const ingredients = parseIngredientBlock(lines.slice(a + 1, listEnd).map((l) => l.replace(BULLET, '')).join('\n')).filter((i) => i.item.length < 120);
  if (ingredients.length < 2) return null;
  const steps = b > a ? method(lines.slice(b + 1, until(b))) : [];
  const servings = /\b(?:serves|servings?:?|makes)\s*:?\s*(\d+)/i.exec(text)?.[1] ?? null;
  const first = lines.slice(0, a < 0 ? 0 : a + (isHead(lines[a], ING) ? 0 : 1)).find((l) => l && !/^#/.test(l)) ?? fallbackTitle;
  return {
    title: titleFrom(first || fallbackTitle), servings: servings ? +servings : null, ingredients, steps,
    tags: [...text.matchAll(/#(\w{3,24})/g)].map((m) => m[1].toLowerCase()).slice(0, 5),
  };
}
function method(lines) {
  const clean = (l) => l.replace(NUMBERED, '').replace(/^\s*[:.)-]\s*/, '').replace(BULLET, '').trim();
  if (!lines.some((l) => NUMBERED.test(l))) return lines.filter(Boolean).map(clean).filter(Boolean);
  // Numbered: other lines belong to the step above, and a sign-off after the last step is left out.
  const lastNumber = lines.findLastIndex((l) => NUMBERED.test(l)), gap = lines.findIndex((l, i) => i > lastNumber && !l), out = [];
  for (const l of lines.slice(0, gap < 0 ? undefined : gap)) {
    if (!l) continue;
    if (NUMBERED.test(l) || !out.length) out.push(clean(l)); else out[out.length - 1] = `${out.at(-1)} ${clean(l)}`.trim();
  }
  return out.filter(Boolean);
}
/** The dish name is often the part of the first line after an emoji: "Here's an easy dinner 🍅Tomato Soup". */
function titleFrom(line) {
  const parts = line.replace(/#\w+/g, '').split(/[\p{Extended_Pictographic}\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}]+/u).map((p) => p.trim()).filter((p) => /\p{L}{3}/u.test(p));
  const chatty = /^(here|this|these|the best|my|our|save|comment|follow|pov|you|if|when|i|we|let|get|try|part|day)\b/i;
  return ((parts.length > 1 && chatty.test(parts[0]) && parts.slice(1).find((p) => p.length > 5 && !chatty.test(p))) || parts.join(' ') || 'Untitled recipe').slice(0, 120);
}
