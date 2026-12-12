export type StockUnit = 'g' | 'ml' | 'unit';

export const STOCK_UNITS: readonly StockUnit[] = ['g', 'ml', 'unit'];

/** The largest minimum an item can have: a million units, in thousandths. */
export const MAX_MILLI = 1_000_000_000;

/** True when the quantity on hand is under the item's minimum. */
export function isBelowMin(onHandMilli: number, minLevelMilli: number): boolean {
  return onHandMilli < minLevelMilli;
}

/** The unit can change only while nothing is on hand and no movement exists, so no quantity is read in the wrong unit. */
export function canChangeUnit(onHandMilli: number, hasMovements: boolean): boolean {
  return onHandMilli === 0 && !hasMovements;
}
