import type { BasisPoints, Paise } from './types.js';

const BPS_DENOMINATOR = 10_000n;
const HALF_BPS = 5_000n;

/**
 * Locale-independent ascending string comparator (UTF-16 code-unit order).
 * Guarantees identical ordering across all OS locales and Node versions.
 */
export function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Computes exact half-up integer division for non-negative BigInt values
 * (works accurately for both even and odd positive denominators).
 */
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/**
 * Computes half-up commission in paise using pure BigInt integer arithmetic.
 * Never uses floating-point division.
 */
export function calculateCommission(netItemTotal: Paise, commissionBps: BasisPoints): Paise {
  const numerator = BigInt(netItemTotal) * BigInt(commissionBps) + HALF_BPS;
  return Number(numerator / BPS_DENOMINATOR);
}
