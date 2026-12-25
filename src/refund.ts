import { OrderSplitError } from './errors.js';
import { compareIds, roundHalfUpDiv } from './math.js';
import type {
  CalculateRefundInput,
  OrderTotals,
  RefundResult,
  RefundSellerDelta,
  RefundTotals,
  SellerSplit,
} from './types.js';

interface AccumulatedRefund {
  gross: number;
  discount: number;
  net: number;
  shipping: number;
  commission: number;
  payout: number;
}

function assertNonNegativeSafeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new OrderSplitError(
      'INVALID_AMOUNT',
      `${label} must be a non-negative safe integer in paise.`,
    );
  }
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function assertValidRefundId(refundId: string, label: string): void {
  if (typeof refundId !== 'string' || refundId.trim().length === 0) {
    throw new OrderSplitError(
      'INVALID_REFUND_ID',
      `${label} must be a non-empty string.`,
    );
  }
}

/**
 * Calculates a stateless partial or full refund strictly from the original
 * order split and any prior refund events.
 *
 * Uses cumulative half-up rounding against the original order totals with
 * monotonicity/balance bounds, guaranteeing:
 * - Duplicate refundId values (in previousRefunds or reused by this call)
 *   throw DUPLICATE_REFUND_ID.
 * - No delta or remaining balance is ever negative.
 * - customerRefunded === payoutReversed + commissionReversed on every step.
 * - Refunding 100% of every seller's items and shipping brings every balance
 *   to exactly 0.
 */
