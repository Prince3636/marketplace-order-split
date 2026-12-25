import { OrderSplitError } from './errors.js';
import { calculateCommission, compareIds } from './math.js';
import type {
  ItemSplit,
  OrderSplitResult,
  SellerSplit,
  SplitOrderInput,
} from './types.js';

/**
 * Splits a multi-seller marketplace order (Phase 1: items + per-seller commission).
 *
 * Commission is calculated once per seller on the seller's net item total using
 * half-up integer rounding in basis points (1000 = 10%).
 */
export function splitOrder(input: SplitOrderInput): OrderSplitResult {
  if (input.items.length === 0) {
    throw new OrderSplitError('EMPTY_ITEMS', 'Order must contain at least one item.');
  }

  const seenItemIds = new Set<string>();
  const grossBySeller = new Map<string, number>();

  const itemSplits: ItemSplit[] = [];
  for (const item of input.items) {
    if (seenItemIds.has(item.itemId)) {
      throw new OrderSplitError('DUPLICATE_ITEM_ID', `Duplicate itemId: ${item.itemId}`);
    }
    seenItemIds.add(item.itemId);

    if (!Number.isSafeInteger(item.amount) || item.amount < 0) {
      throw new OrderSplitError(
        'INVALID_AMOUNT',
        `Item "${item.itemId}" amount must be a non-negative safe integer in paise.`,
      );
    }

    const sellerConfig = input.sellers[item.sellerId];
    if (!sellerConfig) {
      throw new OrderSplitError(
        'MISSING_SELLER_CONFIG',
        `Missing seller configuration for sellerId: ${item.sellerId}`,
      );
    }

    if (
      !Number.isSafeInteger(sellerConfig.commissionBps) ||
      sellerConfig.commissionBps < 0 ||
      sellerConfig.commissionBps > 10_000
    ) {
      throw new OrderSplitError(
        'INVALID_COMMISSION_BPS',
        `Seller "${item.sellerId}" commissionBps must be an integer between 0 and 10000.`,
      );
    }

    grossBySeller.set(item.sellerId, (grossBySeller.get(item.sellerId) ?? 0) + item.amount);

    itemSplits.push({
      itemId: item.itemId,
      sellerId: item.sellerId,
      grossAmount: item.amount,
      discountAllocated: 0,
      netAmount: item.amount,
    });
  }

  const sellerIds = Array.from(grossBySeller.keys()).sort(compareIds);

  let totalGross = 0;
  let totalCommission = 0;
  let totalPayouts = 0;

  const sellerSplits: SellerSplit[] = sellerIds.map((sellerId) => {
    const grossItemTotal = grossBySeller.get(sellerId) ?? 0;
    const commissionBps = input.sellers[sellerId]!.commissionBps;
    const netItemTotal = grossItemTotal;
    const commission = calculateCommission(netItemTotal, commissionBps);
    const payout = netItemTotal - commission;
    const customerPaid = netItemTotal;

    totalGross += grossItemTotal;
    totalCommission += commission;
    totalPayouts += payout;

    return {
      sellerId,
      commissionBps,
      grossItemTotal,
      discountAllocated: 0,
      netItemTotal,
      shipping: 0,
      commission,
      payout,
      customerPaid,
    };
  });

  const result: OrderSplitResult = {
    ...(input.orderId !== undefined ? { orderId: input.orderId } : {}),
    sellers: sellerSplits,
    items: itemSplits,
    totals: {
      grossItemTotal: totalGross,
      discount: 0,
      netItemTotal: totalGross,
      shipping: 0,
      platformCommission: totalCommission,
      sellerPayouts: totalPayouts,
      customerPaid: totalGross,
    },
  };

  return result;
}
