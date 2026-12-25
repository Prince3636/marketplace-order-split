import { OrderSplitError } from './errors.js';
import { compareIds } from './math.js';

interface AllocationEntry {
  index: number;
  quotient: bigint;
  remainder: bigint;
}

/**
 * Splits an integer `total` proportionally across `weights` using the
 * Largest Remainder Method (Hamilton method) with pure BigInt arithmetic.
 *
 * Guarantees that the returned integer shares sum exactly to `total`.
 * When remainders tie, ties are broken deterministically by `tieBreakKeys`
 * ascending (locale-independent), or by array index if omitted.
 */
export function allocateLargestRemainder(
  total: number,
  weights: number[],
  tieBreakKeys?: string[],
): number[] {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new OrderSplitError(
      'INVALID_AMOUNT',
      'Allocation total must be a non-negative safe integer.',
    );
  }

  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (!Number.isSafeInteger(w) || w < 0) {
      throw new OrderSplitError(
        'INVALID_AMOUNT',
        `Allocation weight at index ${i} must be a non-negative safe integer.`,
      );
    }
  }

  if (weights.length === 0) {
    if (total === 0) return [];
    throw new OrderSplitError(
      'INVALID_AMOUNT',
      'Cannot allocate a positive total across zero recipients.',
    );
  }

  if (total === 0) {
    return weights.map(() => 0);
  }

  let weightSum = 0n;
  for (const w of weights) {
    weightSum += BigInt(w);
  }

  if (weightSum === 0n) {
    throw new OrderSplitError(
      'INVALID_AMOUNT',
      'Cannot allocate a positive total when all weights are zero.',
    );
  }

  const totalBig = BigInt(total);
  const entries: AllocationEntry[] = [];
  let quotientSum = 0n;

  for (let i = 0; i < weights.length; i++) {
    const numerator = totalBig * BigInt(weights[i]!);
    const quotient = numerator / weightSum;
    const remainder = numerator % weightSum;
    quotientSum += quotient;
    entries.push({ index: i, quotient, remainder });
  }

  const leftover = Number(totalBig - quotientSum);

  entries.sort((a, b) => {
    if (b.remainder > a.remainder) return 1;
    if (b.remainder < a.remainder) return -1;
    if (tieBreakKeys) {
      const keyA = tieBreakKeys[a.index] ?? '';
      const keyB = tieBreakKeys[b.index] ?? '';
      return compareIds(keyA, keyB);
    }
    return a.index - b.index;
  });

  const allocations = new Array<number>(weights.length);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const share = entry.quotient + (i < leftover ? 1n : 0n);
    allocations[entry.index] = Number(share);
  }

  return allocations;
}
