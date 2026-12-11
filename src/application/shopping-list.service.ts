import type { DbPool } from '@barpraza/service-kit';
import type { OpsClient } from '../infrastructure/ops-client.js';
import {
  listShoppingLines,
  saveShoppingLine,
  type ShoppingListLine,
  type ShoppingListLinePatch,
} from '../infrastructure/shopping-list.repository.js';

export interface SharedLine {
  name: string;
  unit: ShoppingListLine['unit'];
  quantity_milli: number;
  bought: boolean;
  supplier_name: string | null;
}

export interface ShoppingListService {
  list(venueId: string): Promise<ShoppingListLine[]>;
  change(venueId: string, stockItemId: string, patch: ShoppingListLinePatch): Promise<ShoppingListLine | null>;
  share(venueId: string, cookie: string): Promise<{ token: string; expires_at: string } | 'failed'>;
  readShared(token: string): Promise<SharedLine[] | 'not_found' | 'expired' | 'failed'>;
}

/** The shopping list built from items under their minimum, with saved ticks and read-only share links. */
export function createShoppingListService(deps: { pool: DbPool; ops: OpsClient }): ShoppingListService {
  const { pool, ops } = deps;

  return {
    list(venueId) {
      return listShoppingLines(pool, venueId);
    },

    async change(venueId, stockItemId, patch) {
      const onList = (await listShoppingLines(pool, venueId)).some((line) => line.stock_item_id === stockItemId);
      if (!onList) return null;
      await saveShoppingLine(pool, venueId, stockItemId, patch);
      const lines = await listShoppingLines(pool, venueId);
      return lines.find((line) => line.stock_item_id === stockItemId) ?? null;
    },

    async share(venueId, cookie) {
      try {
        return await ops.createShoppingListLink(venueId, cookie);
      } catch {
        return 'failed';
      }
    },

    async readShared(token) {
      let found;
      try {
        found = await ops.readShareLink(token);
      } catch {
        return 'failed';
      }
      if (found === 'not_found' || found === 'expired') return found;
      if (found.kind !== 'shopping_list') return 'not_found';
      const lines = await listShoppingLines(pool, found.ref_id);
      return lines.map((line) => ({
        name: line.name,
        unit: line.unit,
        quantity_milli: line.quantity_milli,
        bought: line.bought,
        supplier_name: line.supplier_name,
      }));
    },
  };
}
