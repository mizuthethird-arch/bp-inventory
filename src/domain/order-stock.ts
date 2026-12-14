export interface RecipeRow {
  variant_id: string;
  stock_item_id: string;
  quantity_milli: number;
}

export interface OrderLine {
  variant_id: string;
  qty: number;
}

/** What the order takes from each stock item: the recipe of every line times its quantity. */
export function needsOf(lines: OrderLine[], recipe: RecipeRow[]): Map<string, number> {
  const needs = new Map<string, number>();
  for (const line of lines) {
    for (const row of recipe.filter((candidate) => candidate.variant_id === line.variant_id)) {
      needs.set(row.stock_item_id, (needs.get(row.stock_item_id) ?? 0) + row.quantity_milli * line.qty);
    }
  }
  return needs;
}

/** The variants of the order that use an item the whole order cannot cover. Items missing from onHand are not tracked. */
export function missingVariants(lines: OrderLine[], recipe: RecipeRow[], onHand: Map<string, number>): string[] {
  const needs = needsOf(lines, recipe);
  const short = [...needs].filter(([item, need]) => onHand.has(item) && (onHand.get(item) as number) < need);
  const shortItems = new Set(short.map(([item]) => item));
  const missing = lines
    .filter((line) => recipe.some((row) => row.variant_id === line.variant_id && shortItems.has(row.stock_item_id)))
    .map((line) => line.variant_id);
  return [...new Set(missing)];
}

const variantsOf = (recipe: RecipeRow[], itemId: string, test: (quantity: number) => boolean): string[] => [
  ...new Set(
    recipe.filter((row) => row.stock_item_id === itemId && test(row.quantity_milli)).map((row) => row.variant_id),
  ),
];

/** The variants of the item that could be made at the old level and cannot at the new one. */
export function crossedDown(recipe: RecipeRow[], itemId: string, before: number, after: number): string[] {
  return variantsOf(recipe, itemId, (quantity) => before >= quantity && after < quantity);
}

/** The variants of the item that could not be made at the old level and can at the new one. */
export function crossedUp(recipe: RecipeRow[], itemId: string, before: number, after: number): string[] {
  return variantsOf(recipe, itemId, (quantity) => before < quantity && after >= quantity);
}
