// The pans and appliances a recipe can be cooked in.
export const COOKWARE = [
  { id: 'dutch-oven', name: 'Dutch oven', re: /dutch oven|cocotte|le creuset|heavy[- ]bottomed (casserole|pot)|casserole pot/i,
    tip: 'Holds heat, so brown on medium rather than high and lower the heat sooner. With the lid on very little evaporates: use a bit less liquid or finish uncovered.' },
  { id: 'skillet', name: 'Skillet', re: /skillet|frying pan|fry(ing)?-pan|saut[eé] pan|non-?stick pan/i,
    tip: 'Wide and shallow, so liquid cooks off fast. Work in batches to avoid crowding, keep extra stock nearby, and cover with a lid or foil to braise.' },
  { id: 'saucepan', name: 'Saucepan', re: /saucepan|sauce pan|small pot|medium pot/i, tip: 'Less surface for browning. Brown in small batches and stir more often to stop the base catching.' },
  { id: 'stockpot', name: 'Stockpot', re: /stock ?pot|large pot|soup pot|big pot/i, tip: 'Thinner sides lose heat faster than a Dutch oven. Keep the simmer gentle and stir the bottom regularly.' },
  { id: 'sheet-pan', name: 'Sheet pan', re: /sheet ?pan|baking sheet|baking tray|rimmed sheet|cookie sheet/i, tip: 'Dry heat with lots of evaporation. Spread in one layer, cut pieces evenly and add any sauce near the end.' },
  { id: 'baking-dish', name: 'Baking dish', re: /baking dish|casserole dish|9 ?[x×] ?13|gratin dish|roasting (pan|tin)/i, tip: 'Brown anything that needs it in another pan first. Cover with foil to hold moisture, then uncover to finish.' },
  { id: 'wok', name: 'Wok', re: /\bwok\b/i, tip: 'Use high heat and small batches, and have everything cut and measured before you start.' },
  { id: 'slow-cooker', name: 'Slow cooker', re: /slow[- ]cooker|crock ?-?pot/i, tip: 'Use about a third less liquid, brown meat first in a pan, and add dairy, pasta and greens near the end.' },
  { id: 'pressure-cooker', name: 'Pressure cooker', re: /pressure cooker|instant ?pot|multi-?cooker/i, tip: 'Always keep the minimum liquid your cooker needs, scrape up browned bits before sealing, and thicken after the pressure is released.' },
  { id: 'air-fryer', name: 'Air fryer', re: /air[- ]?fryer/i, tip: 'Go about 25°F (15°C) lower than the oven and check early. One layer at a time, and avoid wet batters.' },
  { id: 'grill', name: 'Grill', re: /\bgrill\b(?!ed)|barbecue|\bbbq\b(?! sauce)|griddle/i, tip: 'Set up a hot side and a cooler side: sear over the heat, then finish away from it.' },
];
export const cookwareName = (id) => COOKWARE.find((c) => c.id === id)?.name ?? id;
export const isCookware = (id) => COOKWARE.some((c) => c.id === id);
/** Stable key for a chosen combination. */
export const cookwareKey = (ids) => COOKWARE.map((c) => c.id).filter((id) => ids.includes(id)).join('+');
export function detectCookware(recipe) {
  const text = [recipe.title, recipe.description, ...(recipe.steps ?? []), recipe.notes].filter(Boolean).join('\n');
  return COOKWARE.filter((c) => c.re.test(text)).map((c) => c.id);
}
// Pans that do each other's job without changing the method.
const STANDS_IN = { stockpot: ['dutch-oven'], saucepan: ['dutch-oven', 'stockpot'], wok: ['skillet'], 'dutch-oven': ['stockpot'] };
/** Can this recipe be made with what the household owns? Unknown cookware never rules a recipe out. */
export function canCookWith(recipe, owned) {
  if (!owned?.length || !recipe.cookware?.length) return true;
  const has = (c) => owned.includes(c) || (STANDS_IN[c] ?? []).some((x) => owned.includes(x));
  return recipe.cookware.every(has) || (recipe.versions ?? []).some((v) => v.cookware.every(has));
}