export function calculateRefund(input: CalculateRefundInput): RefundResult {
  assertValidRefundId(input.refundId, 'Refund refundId');

  const originalBySeller = new Map<string, SellerSplit>();
  const prevBySeller = new Map<string, AccumulatedRefund>();

  for (const seller of input.originalSplit.sellers) {
    originalBySeller.set(seller.sellerId, seller);
    prevBySeller.set(seller.sellerId, {
      gross: 0,
      discount: 0,
      net: 0,
      shipping: 0,
      commission: 0,
      payout: 0,
    });
  }

  // Validate refundId uniqueness and accumulate previousRefunds against originalSplit
  const seenRefundIds = new Set<string>();
  for (const refundEvent of input.previousRefunds ?? []) {
    assertValidRefundId(refundEvent.refundId, 'previousRefunds refundId');
    if (seenRefundIds.has(refundEvent.refundId)) {
      throw new OrderSplitError(
        'DUPLICATE_REFUND_ID',
        `Duplicate refundId in previousRefunds: ${refundEvent.refundId}`,
      );
    }
    seenRefundIds.add(refundEvent.refundId);

    for (const entry of refundEvent.delta) {
      const orig = originalBySeller.get(entry.sellerId);
      if (!orig) {
        throw new OrderSplitError(
          'UNKNOWN_SELLER',
          `Unknown sellerId in previousRefunds: ${entry.sellerId}`,
        );
      }

      assertNonNegativeSafeInt(entry.grossItemRefunded, `previousRefunds "${entry.sellerId}" grossItemRefunded`);
      assertNonNegativeSafeInt(entry.discountReversed, `previousRefunds "${entry.sellerId}" discountReversed`);
      assertNonNegativeSafeInt(entry.netItemRefunded, `previousRefunds "${entry.sellerId}" netItemRefunded`);
      assertNonNegativeSafeInt(entry.shippingRefunded, `previousRefunds "${entry.sellerId}" shippingRefunded`);
      assertNonNegativeSafeInt(entry.commissionReversed, `previousRefunds "${entry.sellerId}" commissionReversed`);
      assertNonNegativeSafeInt(entry.payoutReversed, `previousRefunds "${entry.sellerId}" payoutReversed`);
      assertNonNegativeSafeInt(entry.customerRefunded, `previousRefunds "${entry.sellerId}" customerRefunded`);

      if (entry.netItemRefunded !== entry.grossItemRefunded - entry.discountReversed) {
        throw new OrderSplitError(
          'INVALID_REFUND_HISTORY',
          `previousRefunds entry for "${entry.sellerId}" has inconsistent netItemRefunded.`,
        );
      }
      if (entry.customerRefunded !== entry.netItemRefunded + entry.shippingRefunded) {
        throw new OrderSplitError(
          'INVALID_REFUND_HISTORY',
          `previousRefunds entry for "${entry.sellerId}" has inconsistent customerRefunded.`,
        );
      }
      if (entry.payoutReversed + entry.commissionReversed !== entry.customerRefunded) {
        throw new OrderSplitError(
          'INVALID_REFUND_HISTORY',
          `previousRefunds entry for "${entry.sellerId}" violates payout + commission === customerRefunded.`,
        );
      }

      const acc = prevBySeller.get(entry.sellerId)!;
      acc.gross += entry.grossItemRefunded;
      acc.discount += entry.discountReversed;
      acc.net += entry.netItemRefunded;
      acc.shipping += entry.shippingRefunded;
      acc.commission += entry.commissionReversed;
      acc.payout += entry.payoutReversed;

      const origNetPayout = orig.netItemTotal - orig.commission;
      const accNetPayout = acc.payout - acc.shipping;

      if (
        acc.gross > orig.grossItemTotal ||
        acc.discount > orig.discountAllocated ||
        acc.net > orig.netItemTotal ||
        acc.shipping > orig.shipping ||
        acc.commission > orig.commission ||
        acc.payout > orig.payout ||
        accNetPayout > origNetPayout
      ) {
        throw new OrderSplitError(
          'INVALID_REFUND_HISTORY',
          `previousRefunds for "${entry.sellerId}" exceed the original split balances.`,
        );
      }
    }
  }

  // Reject a new refund that reuses any previous refundId
  if (seenRefundIds.has(input.refundId)) {
    throw new OrderSplitError(
      'DUPLICATE_REFUND_ID',
      `Refund refundId has already been used: ${input.refundId}`,
    );
  }

  // Validate and aggregate current refund requests per seller
  const reqGrossBySeller = new Map<string, number>();
  const reqShippingBySeller = new Map<string, number>();

  for (const req of input.refunds) {
    if (!originalBySeller.has(req.sellerId)) {
      throw new OrderSplitError(
        'UNKNOWN_SELLER',
        `Unknown sellerId in refunds: ${req.sellerId}`,
      );
    }

    const shippingAmount = req.shippingAmount ?? 0;
    assertNonNegativeSafeInt(req.grossItemAmount, `Refund "${req.sellerId}" grossItemAmount`);
    assertNonNegativeSafeInt(shippingAmount, `Refund "${req.sellerId}" shippingAmount`);

    reqGrossBySeller.set(
      req.sellerId,
      (reqGrossBySeller.get(req.sellerId) ?? 0) + req.grossItemAmount,
    );
    reqShippingBySeller.set(
      req.sellerId,
      (reqShippingBySeller.get(req.sellerId) ?? 0) + shippingAmount,
    );
  }

  const sellerIds = Array.from(originalBySeller.keys()).sort(compareIds);
  const delta: RefundSellerDelta[] = [];
  const remaining: SellerSplit[] = [];

  const deltaTotals: RefundTotals = {
    grossItemRefunded: 0,
    discountReversed: 0,
    netItemRefunded: 0,
    shippingRefunded: 0,
    platformCommissionReversed: 0,
    sellerPayoutsReversed: 0,
    customerRefunded: 0,
  };

  const remainingTotals: OrderTotals = {
    grossItemTotal: 0,
    discount: 0,
    netItemTotal: 0,
    shipping: 0,
    platformCommission: 0,
    sellerPayouts: 0,
    customerPaid: 0,
  };

  for (const sellerId of sellerIds) {
    const orig = originalBySeller.get(sellerId)!;
    const prev = prevBySeller.get(sellerId)!;
    const reqGross = reqGrossBySeller.get(sellerId) ?? 0;
    const reqShipping = reqShippingBySeller.get(sellerId) ?? 0;

    const newCumGross = prev.gross + reqGross;
    const newCumShipping = prev.shipping + reqShipping;

    if (newCumGross > orig.grossItemTotal) {
      throw new OrderSplitError(
        'REFUND_EXCEEDS_REMAINING',
        `Seller "${sellerId}" item refund (${newCumGross}) exceeds original gross (${orig.grossItemTotal}).`,
      );
    }
    if (newCumShipping > orig.shipping) {
      throw new OrderSplitError(
        'REFUND_EXCEEDS_REMAINING',
        `Seller "${sellerId}" shipping refund (${newCumShipping}) exceeds original shipping (${orig.shipping}).`,
      );
    }

    // 1. Cumulative discount target, clamped to guarantee non-negative deltas & remainders
    let targetCumDiscount: number;
    if (orig.grossItemTotal === 0 || orig.discountAllocated === 0 || newCumGross === 0) {
      targetCumDiscount = 0;
    } else if (newCumGross === orig.grossItemTotal) {
      targetCumDiscount = orig.discountAllocated;
    } else {
      const raw = Number(
        roundHalfUpDiv(
          BigInt(orig.discountAllocated) * BigInt(newCumGross),
          BigInt(orig.grossItemTotal),
        ),
      );
      const minDisc = Math.max(prev.discount, newCumGross - orig.netItemTotal);
      const maxDisc = Math.min(orig.discountAllocated, prev.discount + reqGross);
      targetCumDiscount = clamp(raw, minDisc, maxDisc);
    }

    const discountReversed = targetCumDiscount - prev.discount;
    const netItemRefunded = reqGross - discountReversed;
    const newCumNet = prev.net + netItemRefunded;

    // 2. Cumulative commission target, clamped against net item value & original net payout
    const origNetPayout = orig.netItemTotal - orig.commission;
    let targetCumComm: number;
    if (orig.netItemTotal === 0 || orig.commission === 0 || newCumNet === 0) {
      targetCumComm = 0;
    } else if (newCumNet === orig.netItemTotal) {
      targetCumComm = orig.commission;
    } else {
      const raw = Number(
        roundHalfUpDiv(
          BigInt(orig.commission) * BigInt(newCumNet),
          BigInt(orig.netItemTotal),
        ),
      );
      const minComm = Math.max(prev.commission, newCumNet - origNetPayout);
      const maxComm = Math.min(orig.commission, prev.commission + netItemRefunded);
      targetCumComm = clamp(raw, minComm, maxComm);
    }

    const commissionReversed = targetCumComm - prev.commission;
    const payoutReversed = netItemRefunded - commissionReversed + reqShipping;
    const customerRefunded = netItemRefunded + reqShipping;

    if (reqGross > 0 || reqShipping > 0) {
      delta.push({
        sellerId,
        grossItemRefunded: reqGross,
        discountReversed,
        netItemRefunded,
        shippingRefunded: reqShipping,
        commissionReversed,
        payoutReversed,
        customerRefunded,
      });

      deltaTotals.grossItemRefunded += reqGross;
      deltaTotals.discountReversed += discountReversed;
      deltaTotals.netItemRefunded += netItemRefunded;
      deltaTotals.shippingRefunded += reqShipping;
      deltaTotals.platformCommissionReversed += commissionReversed;
      deltaTotals.sellerPayoutsReversed += payoutReversed;
      deltaTotals.customerRefunded += customerRefunded;
    }

    const remGross = orig.grossItemTotal - newCumGross;
    const remDiscount = orig.discountAllocated - targetCumDiscount;
    const remNet = orig.netItemTotal - newCumNet;
    const remShipping = orig.shipping - newCumShipping;
    const remComm = orig.commission - targetCumComm;
    const remPayout = remNet - remComm + remShipping;
    const remCustomerPaid = remNet + remShipping;

    remaining.push({
      sellerId,
      commissionBps: orig.commissionBps,
      grossItemTotal: remGross,
      discountAllocated: remDiscount,
      netItemTotal: remNet,
      shipping: remShipping,
      commission: remComm,
      payout: remPayout,
      customerPaid: remCustomerPaid,
    });

    remainingTotals.grossItemTotal += remGross;
    remainingTotals.discount += remDiscount;
    remainingTotals.netItemTotal += remNet;
    remainingTotals.shipping += remShipping;
    remainingTotals.platformCommission += remComm;
    remainingTotals.sellerPayouts += remPayout;
    remainingTotals.customerPaid += remCustomerPaid;
  }

  return {
    refundId: input.refundId,
    delta,
    deltaTotals,
    remaining,
    remainingTotals,
  };
}
