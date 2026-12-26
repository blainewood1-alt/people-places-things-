import * as db from './db.js';
import * as ai from './ai.js';
import { UserError } from './errors.js';
import { matches, convert, daysBetween, addDays, avoidHits, ingredientKey, isDate, foodInfo, formatAmount } from '../shared/ingredients.js';
import { canCookWith } from '../shared/cookware.js';

const isStaple = (name, staples) => staples.some((s) => ingredientKey(s) === ingredientKey(name)) || /^(salt and (black )?pepper|(kosher |sea )?salt|water|ice)$/i.test(name.trim());
/** How much it matters to use something with this many days left. */
const urgency = (days) => (days === null ? 0.3 : days < 0 ? 0 : days <= 1 ? 6 : days <= 3 ? 4 : days <= 7 ? 2 : 0.5);
const withDays = (pantry, date) => pantry.map((p) => ({ ...p, days: p.expires ? daysBetween(date, p.expires) : null }));

/** What a recipe needs against what's in the kitchen. Food past its date doesn't count as on hand. */
export function matchRecipe(recipe, pantry, staples) {
  const missing = [], have = [], uses = [];
  const have_ = [];
  recipe.ingredients.forEach((ing, index) => {
    if (isStaple(ing.item, staples)) { have.push(index); return; }
    const p = pantry.find((x) => (x.days === null || x.days >= 0) && matches(ing.item, x.name)); // pantry is sorted soonest first
    if (p) { have.push(index); have_.push(index); if (!uses.some((u) => u.id === p.id)) uses.push({ id: p.id, name: p.name, days: p.days }); } else missing.push(index);
  });
  const total = have.length + missing.length;
  const score = total ? (have.length / total) * 5 + uses.reduce((s, u) => s + urgency(u.days), 0) : 0;
  return { have, missing, total, uses, score: have_.length ? score : 0 };
}
export function matchAll(recipes = db.listRecipes(), date = db.today()) {
  const { staples } = db.getSettings(), pantry = withDays(db.listPantry(), date);
  return Object.fromEntries(recipes.map((r) => [r.id, matchRecipe(r, pantry, staples)]));
}
/** Recipes that best use up what's on hand, soonest-to-expire first. */
export function useFirst(limit = 10) {
  const s = db.getSettings(), recipes = db.listRecipes(), m = matchAll(recipes);
  return recipes.filter((r) => m[r.id].score > 0 && canCookWith(r, s.cookware) && !avoidHits(r.ingredients.map((i) => i.item), s.avoid).length)
    .map((r) => ({ recipe: r, match: m[r.id] })).sort((a, b) => b.match.score - a.match.score).slice(0, limit);
}

/** Take a recipe's ingredients out of a working copy of the pantry. */
function consume(recipe, pantry, factor) {
  for (const ing of recipe.ingredients) {
    const p = pantry.find((x) => !x.gone && (x.days === null || x.days >= 0) && matches(ing.item, x.name));
    if (!p) continue;
    const used = p.qty !== null && ing.qty !== null ? convert(ing.qty * factor, ing.unit, p.unit) : null;
    if (used === null) { if (foodInfo(p.name).days < 60) p.gone = true; } else { p.qty -= used; if (p.qty <= 0.01) p.gone = true; }
  }
}

function planWithoutAi({ slots, servings, mode, settings, recipes }) {
  const pantry = db.listPantry(), used = new Map(), meals = [];
  const mealFit = (r, meal) => {
    const c = `${r.course} ${r.tags.join(' ')}`.toLowerCase();
    const light = /breakfast|brunch|dessert|snack|cookie|cake|drink|side/.test(c);
    return meal === 'breakfast' ? /breakfast|brunch/.test(c) : meal === 'snack' ? /snack|dessert|cookie|appetizer/.test(c) : !light;
  };
  for (const slot of slots) {
    const stock = withDays(pantry, slot.date).filter((p) => !p.gone);
    const pick = recipes.map((r) => {
      const m = matchRecipe(r, stock, settings.staples);
      return { r, m, times: used.get(r.id) ?? 0, score: mode === 'pantry' ? m.score : m.score * 0.3 + r.rating + (r.favorite ? 1.5 : 0) };
    }).filter((x) => mealFit(x.r, slot.meal)).sort((a, b) => a.times - b.times || b.score - a.score)[0]; // repeat a dish only once the others are used
    if (!pick) { meals.push({ ...slot, recipe_id: '', reason: 'No saved recipe fits this meal.' }); continue; }
    used.set(pick.r.id, (used.get(pick.r.id) ?? 0) + 1);
    const soon = pick.m.uses.filter((u) => u.days !== null && u.days <= 7);
    consume(pick.r, stock, servings / (pick.r.servings || servings));
    for (const p of stock) { const o = pantry.find((x) => x.id === p.id); o.qty = p.qty; o.gone = p.gone; }
    meals.push({ ...slot, recipe_id: pick.r.id, reason: soon.length ? `Uses ${soon.slice(0, 3).map((u) => `${u.name} (${u.days === 0 ? 'last day' : u.days + (u.days === 1 ? ' day left' : ' days left')})`).join(', ')}.`
      : pick.m.uses.length ? `You have ${pick.m.have.length} of ${pick.m.total} ingredients.` : 'Adds variety.' });
  }
  return { meals, note: '' };
}

