import { describe, expect, it } from 'vitest';
import { deltaOf, droppedBelowMin, madridDayStart } from '../src/domain/stock-movement.js';

describe('stock movement rules', () => {
  it('turns a kind and a quantity into a change of the level', () => {
    expect(deltaOf('in', 500, 100)).toBe(500);
    expect(deltaOf('waste', 500, 100)).toBe(-500);
    expect(deltaOf('count', 40, 100)).toBe(-60);
    expect(deltaOf('count', 100, -20)).toBe(120);
  });

  it('sees only the movement that crosses under the minimum', () => {
    expect(droppedBelowMin(2000, 1999, 2000)).toBe(true);
    expect(droppedBelowMin(1999, 1000, 2000)).toBe(false);
    expect(droppedBelowMin(2000, 2000, 2000)).toBe(false);
    expect(droppedBelowMin(0, -1, 0)).toBe(false);
  });

  it('finds Madrid midnight in winter and summer', () => {
    expect(madridDayStart('2026-12-10').toISOString()).toBe('2026-12-09T23:00:00.000Z');
    expect(madridDayStart('2026-07-01').toISOString()).toBe('2026-06-30T22:00:00.000Z');
  });
});
