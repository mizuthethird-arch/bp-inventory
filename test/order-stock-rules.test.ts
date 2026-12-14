import { describe, expect, it } from 'vitest';
import {
  crossedDown,
  crossedUp,
  missingVariants,
  needsOf,
  type RecipeRow,
} from '../src/domain/order-stock.js';

const recipe: RecipeRow[] = [
  { variant_id: 'v1', stock_item_id: 'pulpo', quantity_milli: 250_000 },
  { variant_id: 'v1', stock_item_id: 'pimenton', quantity_milli: 5_000 },
  { variant_id: 'v2', stock_item_id: 'pulpo', quantity_milli: 100_000 },
];

describe('what an order takes from the stock', () => {
  it('adds the recipe of every line times its quantity per item', () => {
    const needs = needsOf(
      [
        { variant_id: 'v1', qty: 2 },
        { variant_id: 'v2', qty: 1 },
      ],
      recipe,
    );
    expect(Object.fromEntries(needs)).toEqual({ pulpo: 600_000, pimenton: 10_000 });
  });

  it('takes nothing for a variant without a recipe', () => {
    expect(needsOf([{ variant_id: 'v9', qty: 3 }], recipe).size).toBe(0);
  });

  it('names the variants that lack stock for the whole order', () => {
    const onHand = new Map([
      ['pulpo', 400_000],
      ['pimenton', 1_000_000],
    ]);
    const lines = [
      { variant_id: 'v1', qty: 2 },
      { variant_id: 'v2', qty: 1 },
    ];
    expect(missingVariants(lines, recipe, onHand)).toEqual(['v1', 'v2']);
    expect(missingVariants([{ variant_id: 'v2', qty: 1 }], recipe, onHand)).toEqual([]);
  });

  it('shares the stock between lines that use the same item', () => {
    const onHand = new Map([
      ['pulpo', 300_000],
      ['pimenton', 1_000_000],
    ]);
    const lines = [
      { variant_id: 'v1', qty: 1 },
      { variant_id: 'v2', qty: 1 },
    ];
    expect(missingVariants(lines, recipe, onHand)).toEqual(['v1', 'v2']);
  });

  it('ignores items that are not tracked', () => {
    expect(missingVariants([{ variant_id: 'v1', qty: 1 }], recipe, new Map([['pulpo', 250_000]]))).toEqual([]);
  });
});

describe('which dishes a change of the level turns on or off', () => {
  it('lists the variants that can no longer be made, each once', () => {
    expect(crossedDown(recipe, 'pulpo', 300_000, 150_000)).toEqual(['v1']);
    expect(crossedDown(recipe, 'pulpo', 300_000, 50_000)).toEqual(['v1', 'v2']);
    expect(crossedDown(recipe, 'pulpo', 100_000, 90_000)).toEqual(['v2']);
    expect(crossedDown(recipe, 'pulpo', 300_000, 290_000)).toEqual([]);
  });

  it('lists the variants that can be made again', () => {
    expect(crossedUp(recipe, 'pulpo', 50_000, 120_000)).toEqual(['v2']);
    expect(crossedUp(recipe, 'pulpo', 50_000, 300_000)).toEqual(['v1', 'v2']);
    expect(crossedUp(recipe, 'pulpo', 300_000, 400_000)).toEqual([]);
  });
});