/** Draft a plan. Nothing is saved until the person accepts it. */
export async function proposePlan({ slots, servings, mode = 'pantry', allowNew = false, wishes = '' }) {
  slots = (slots ?? []).filter((s) => isDate(s.date) && db.MEALS.includes(s.meal)).sort((a, b) => (a.date + db.MEALS.indexOf(a.meal)).localeCompare(b.date + db.MEALS.indexOf(b.meal)));
  if (!slots.length) throw new UserError('Choose at least one meal to plan.');
  if (slots.length > 42) throw new UserError('Plan up to two weeks at a time.');
  const settings = db.getSettings(), date = db.today();
  servings = Math.min(50, Math.max(1, Number(servings) || settings.servings));
  const all = db.listRecipes();
  const recipes = all.filter((r) => r.ingredients.length && canCookWith(r, settings.cookware) && !avoidHits(r.ingredients.map((i) => i.item), settings.avoid).length);
  if (!recipes.length && !(allowNew && ai.aiReady())) throw new UserError(all.length ? 'None of your saved recipes fit your avoid list and cookware.' : 'Save a few recipes first, then plan from them.');
  const pantry = withDays(db.listPantry(), date);
  let draft, usedAi = false, problem = '';
  if (ai.aiReady()) {
    try {
      draft = await ai.planMeals({ slots, servings, mode, allowNew, wishes, settings,
        recipes: recipes.map((r) => ({ id: r.id, title: r.title, servings: r.servings, minutes: r.totalMin || undefined, course: r.course || undefined, tags: r.tags, cookware: r.cookware, rating: r.rating || undefined, last_cooked: r.cooked.at(-1), ingredients: r.ingredients.map((i) => [formatAmount(i.qty, i.unit), i.item].filter(Boolean).join(' ')) })),
        pantry: pantry.filter((p) => p.days === null || p.days >= 0).map((p) => ({ name: p.name, amount: formatAmount(p.qty, p.unit) || undefined, where: p.location, days_left: p.days, use_by: p.expires, date_is_estimate: p.estimated || undefined })),
        past: pantry.filter((p) => p.days !== null && p.days < 0).map((p) => p.name) });
      usedAi = true;
    } catch (e) { if (!recipes.length || !(e instanceof UserError)) throw e; problem = `${e.message} This plan was made without AI.`; }
  }
  draft ??= planWithoutAi({ slots, servings, mode, settings, recipes });

  // Trust nothing about the draft that can be checked here.
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const meals = slots.map((s) => {
    const m = draft.meals.find((x) => x.date === s.date && x.meal === s.meal);
    let recipe = m && byId.get(m.recipe_id), isNew = false;
    if (m && !recipe && allowNew && m.new_recipe) { recipe = db.cleanRecipe({ ...m.new_recipe, source: { name: 'Written by AI', kind: 'ai' }, review: [...m.new_recipe.review, 'Written by AI and not tested. Read it through before you cook.'] }); isNew = true; }
    if (recipe && avoidHits(recipe.ingredients.map((i) => i.item), settings.avoid).length) recipe = null;
    if (!recipe) return { ...s, title: '', reason: m?.reason || 'Nothing suitable found.' };
    const match = matchRecipe(recipe, withDays(db.listPantry(), s.date), settings.staples);
    return { ...s, servings, recipe_id: isNew ? null : recipe.id, new_recipe: isNew ? recipe : null, title: recipe.title, reason: m.reason,
      have: match.have.length, total: match.total, uses: match.uses.map((u) => ({ id: u.id, name: u.name, expires: db.getPantry(u.id)?.expires })) };
  });
  const planned = new Set(meals.flatMap((m) => (m.uses ?? []).map((u) => u.id)));
  const unused = pantry.filter((p) => p.days !== null && p.days >= 0 && p.days <= 7 && !planned.has(p.id)).map((p) => ({ name: p.name, days: p.days }));
  return { meals, note: [problem, draft.note].filter(Boolean).join(' '), unused, usedAi };
}
export function acceptPlan(meals, { replace = true, source = 'ai' } = {}) {
  return db.transaction(() => {
    if (replace) db.clearPlanSlots(meals.map((m) => ({ date: String(m.date), meal: String(m.meal) })));
    return meals.map((m) => db.addPlan({ ...m, recipe_id: m.recipe_id || (m.new_recipe ? db.addRecipe(m.new_recipe).id : null), note: m.reason ?? m.note, source }));
  });
}

