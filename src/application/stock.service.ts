import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { canChangeUnit, type StockUnit } from '../domain/stock-item.js';
import { isDuplicate, repeats } from '../infrastructure/db.js';
import {
  findByBarcode,
  insertStockItem,
  listStockItems,
  readStockItem,
  updateStockItem,
  type Portion,
  type StockItem,
  type StockItemData,
} from '../infrastructure/stock-items.repository.js';
import { hasMovements } from '../infrastructure/stock-movements.repository.js';
import { readPortions } from '../infrastructure/recipes.repository.js';
import { readSupplier } from '../infrastructure/suppliers.repository.js';
import { audit, type Actor } from './actor.js';

export interface NewStockItem {
  name: string;
  unit: StockUnit;
  min_level_milli: number;
  tracking: boolean;
  supplier_id: string | null;
}

export interface StockItemChange {
  name?: string | undefined;
  unit?: StockUnit | undefined;
  min_level_milli?: number | undefined;
  tracking?: boolean | undefined;
  supplier_id?: string | null | undefined;
  barcode?: string | null | undefined;
  archived?: boolean | undefined;
}

export type Refusal = { conflict: 'duplicate_name' | 'duplicate_barcode' | 'unit_locked' } | { invalid: string };

export interface StockService {
  list(venueId: string): Promise<StockItem[]>;
  /** The item of a scanned barcode, or null when no item in use has it. */
  find(venueId: string, barcode: string): Promise<StockItem | null>;
  create(actor: Actor, input: NewStockItem): Promise<StockItem | Refusal>;
  change(actor: Actor, id: string, input: StockItemChange): Promise<StockItem | Refusal | null>;
}

const duplicate: Refusal = { conflict: 'duplicate_name' };
const unknownSupplier: Refusal = { invalid: 'supplier_id is not a supplier of the venue' };

async function supplierExists(tx: PoolConnection, venueId: string, id: string | null | undefined): Promise<boolean> {
  return id == null || (await readSupplier(tx, venueId, id)) !== null;
}

/** Writes the change, turning a name or a barcode already in use into a refusal. */
async function saveOrRefuse(write: () => Promise<void>): Promise<Refusal | null> {
  try {
    await write();
    return null;
  } catch (error) {
    if (repeats(error, 'uq_stock_items_barcode')) return { conflict: 'duplicate_barcode' };
    if (isDuplicate(error)) return duplicate;
    throw error;
  }
}

function withDishes(item: StockItem, all: Map<string, Portion[]>): StockItem {
  const portions = all.get(item.id) ?? [];
  return { ...item, portions, used_in: portions.map((portion) => portion.dish) };
}

/** The stock items of the venue. Quantities are whole thousandths of the unit; every write is audited. */
export function createStockService(deps: { pool: DbPool }): StockService {
  const { pool } = deps;

  return {
    async list(venueId) {
      const items = await listStockItems(pool, venueId);
      const portions = await readPortions(pool, venueId);
      return items.map((item) => withDishes(item, portions));
    },

    async find(venueId, barcode) {
      const item = await findByBarcode(pool, venueId, barcode);
      if (item === null) return null;
      return withDishes(item, await readPortions(pool, venueId));
    },

    create(actor, input) {
      return withTransaction(pool, async (tx) => {
        if (!(await supplierExists(tx, actor.venueId, input.supplier_id))) return unknownSupplier;
        const id = randomUUID();
        const data: StockItemData = { ...input, barcode: null, archived_at: null };
        const refused = await saveOrRefuse(() => insertStockItem(tx, actor.venueId, id, data));
        if (refused !== null) return refused;
        const after = (await readStockItem(tx, actor.venueId, id)) as StockItem;
        await audit(tx, actor, {
          action: 'inventory.item_created',
          entity: 'stock_item',
          entityId: id,
          data: { after: JSON.stringify(after) },
        });
        return after;
      });
    },

    change(actor, id, input) {
      return withTransaction(pool, async (tx) => {
        const before = await readStockItem(tx, actor.venueId, id, true);
        if (before === null) return null;
        if (
          input.unit !== undefined &&
          input.unit !== before.unit &&
          !canChangeUnit(before.on_hand_milli, await hasMovements(tx, id))
        ) {
          return { conflict: 'unit_locked' } as const;
        }
        if (!(await supplierExists(tx, actor.venueId, input.supplier_id))) return unknownSupplier;
        const data = merge(before, input);
        const refused = await saveOrRefuse(() => updateStockItem(tx, actor.venueId, id, data));
        if (refused !== null) return refused;
        const after = (await readStockItem(tx, actor.venueId, id)) as StockItem;
        await audit(tx, actor, {
          action: 'inventory.item_changed',
          entity: 'stock_item',
          entityId: id,
          data: { before: JSON.stringify(before), after: JSON.stringify(after) },
        });
        return after;
      });
    },
  };
}

function merge(before: StockItem, input: StockItemChange): StockItemData {
  const wasArchived = before.archived_at === null ? null : new Date(before.archived_at);
  let archivedAt = wasArchived;
  if (input.archived === true) archivedAt = wasArchived ?? new Date();
  if (input.archived === false) archivedAt = null;
  return {
    name: input.name ?? before.name,
    unit: input.unit ?? before.unit,
    min_level_milli: input.min_level_milli ?? before.min_level_milli,
    tracking: input.tracking ?? before.tracking,
    supplier_id: input.supplier_id === undefined ? before.supplier_id : input.supplier_id,
    barcode: input.barcode === undefined ? before.barcode : input.barcode,
    archived_at: archivedAt,
  };
}
