// Ingredient parsing, matching, unit maths and shelf-life estimates.
// Shared by the server and the browser, so keep it dependency-free.

// ---------- units ----------
const UNIT_DEFS = {
  // [type, size in base (g or ml), aliases]
  g: ['mass', 1, 'g gram grams gr grammes gramme'],
  kg: ['mass', 1000, 'kg kilo kilos kilogram kilograms'],
  mg: ['mass', 0.001, 'mg milligram milligrams'],
  oz: ['mass', 28.3495, 'oz ounce ounces'],
  lb: ['mass', 453.592, 'lb lbs pound pounds'],
  ml: ['volume', 1, 'ml milliliter milliliters millilitre millilitres cc'],
  dl: ['volume', 100, 'dl deciliter deciliters decilitre decilitres'],
  l: ['volume', 1000, 'l liter liters litre litres'],
  tsp: ['volume', 4.92892, 'tsp tsps teaspoon teaspoons'],
  tbsp: ['volume', 14.7868, 'tbsp tbsps tbs tablespoon tablespoons'],
  'fl oz': ['volume', 29.5735, 'floz'],
  cup: ['volume', 236.588, 'cup cups'],
  pint: ['volume', 473.176, 'pint pints pt'],
  quart: ['volume', 946.353, 'quart quarts qt'],
  gallon: ['volume', 3785.41, 'gallon gallons gal'],
};
for (const u of ['can', 'jar', 'bottle', 'package', 'bag', 'box', 'bunch', 'head', 'clove', 'slice', 'stick',
  'sprig', 'stalk', 'pinch', 'dash', 'handful', 'sheet', 'fillet', 'loaf', 'carton', 'ear', 'knob', 'strip']) {
  UNIT_DEFS[u] = ['count:' + u, 1, `${u} ${u}s`];
}
UNIT_DEFS.can[2] += ' tin tins';
UNIT_DEFS.package[2] += ' pkg pkgs pack packs packet packets';
UNIT_DEFS.bunch[2] += ' bunches';
UNIT_DEFS.box[2] += ' boxes';
UNIT_DEFS.pinch[2] += ' pinches';
UNIT_DEFS.dash[2] += ' dashes';
UNIT_DEFS.loaf[2] += ' loaves';

const UNIT_ALIAS = new Map();
for (const [u, d] of Object.entries(UNIT_DEFS)) for (const a of d[2].split(' ')) UNIT_ALIAS.set(a, u);

export function canonUnit(u) {
  if (!u) return '';
  const raw = String(u).trim().replace(/\.$/, '');
  if (raw === 'T') return 'tbsp';
  const low = raw.toLowerCase();
  if (/^fl(uid)?\.?\s*(oz|ounces?)$/.test(low)) return 'fl oz';
  if (/^(piece|pieces|whole|each|ea|count|ct|unit|units|small|medium|large)$/.test(low)) return '';
  return UNIT_ALIAS.get(low) ?? low;
}
export const unitType = (u) => (u ? UNIT_DEFS[u]?.[0] ?? 'other:' + u : 'count');

/** Convert between two canonical units, or null when they can't be compared. */
export function convert(qty, from, to) {
  if (from === to) return qty;
  if (unitType(from) !== unitType(to) || !UNIT_DEFS[from] || !UNIT_DEFS[to]) return null;
  return (qty * UNIT_DEFS[from][1]) / UNIT_DEFS[to][1];
}

