export type EnteredKind = 'in' | 'waste' | 'count';

export type MovementKind = EnteredKind | 'sale' | 'return';

/** The kinds staff can enter; sale and return are written by orders. */
export const ENTERED_KINDS: readonly EnteredKind[] = ['in', 'waste', 'count'];

export const MOVEMENT_KINDS: readonly MovementKind[] = [...ENTERED_KINDS, 'sale', 'return'];

/** The change of the level: in adds, waste takes away, count sets the level to the counted quantity. */
export function deltaOf(kind: EnteredKind, quantityMilli: number, onHandMilli: number): number {
  if (kind === 'in') return quantityMilli;
  if (kind === 'waste') return -quantityMilli;
  return quantityMilli - onHandMilli;
}

/** True only for the movement that takes the level from the minimum or above to under it; an item without a minimum is never low. */
export function droppedBelowMin(beforeMilli: number, afterMilli: number, minLevelMilli: number): boolean {
  return minLevelMilli > 0 && beforeMilli >= minLevelMilli && afterMilli < minLevelMilli;
}

/** The instant a calendar day starts in Europe/Madrid, for a date written as YYYY-MM-DD. */
export function madridDayStart(date: string): Date {
  const utcMidnight = new Date(`${date}T00:00:00Z`);
  const offset = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Madrid', timeZoneName: 'longOffset' })
    .formatToParts(utcMidnight)
    .find((part) => part.type === 'timeZoneName')?.value;
  const [hours, minutes] = String(offset).slice(3).split(':').map(Number);
  return new Date(utcMidnight.getTime() - (Number(hours) * 60 + Math.sign(Number(hours)) * Number(minutes)) * 60_000);
}
