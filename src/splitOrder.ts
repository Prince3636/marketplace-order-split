import { OrderSplitError } from './errors.js';
import { allocateLargestRemainder } from './lrm.js';
import { calculateCommission, compareIds } from './math.js';
import type {
  ItemSplit,
  OrderItem,
  OrderSplitResult,
  SellerSplit,
  SplitOrderInput,
} from './types.js';

/**
 * Splits a multi-seller marketplace order (items, order-level discount,
 * per-seller shipping, and per-seller commission).
 *
 * Rules:
 * - Order-level discount is split across sellers proportionally to gross item
 *   value using the Largest Remainder Method (tie-break: sellerId ascending).
 * - Each seller's discount is also split across that seller's items using LRM
 *   (tie-break: itemId ascending).
 * - Commission is calculated ONCE per seller on net item value (after discount),
 *   never on shipping, using half-up integer rounding in basis points.
 * - Shipping is passed through 100% to the seller.
 * - Invariant: customerPaid === sellerPayouts + platformCommission.
 */
export function splitOrder(input: SplitOrderInput): OrderSplitResult {
  if (input.items.length === 0) {
    throw new OrderSplitError('EMPTY_ITEMS', 'Order must contain at least one item.');
  }

  const orderDiscount = input.discount ?? 0;
  if (!Number.isSafeInteger(orderDiscount) || orderDiscount < 0) {
    throw new OrderSplitError(
      'INVALID_AMOUNT',
      'Order discount must be a non-negative safe integer in paise.',
    );
  }

  const seenItemIds = new Set<string>();
  const itemsBySeller = new Map<string, OrderItem[]>();
  const grossBySeller = new Map<string, number>();

  let totalGross = 0;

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

    const shipping = sellerConfig.shipping ?? 0;
    if (!Number.isSafeInteger(shipping) || shipping < 0) {
      throw new OrderSplitError(
        'INVALID_AMOUNT',
        `Seller "${item.sellerId}" shipping must be a non-negative safe integer in paise.`,
      );
    }

    totalGross += item.amount;
    grossBySeller.set(item.sellerId, (grossBySeller.get(item.sellerId) ?? 0) + item.amount);

    const list = itemsBySeller.get(item.sellerId);
    if (list) {
      list.push(item);
    } else {
      itemsBySeller.set(item.sellerId, [item]);
    }
  }

  if (orderDiscount > totalGross) {
    throw new OrderSplitError(
      'DISCOUNT_EXCEEDS_ITEMS',
      `Order discount (${orderDiscount}) cannot exceed total item value (${totalGross}).`,
    );
  }

  const sellerIds = Array.from(grossBySeller.keys()).sort(compareIds);
  const sellerWeights = sellerIds.map((id) => grossBySeller.get(id) ?? 0);
  const sellerDiscounts = allocateLargestRemainder(orderDiscount, sellerWeights, sellerIds);

  const itemDiscountById = new Map<string, number>();

  let totalShipping = 0;
  let totalCommission = 0;
  let totalPayouts = 0;
  let totalNetItems = 0;

  const sellerSplits: SellerSplit[] = sellerIds.map((sellerId, idx) => {
    const sellerConfig = input.sellers[sellerId]!;
    const grossItemTotal = sellerWeights[idx]!;
    const discountAllocated = sellerDiscounts[idx]!;
    const netItemTotal = grossItemTotal - discountAllocated;
    const shipping = sellerConfig.shipping ?? 0;
    const commission = calculateCommission(netItemTotal, sellerConfig.commissionBps);
    const payout = netItemTotal - commission + shipping;
    const customerPaid = netItemTotal + shipping;

    // Allocate this seller's discount across their line items via LRM (tie-break: itemId asc)
    const sellerItems = itemsBySeller.get(sellerId) ?? [];
    const sortedSellerItems = [...sellerItems].sort((a, b) => compareIds(a.itemId, b.itemId));
    const itemWeights = sortedSellerItems.map((it) => it.amount);
    const itemIds = sortedSellerItems.map((it) => it.itemId);
    const perItemDiscounts = allocateLargestRemainder(discountAllocated, itemWeights, itemIds);
    for (let i = 0; i < sortedSellerItems.length; i++) {
      itemDiscountById.set(sortedSellerItems[i]!.itemId, perItemDiscounts[i]!);
    }

    totalNetItems += netItemTotal;
    totalShipping += shipping;
    totalCommission += commission;
    totalPayouts += payout;

    return {
      sellerId,
      commissionBps: sellerConfig.commissionBps,
      grossItemTotal,
      discountAllocated,
      netItemTotal,
      shipping,
      commission,
      payout,
      customerPaid,
    };
  });

  // Preserve caller's original item order in items[]
  const itemSplits: ItemSplit[] = input.items.map((item) => {
    const discountAllocated = itemDiscountById.get(item.itemId) ?? 0;
    return {
      itemId: item.itemId,
      sellerId: item.sellerId,
      grossAmount: item.amount,
      discountAllocated,
      netAmount: item.amount - discountAllocated,
    };
  });

  return {
    ...(input.orderId !== undefined ? { orderId: input.orderId } : {}),
    sellers: sellerSplits,
    items: itemSplits,
    totals: {
      grossItemTotal: totalGross,
      discount: orderDiscount,
      netItemTotal: totalNetItems,
      shipping: totalShipping,
      platformCommission: totalCommission,
      sellerPayouts: totalPayouts,
      customerPaid: totalNetItems + totalShipping,
    },
  };
}