// ---------- numbers ----------
const VULGAR = { '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5',
  '⅘': '4/5', '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
const NUM = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)*|\.\d+)`;

function toNumber(s) {
  s = s.trim();
  const mixed = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return +mixed[3] ? +mixed[1] + mixed[2] / mixed[3] : null;
  const frac = s.match(/^(\d+)\/(\d+)$/);
  if (frac) return +frac[2] ? frac[1] / frac[2] : null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// ---------- parsing ----------
/** "1 (14 oz) can chickpeas, drained" -> { qty:1, unit:'can', item:'chickpeas', note:'14 oz, drained' } */
export function parseIngredient(line) {
  const raw = String(line).replace(/\s+/g, ' ').trim();
  let s = raw.replace(/^[\s•●▢◦∙·*☐✓–—-]+/, '')
    .replace(/(\d)?\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, (_, d, f) => (d ? d + ' ' : '') + VULGAR[f])
    .replace(/⁄/g, '/').replace(/[–—]/g, '-');
  const notes = [];
  let qty = null, qtyMax = null, unit = '';

  const part = s.match(new RegExp(`^(juice|zest)(?: and (?:juice|zest))? (?:of|from) (${NUM}|an?|half an?)\\s+(.+)$`, 'i'));
  if (part) {
    s = `${/^half/i.test(part[2]) ? '1/2' : /^an?$/i.test(part[2]) ? '1' : part[2]} ${part[3]}`;
    notes.push(part[0].split(/ (?:of|from) /i)[0].toLowerCase());
  }

  let m = s.match(new RegExp(`^(${NUM})\\s*[x×]\\s*(${NUM})\\s*([a-zA-Z]+)\\b`));
  if (m && ['mass', 'volume'].includes(unitType(canonUnit(m[3])))) {
    qty = toNumber(m[1]) * toNumber(m[2]);
    unit = canonUnit(m[3]);
    notes.push(m[0]);
    s = s.slice(m[0].length).trim().replace(/^(cans?|tins?|jars?|packs?|packets?|bottles?)\s+/i, '');
  } else {
    m = s.match(new RegExp(`^(${NUM})(?:\\s*(?:-|to|or)\\s*(${NUM}))?(?![\\d/])`));
    if (m) {
      qty = toNumber(m[1]);
      qtyMax = m[2] ? toNumber(m[2]) : null;
      s = s.slice(m[0].length).trim();
      // "1-14 oz can" is a count then a size, not a range
      if (qtyMax !== null && qtyMax <= qty) qtyMax = null;
    } else {
      const word = s.match(/^(an?|one|two|three|four|half an?)\s+(\S+)/i);
      const isUnit = word && UNIT_ALIAS.has(word[2].toLowerCase());
      if (word && (isUnit || !/^an?$/i.test(word[1]))) {
        qty = { one: 1, two: 2, three: 3, four: 4 }[word[1].toLowerCase()] ?? (/half/i.test(word[1]) ? 0.5 : 1);
        s = s.slice(word[1].length).trim();
      }
    }
    if (qty !== null) {
      const size = s.match(/^\(([^)]*)\)\s*/) || s.match(/^(\d+(?:\.\d+)?[\s-]*(?:oz|ounce|g|gram|lb|pound|ml)s?\.?)\s+(?=(?:cans?|tins?|jars?|packages?|pkgs?|bags?|box|bottles?)\b)/i);
      if (size) { notes.push(size[1]); s = s.slice(size[0].length); }
      const fl = s.match(/^fl(?:uid)?\.?\s*(?:oz|ounces?)\b\.?/i);
      const u = s.match(/^([a-zA-Z]+)\.?(?=\s|$|\/|\()/);
      if (fl) { unit = 'fl oz'; s = s.slice(fl[0].length).trim(); }
      else if (u && (u[1] === 'T' || UNIT_ALIAS.has(u[1].toLowerCase()))) {
        unit = canonUnit(u[1]);
        s = s.slice(u[0].length).trim();
      }
      // "1 cup / 240 ml flour"
      const alt = s.match(new RegExp(`^/\\s*${NUM}\\s*[a-zA-Z]+\\b`));
      if (alt) { notes.push(alt[0].slice(1).trim()); s = s.slice(alt[0].length).trim(); }
    }
  }
  s = s.replace(/^of\s+/i, '');
  s = s.replace(/\(([^)]*)\)/g, (_, n) => { if (n.trim()) notes.push(n.trim()); return ' '; });
  s = s.replace(/,?\s*(?:or\s+)?(to taste|as needed|for serving|for garnish|optional|plus more.*)$/i, (_, n) => { notes.push(n); return ''; });
  const comma = s.indexOf(',');
  if (comma > 0) { notes.push(s.slice(comma + 1).trim()); s = s.slice(0, comma); }
  const item = s.replace(/\s+/g, ' ').trim() || raw;
  return { qty, qtyMax, unit, item, note: notes.filter(Boolean).join(', '), section: '' };
}

/** A block of text, one ingredient per line; a line ending in ":" starts a section. */
export function parseIngredientBlock(text) {
  let section = '';
  const out = [];
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (!t) continue;
    if (/^[^\d].*:$/.test(t)) { section = t.slice(0, -1).trim(); continue; }
    out.push({ ...parseIngredient(t), section });
  }
  return out;
}

// ---------- names ----------
const STOP = new Set(('fresh freshly large medium small extra jumbo ripe chopped finely roughly coarsely diced minced sliced thinly thickly '
  + 'grated shredded peeled crushed cut into cube cubed piece chunk boneless skinless bone skin on in organic whole raw cooked '
  + 'dried dry frozen canned packed lightly heaping level unsalted salted kosher sea table fine coarse flaky virgin '
  + 'low sodium reduced fat free range good quality plus more the a an of and or with for to taste about optional divided '
  + 'softened melted room temperature cold warm hot boiling toasted rinsed drained pitted halved quartered trimmed washed '
  + 'your favorite favourite best plain all purpose store bought homemade lean baby unsweetened torn beaten crumbled cooled').split(' '));
const SYN = [
  [/\b(scallions?|spring onions?)\b/g, 'green onion'], [/\bgarbanzos?( beans?)?\b/g, 'chickpea'],
  [/\baubergines?\b/g, 'eggplant'], [/\bcourgettes?\b/g, 'zucchini'], [/\bcapsicums?\b/g, 'bell pepper'],
  [/\b(red|green|yellow|orange) peppers?\b/g, 'bell pepper'], [/\b(fresh coriander|coriander leaves|cilantro)\b/g, 'cilantro'],
  [/\b(confectioners'?|icing) sugar\b/g, 'powdered sugar'], [/\begg whites?\b/g, 'egg'],
  [/\b(heavy whipping|whipping|double) cream\b/g, 'heavy cream'], [/\bprawns?\b/g, 'shrimp'], [/\brocket\b/g, 'arugula'],
  [/\b(ap|all-purpose|plain) flour\b/g, 'flour'], [/\b(cheddar|parmesan|mozzarella|feta|gruyere|provolone|ricotta|gouda)\b(?! cheese)/g, '$1 cheese'],
  [/\bparmigiano[- ]reggiano\b/g, 'parmesan cheese'], [/\b(beef|pork|lamb|turkey|chicken) mince\b/g, 'ground $1'],
  [/\bminced (beef|pork|lamb|turkey|chicken)\b/g, 'ground $1'], [/\bdijon mustard\b/g, 'mustard'],
];
// A word that names a different product, not just a variety: "coconut milk" is not "milk".
const DISTINCT = new Set(('coconut almond oat soy peanut cashew sour heavy cream evaporated condensed brown powdered rice sweet green '
  + 'bell black kidney pinto cannellini butter ice bread corn potato tomato apple lemon lime orange balsamic wine sesame fish '
  + 'oyster chili hot baking vanilla garlic onion ground graham cocoa chocolate curry maple half cottage goat blue').split(' '));
// Cuts and parts: "chicken" covers "chicken thigh", but thigh and breast are different things.
const CUTS = new Set('breast thigh drumstick wing leg fillet floret leaf clove stalk sprig head tenderloin loin shoulder chop yolk bulb ear rib steak'.split(' '));
const MEATS = /^(beef|pork|lamb|turkey|chicken|veal|meat|sausage)$/;

const singular = (w) => {
  if (w.length < 4 || /(ss|us|is)$/.test(w)) return w;
  if (w === 'leaves') return 'leaf';
  if (w === 'loaves') return 'loaf';
  if (/ies$/.test(w)) return w.length > 4 ? w.slice(0, -3) + 'y' : w.slice(0, -1);
  if (/(oes|ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  return /s$/.test(w) ? w.slice(0, -1) : w;
};

const tokenCache = new Map();
export function tokens(name) {
  const hit = tokenCache.get(name);
  if (hit) return hit;
  let s = String(name).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\([^)]*\)/g, ' ');
  s = s.split(',')[0].split(/\bor\b/)[0];
  for (const [re, to] of SYN) s = s.replace(re, to);
  const words = s.replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean).map(singular);
  let t = words.filter((w, i) => !STOP.has(w) && !(w === 'ground' && !MEATS.test(words[i + 1] ?? '')));
  if (!t.length) t = words;
  if (tokenCache.size > 5000) tokenCache.clear();
  tokenCache.set(name, t);
  return t;
}
/** Key used to merge the same ingredient across recipes. */
export const ingredientKey = (name) => [...new Set(tokens(name))].sort().join(' ');

/** Does pantry item `have` satisfy ingredient `need`? */
export function matches(need, have) {
  let a = tokens(need), b = tokens(have);
  if (!a.length || !b.length) return false;
  if (ingredientKey(need) === ingredientKey(have)) return true;
  const cutA = a.filter((t) => CUTS.has(t)), cutB = b.filter((t) => CUTS.has(t));
  if (cutA.length && cutB.length && cutA.join() !== cutB.join()) return false;
  const strip = (t) => { const r = t.filter((x) => !CUTS.has(x)); return r.length ? r : t; };
  a = strip(a); b = strip(b);
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.at(-1) !== long.at(-1)) return false;
  const extra = long.filter((t) => !short.includes(t));
  return short.every((t) => long.includes(t)) && !extra.some((t) => DISTINCT.has(t));
}

// ---------- what people avoid ----------
const AVOID_GROUPS = {
  dairy: 'milk butter cheese cream yogurt yoghurt ghee parmesan mozzarella cheddar feta ricotta buttermilk mascarpone whey',
  nuts: 'almond walnut pecan cashew pistachio hazelnut macadamia peanut nut praline marzipan',
  gluten: 'flour bread pasta spaghetti noodle breadcrumb panko couscous barley rye wheat tortilla bun cracker seitan soy',
  egg: 'egg mayonnaise mayo meringue', shellfish: 'shrimp prawn crab lobster scallop clam mussel oyster crayfish',
  fish: 'fish salmon tuna cod anchovy tilapia halibut trout sardine haddock worcestershire',
  soy: 'soy tofu tempeh miso edamame tamari', pork: 'pork bacon ham prosciutto pancetta chorizo salami lard',
  meat: 'beef pork chicken turkey lamb bacon ham sausage veal duck prosciutto pancetta chorizo salami steak gelatin lard',
  sesame: 'sesame tahini',
};
const AVOID_ALIAS = { nut: 'nuts', 'tree nuts': 'nuts', eggs: 'egg', lactose: 'dairy', milk: 'dairy', wheat: 'gluten', seafood: 'fish' };
// Plant products that carry an allergen's name without containing it.
const SAFE_PHRASES = {
  dairy: /\b(coconut|almond|oat|soy|rice|cashew) (milk|cream|yogurt|yoghurt)\b|\b(peanut|almond|cashew|nut|apple|cocoa) butter\b|\bdairy[- ]free [a-z]+|\bvegan [a-z]+|\bcream of tartar\b|\bbutter (beans?|lettuce)\b/g,
  gluten: /\bgluten[- ]free [a-z- ]+|\b(almond|rice|coconut|corn|chickpea|tapioca|buckwheat) flour\b|\bcorn tortillas?\b|\brice noodles?\b/g,
  nuts: /\bnut[- ]free [a-z]+/g, egg: /\bvegan [a-z]+|\begg[- ]free [a-z]+/g,
};
/** Ingredient names that clash with the household's avoid list. A text check, not an allergen guarantee. */
export function avoidHits(items, avoid) {
  const hits = [];
  for (const rule of avoid ?? []) {
    const r = rule.toLowerCase().trim();
    if (!r) continue;
    const group = AVOID_GROUPS[r] ? r : AVOID_ALIAS[r];
    const words = group ? AVOID_GROUPS[group].split(' ') : null;
    for (const item of items) {
      let text = String(item).toLowerCase();
      if (group && SAFE_PHRASES[group]) text = text.replace(SAFE_PHRASES[group], ' ');
      const w = text.replace(/[^a-z\s]/g, ' ').split(/\s+/).map(singular);
      const joined = ` ${w.join(' ')} `;
      const hit = words ? words.some((x) => w.includes(x)) : joined.includes(` ${r.split(/\s+/).map(singular).join(' ')} `);
      if (hit && !hits.some((h) => h.item === item && h.rule === rule)) hits.push({ item, rule });
    }
  }
  return hits;
}

// ---------- aisles and shelf life ----------
export const AISLES = ['Produce', 'Meat & fish', 'Dairy & eggs', 'Bakery', 'Frozen', 'Pantry', 'Spices & baking', 'Drinks', 'Other'];
const KINDS = [ // first match wins: [pattern, aisle, where it's kept, typical days it keeps]
  [/\bfrozen\b|ice cream/, 'Frozen', 'freezer', 120],
  [/\b(stock|broth|bouillon)\b|\b(tomato|curry|chili) (paste|sauce)|passata|(coconut|evaporated|condensed) milk|peanut butter|\bcanned\b|\btin(ned)?\b/, 'Pantry', 'pantry', 365],
  [/\b(powder|cumin|paprika|cinnamon|nutmeg|oregano|turmeric|peppercorn|bay lea|vanilla|baking|yeast|flour|sugar|cocoa|cornstarch|salt|black pepper|dried (basil|thyme|parsley|dill|herbs?)|red pepper flakes)\b/, 'Spices & baking', 'pantry', 365],
  [/\b(shrimp|prawn|salmon|cod|tuna steak|tilapia|halibut|trout|mussel|clam|scallop|fish(?! sauce))/, 'Meat & fish', 'fridge', 2],
  [/\bground (beef|pork|lamb|turkey|chicken)|\b(chicken|turkey|duck)\b/, 'Meat & fish', 'fridge', 2],
  [/\b(bacon|ham|prosciutto|salami|chorizo|deli)\b/, 'Meat & fish', 'fridge', 7],
  [/\b(beef|pork|lamb|steak|sausage|veal)\b/, 'Meat & fish', 'fridge', 4],
  [/\beggs?\b/, 'Dairy & eggs', 'fridge', 28],
  [/\b(parmesan|cheddar|gouda|gruyere|butter(?!nut| bean| lettuce)|margarine)\b/, 'Dairy & eggs', 'fridge', 35],
  [/\b(oat|almond|soy) milk\b|\b(milk|cream|yogh?urt|creme fraiche|buttermilk|half.and.half)\b/, 'Dairy & eggs', 'fridge', 9],
  [/\b(cheese|feta|mozzarella|ricotta|mascarpone|tofu|tempeh)\b/, 'Dairy & eggs', 'fridge', 12],
  [/\b(bread|bagel|bun|roll|baguette|loaf|pita|naan|croissant)s?\b/, 'Bakery', 'pantry', 5],
  [/\btortillas?\b/, 'Bakery', 'pantry', 14],
  [/\b(spinach|arugula|lettuce|salad|greens?|sprouts?|mushrooms?|raspberr|blackberr|strawberr|asparagus|basil|cilantro|parsley|dill|mint|chives?)\b|berries/, 'Produce', 'fridge', 5],
  [/\b(green onion|broccoli|cauliflower|zucchini|cucumber|bell pepper|green beans?|kale|chard|avocado|eggplant|peas|corn|thyme|rosemary|sage|fennel|leek|bok choy|jalape|chil[ie])/, 'Produce', 'fridge', 7],
  [/\b(tomatoe?s?|bananas?|peach|pear|plum|mango|pineapple|grapes?|melon)\b/, 'Produce', 'pantry', 6],
  [/\b(carrots?|celery|cabbage|beets?|apples?|lemons?|limes?|oranges?|ginger|radish)/, 'Produce', 'fridge', 21],
  [/\b(onions?|shallots?|garlic|potato(es)?|sweet potato(es)?|squash|pumpkin)\b/, 'Produce', 'pantry', 30],
  [/\b(juice|soda|wine|beer|coffee|tea|sparkling)\b/, 'Drinks', 'pantry', 180],
  [/\b(rice|pasta|spaghetti|penne|noodles?|beans?|lentils?|chickpeas?|oil|vinegar|sauce|honey|syrup|oats?|quinoa|couscous|nuts?|almonds?|walnuts?|jam|mustard|ketchup|mayo|tahini|cereal|crackers?|broth|olives?|capers?)\b/, 'Pantry', 'pantry', 365],
];
/** Aisle, storage place and a typical (estimated) shelf life for a food name. */
export function foodInfo(name) {
  const s = String(name).toLowerCase();
  for (const [re, aisle, location, days] of KINDS) if (re.test(s)) return { aisle, location, days };
  return { aisle: 'Other', location: 'pantry', days: null };
}
export function estimateDays(name, location) {
  const info = foodInfo(name);
  if (location === 'freezer') return 90;
  return info.days;
}

// ---------- display ----------
const FRACTIONS = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, '']];
export function formatQty(n, unit = '') {
  if (n === null || n === undefined || Number.isNaN(n)) return '';
  if (['g', 'ml', 'mg'].includes(unit)) return String(n >= 100 ? Math.round(n / 5) * 5 : n >= 10 ? Math.round(n) : +n.toFixed(1));
  if (['kg', 'l', 'dl'].includes(unit)) return String(+n.toFixed(2));
  const whole = Math.floor(n + 1e-9), rest = n - whole;
  let best = FRACTIONS[0];
  for (const f of FRACTIONS) if (Math.abs(f[0] - rest) < Math.abs(best[0] - rest)) best = f;
  if (whole === 0 && best[0] === 0) return String(+n.toFixed(2));
  if (whole > 0 && Math.abs(best[0] - rest) > 0.05) return String(+n.toFixed(1));
  const w = best[0] === 1 ? whole + 1 : whole;
  return (w ? String(w) : '') + best[1];
}

/** Restate a quantity in 'metric' or 'us' units; 'original' leaves it alone. */
export function toSystem(qty, unit, system) {
  const type = unitType(unit);
  if (qty === null || !['mass', 'volume'].includes(type)) return { qty, unit };
  const metric = ['g', 'kg', 'mg', 'ml', 'l', 'dl'].includes(unit);
  if (system === 'metric' && !metric) {
    if (['tsp', 'tbsp'].includes(unit)) return { qty, unit }; // spoons are used everywhere
    const base = qty * UNIT_DEFS[unit][1];
    if (type === 'mass') return base >= 1000 ? { qty: base / 1000, unit: 'kg' } : { qty: base, unit: 'g' };
    return base >= 1000 ? { qty: base / 1000, unit: 'l' } : { qty: base, unit: 'ml' };
  }
  if (system === 'us' && metric) {
    const base = qty * UNIT_DEFS[unit][1];
    if (type === 'mass') return base >= 453 ? { qty: base / 453.592, unit: 'lb' } : { qty: base / 28.3495, unit: 'oz' };
    if (base < 14) return { qty: base / 4.92892, unit: 'tsp' };
    return base < 58 ? { qty: base / 14.7868, unit: 'tbsp' } : { qty: base / 236.588, unit: 'cup' };
  }
  return { qty, unit };
}
const PLURAL = { cup: 'cups', pint: 'pints', quart: 'quarts', gallon: 'gallons', loaf: 'loaves', bunch: 'bunches', box: 'boxes', pinch: 'pinches', dash: 'dashes' };
export function formatAmount(qty, unit, qtyMax = null) {
  if (qty === null || qty === undefined) return '';
  const u = !unit ? '' : (qtyMax ?? qty) > 1 ? PLURAL[unit] ?? (unitType(unit).startsWith('count:') ? unit + 's' : unit) : unit;
  return `${formatQty(qty, unit)}${qtyMax ? '–' + formatQty(qtyMax, unit) : ''}${u ? ' ' + u : ''}`;
}
export function formatIngredient(ing, factor = 1, system = 'original') {
  const a = ing.qty === null || ing.qty === undefined ? { qty: null, unit: ing.unit } : toSystem(ing.qty * factor, ing.unit, system);
  const max = ing.qtyMax ? convert(ing.qtyMax * factor, ing.unit, a.unit) : null;
  return [formatAmount(a.qty, a.unit, max), ing.item].filter(Boolean).join(' ') + (ing.note ? `, ${ing.note}` : '');
}
/** Rewrite oven temperatures in step text. */
export function convertTemps(text, system) {
  if (system === 'original') return text;
  if (/°\s*F|degrees F/i.test(text) && /°\s*C|degrees C/i.test(text)) return text; // already gives both
  if (system === 'metric') return text.replace(/(\d{2,3})\s*(?:°\s*F\b|degrees F(?:ahrenheit)?\b)/gi, (_, f) => `${Math.round(((f - 32) * 5) / 9 / 5) * 5}°C`);
  return text.replace(/(\d{2,3})\s*(?:°\s*C\b|degrees C(?:elsius)?\b)/gi, (_, c) => `${Math.round(((c * 9) / 5 + 32) / 5) * 5}°F`);
}

// ---------- dates (plain YYYY-MM-DD strings) ----------
export const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
