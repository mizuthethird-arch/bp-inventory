import { withTransaction, type DbPool } from '@barpraza/service-kit';
import { keepProductName } from '../infrastructure/product-names.repository.js';
import {
  listRecipeLines,
  replaceRecipeLines,
  type RecipeLine,
  type RecipeLineInput,
} from '../infrastructure/recipes.repository.js';
import { readStockItem } from '../infrastructure/stock-items.repository.js';
import { audit, outboxOf, type Actor } from './actor.js';

export interface Recipe {
  product_id: string;
  lines: RecipeLine[];
}

export interface RecipeInput {
  product_name: string;
  lines: RecipeLineInput[];
}

export interface RecipesService {
  read(venueId: string, productId: string): Promise<Recipe>;
  replace(actor: Actor, productId: string, input: RecipeInput): Promise<Recipe | { invalid: 'unknown_item' }>;
}

/** The stock each sale of a dish variant takes. Every change is audited. */
export function createRecipesService(deps: { pool: DbPool }): RecipesService {
  const { pool } = deps;

  return {
    async read(venueId, productId) {
      return { product_id: productId, lines: await listRecipeLines(pool, venueId, productId) };
    },

    replace(actor, productId, input) {
      return withTransaction(pool, async (tx) => {
        for (const line of input.lines) {
          const item = await readStockItem(tx, actor.venueId, line.stock_item_id);
          if (item === null || item.archived_at !== null) return { invalid: 'unknown_item' } as const;
        }
        const before = await listRecipeLines(tx, actor.venueId, productId);
        await replaceRecipeLines(tx, actor.venueId, productId, input.lines);
        await keepProductName(tx, actor.venueId, productId, input.product_name);
        const after = await listRecipeLines(tx, actor.venueId, productId);
        await audit(tx, actor, {
          action: 'inventory.recipe_replaced',
          entity: 'product',
          entityId: productId,
          data: { before: JSON.stringify(before), after: JSON.stringify(after) },
        });
        await outboxOf(actor.venueId).enqueue(tx, 'recipe.updated', { product_id: productId });
        return { product_id: productId, lines: after };
      });
    },
  };
}
