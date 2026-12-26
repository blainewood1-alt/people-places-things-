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

/** Reads a caption or pasted text that labels its ingredients. Returns null when it isn't clearly a recipe. */
export function recipeFromText(text, fallbackTitle = '') {
  text = decode(text).replace(/\r/g, '').replace(/[\u200b-\u200d\u2060-\u2064\ufe0f]/g, '');
  // TikTok flattens captions onto one line, so put the breaks back around headings, bullets and numbers.
  if (text.split('\n').some((l) => l.length > 250)) {
    text = text.replace(/\b((?:ingredients?|method|instructions?|directions?|steps)\s*(?:\([^)]{1,30}\))?\s*:|INGREDIENTS?|METHOD|INSTRUCTIONS?|DIRECTIONS?|STEPS)(?=\W)/gi, (m, h) => (h.endsWith(':') || h === h.toUpperCase() ? `\n${h}\n` : m))
      .replace(/\s+[-–*•▪●▢◦]\s+(?=\S)|\s*[•▪●▢]\s*/g, '\n- ').replace(/\s+(\d{1,2}[.)])\s+(?=\p{Lu})/gu, '\n$1 ').replace(/\s+(#\w+)/g, '\n$1');
  }
  const lines = text.split('\n').map((l) => l.trim());
  const isHead = (l, re) => l.length < 50 && re.test(l.replace(/[^\p{L}\s:]/gu, '').trim());
  const ING = /^(the\s+)?(ingredients?|what you('| )?ll need|what you need|you will need)\b/i;
  const STEP = /^(the\s+)?(instructions?|directions?|method|steps|preparation|how to make( it)?)\b/i;
  const END = /^(notes?|tips?|nutrition|macros?|follow|save this)\b/i;
  const a = lines.findIndex((l) => isHead(l, ING));
  const b = lines.findIndex((l, i) => i > a && isHead(l, STEP));
  if (a < 0) return null;
  const until = (from) => { const e = lines.findIndex((l, i) => i > from && (isHead(l, END) || /^#\w+/.test(l))); return e < 0 ? lines.length : e; };
  const ingredients = parseIngredientBlock(lines.slice(a + 1, b > a ? b : until(a)).join('\n')).filter((i) => i.item.length < 120);
  if (ingredients.length < 2) return null;
  const steps = b > a ? lines.slice(b + 1, until(b)).filter(Boolean).map((l) => l.replace(/^(step\s*)?\d+\s*[.):-]\s*/i, '').replace(/^[•*-]\s*/, '')) : [];
  const servings = /\b(?:serves|servings?:?|makes)\s*:?\s*(\d+)/i.exec(text)?.[1] ?? null;
  const first = lines.slice(0, a).find((l) => l && !/^#/.test(l)) ?? fallbackTitle;
  return {
    title: (first || fallbackTitle || 'Untitled recipe').replace(/#\w+/g, '').trim().slice(0, 120) || 'Untitled recipe',
    servings: servings ? +servings : null, ingredients, steps,
    tags: [...text.matchAll(/#(\w{3,24})/g)].map((m) => m[1].toLowerCase()).slice(0, 5),
  };
}