/** Rebuild the "from the plan" part of the grocery list, less what's on hand or already in the basket. */
export function groceryFromPlan(from, to) {
  if (!isDate(from) || !isDate(to) || to < from) throw new UserError('Choose a valid date range.');
  return db.transaction(() => {
    const { staples } = db.getSettings(), date = db.today();
    db.clearGrocery('plan');
    // Things already ticked or added by hand count towards what's needed.
    const stock = [...withDays(db.listPantry(), date).filter((p) => p.days === null || p.days >= 0), ...db.listGrocery().map((g) => ({ ...g, expires: null, onList: true }))];
    const need = new Map(); const skipped = new Set(); let count = 0;
    for (const meal of db.listPlan(from, to)) {
      const r = !meal.cooked && meal.recipe_id && db.getRecipe(meal.recipe_id);
      if (!r) continue;
      count++;
      const factor = meal.servings && r.servings ? meal.servings / r.servings : 1;
      for (const ing of r.ingredients) {
        if (isStaple(ing.item, staples)) { skipped.add(ing.item); continue; }
        let qty = ing.qty === null ? null : (ing.qtyMax ?? ing.qty) * factor, note = '';
        let covered = false;
        for (const p of stock) {
          if (p.gone || !matches(ing.item, p.name) || (p.expires && p.expires < meal.date)) continue;
          const avail = p.qty === null || qty === null ? null : convert(p.qty, p.unit, ing.unit);
          if (avail === null) {
            // Amounts can't be compared, so keep it on the list and say so, unless none was asked for.
            if (qty === null || p.onList) { covered = true; break; }
            note = `You have ${formatAmount(p.qty, p.unit) || 'some'}. Check if it's enough`;
          } else if (avail >= qty - 0.01) { p.qty -= convert(qty, ing.unit, p.unit); covered = true; break; } else { qty -= avail; p.gone = true; }
        }
        if (covered) continue;
        const key = ingredientKey(ing.item);
        const list = need.get(key) ?? need.set(key, []).get(key);
        const same = list.find((x) => (qty === null || x.qty === null ? true : convert(qty, ing.unit, x.unit) !== null));
        if (!same) list.push({ name: ing.item, qty, unit: ing.unit, note, titles: new Set([r.title]) });
        else {
          same.titles.add(r.title); same.note ||= note;
          if (qty !== null) { if (same.qty === null) { same.qty = qty; same.unit = ing.unit; } else same.qty += convert(qty, ing.unit, same.unit); }
        }
      }
    }
    for (const list of need.values()) for (const n of list) db.addGrocery({ name: n.name, qty: n.qty && +n.qty.toFixed(3), unit: n.unit, note: [n.note, [...n.titles].slice(0, 3).join(', ')].filter(Boolean).join(' · '), source: 'plan' });
    return { meals: count, items: db.listGrocery().filter((g) => g.source === 'plan' && !g.checked).length, skipped: [...skipped] };
  });
}

/** What cooking a recipe would take out of the kitchen, for the cook to confirm. */
export function usageFor(recipe, servings) {
  const pantry = withDays(db.listPantry(), db.today()), { staples } = db.getSettings(), out = [];
  const factor = servings && recipe.servings ? servings / recipe.servings : 1;
  for (const ing of recipe.ingredients) {
    if (isStaple(ing.item, staples)) continue;
    const p = pantry.find((x) => matches(ing.item, x.name) && !out.some((o) => o.id === x.id && o.left === 0)) ;
    if (!p) continue;
    const prev = out.find((o) => o.id === p.id);
    const used = p.qty !== null && ing.qty !== null ? convert(ing.qty * factor, ing.unit, p.unit) : null;
    if (prev) { if (used !== null && prev.left !== null) prev.left = Math.max(0, +(prev.left - used).toFixed(3)); continue; }
    out.push({ id: p.id, name: p.name, qty: p.qty, unit: p.unit, left: used === null ? null : Math.max(0, +(p.qty - used).toFixed(3)) });
  }
  return out;
}
export function markCooked(id, { updates = [], plan_id, date } = {}) {
  return db.transaction(() => {
    const r = db.mustGetRecipe(id);
    for (const u of updates) { if (!db.getPantry(u.id)) continue; if (u.left === 0) db.deletePantry(u.id); else if (typeof u.left === 'number') db.updatePantry(u.id, { qty: u.left }); }
    if (plan_id && db.getPlan(plan_id)) db.updatePlan(plan_id, { cooked: true });
    return db.updateRecipe(id, { cooked: [...r.cooked, isDate(date) ? date : db.today()] });
  });
}
/** Move ticked groceries into the kitchen with an estimated use-by date. */
export function putAway() {
  return db.transaction(() => {
    const bought = db.listGrocery().filter((g) => g.checked), t = db.today();
    for (const g of bought) {
      const info = foodInfo(g.name);
      if (info.aisle !== 'Other' || g.source === 'plan') db.addPantry({ name: g.name, qty: g.qty, unit: g.unit, ...(info.days ? { expires: addDays(t, info.days), estimated: true } : {}) });
    }
    db.clearGrocery('checked');
    return { moved: bought.length };
  });
}
