import { describe, expect, it } from 'vitest';
import {
  allocateLargestRemainder,
  calculateRefund,
  OrderSplitError,
  splitOrder,
  type RefundEvent,
} from '../src/index.js';

describe('input validation & edge behavior', () => {
  it('rejects non-finite, unsafe, negative, and float amounts in splitOrder', () => {
    const badAmounts = [
      -1,
      -100,
      0.5,
      99.99,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ];

    for (const amount of badAmounts) {
      expect(() =>
        splitOrder({
          items: [{ itemId: 'i1', sellerId: 's1', amount }],
          sellers: { s1: { commissionBps: 1000 } },
        }),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));

      expect(() =>
        splitOrder({
          items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
          sellers: { s1: { commissionBps: 1000, shipping: amount } },
        }),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));

      expect(() =>
        splitOrder({
          items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
          sellers: { s1: { commissionBps: 1000 } },
          discount: amount,
        }),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
    }
  });

  it('rejects invalid commissionBps values', () => {
    const badRates = [-1, 10_001, 100.5, Number.NaN, Number.NEGATIVE_INFINITY];
    for (const commissionBps of badRates) {
      expect(() =>
        splitOrder({
          items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
          sellers: { s1: { commissionBps } },
        }),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_COMMISSION_BPS' }));
    }
  });

  it('ignores unused seller configs that have no items in the order', () => {
    const result = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: {
        s1: { commissionBps: 1000 },
        unused: { commissionBps: 2000, shipping: 500 },
      },
    });

    expect(result.sellers.map((s) => s.sellerId)).toEqual(['s1']);
    expect(result.totals.shipping).toBe(0);
  });

  it('handles allocateLargestRemainder edge errors', () => {
    expect(() => allocateLargestRemainder(1, [])).toThrowError(OrderSplitError);
    expect(() => allocateLargestRemainder(Number.NaN, [100])).toThrowError(
      expect.objectContaining({ code: 'INVALID_AMOUNT' }),
    );
    expect(() => allocateLargestRemainder(100, [10, Number.POSITIVE_INFINITY])).toThrowError(
      expect.objectContaining({ code: 'INVALID_AMOUNT' }),
    );
  });

  it('rejects duplicate refundId in previousRefunds and reused refundId in new calls', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: { s1: { commissionBps: 1000 } },
    });

    const r1 = calculateRefund({
      refundId: 'ref-001',
      originalSplit,
      previousRefunds: [],
      refunds: [{ sellerId: 's1', grossItemAmount: 300 }],
    });

    expect(() =>
      calculateRefund({
        refundId: 'ref-002',
        originalSplit,
        previousRefunds: [r1, r1],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_REFUND_ID' }));

    expect(() =>
      calculateRefund({
        refundId: 'ref-001',
        originalSplit,
        previousRefunds: [r1],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_REFUND_ID' }));
  });

  it('uses defensive clamping when given internally valid legacy/non-half-up previousRefunds', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 100 }],
      sellers: { s1: { commissionBps: 0 } },
      discount: 50,
    });

    const legacyRefund: RefundEvent = {
      refundId: 'legacy-1',
      delta: [
        {
          sellerId: 's1',
          grossItemRefunded: 50,
          discountReversed: 0,
          netItemRefunded: 50,
          shippingRefunded: 0,
          commissionReversed: 0,
          payoutReversed: 50,
          customerRefunded: 50,
        },
      ],
    };

    const next = calculateRefund({
      refundId: 'next-1',
      originalSplit,
      previousRefunds: [legacyRefund],
      refunds: [{ sellerId: 's1', grossItemAmount: 1 }],
    });

    expect(next.delta[0]?.discountReversed).toBe(1);
    expect(next.delta[0]?.netItemRefunded).toBe(0);
    expect(next.delta[0]?.payoutReversed).toBe(0);
    expect(next.remainingTotals.netItemTotal).toBe(0);

    const final = calculateRefund({
      refundId: 'final-1',
      originalSplit,
      previousRefunds: [legacyRefund, next],
      refunds: [{ sellerId: 's1', grossItemAmount: 49 }],
    });
    expect(final.remainingTotals).toEqual({
      grossItemTotal: 0,
      discount: 0,
      netItemTotal: 0,
      shipping: 0,
      platformCommission: 0,
      sellerPayouts: 0,
      customerPaid: 0,
    });
  });

  it('throws on tampered netItemRefunded or customerRefunded inside previousRefunds', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: { s1: { commissionBps: 1000, shipping: 200 } },
      discount: 100,
    });

    const badNet: RefundEvent = {
      refundId: 'bad-net',
      delta: [
        {
          sellerId: 's1',
          grossItemRefunded: 100,
          discountReversed: 10,
          netItemRefunded: 91,
          shippingRefunded: 0,
          commissionReversed: 9,
          payoutReversed: 82,
          customerRefunded: 91,
        },
      ],
    };
    expect(() =>
      calculateRefund({
        refundId: 'call-1',
        originalSplit,
        previousRefunds: [badNet],
        refunds: [{ sellerId: 's1', grossItemAmount: 10 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_REFUND_HISTORY' }));

    const badCustomer: RefundEvent = {
      refundId: 'bad-cust',
      delta: [
        {
          sellerId: 's1',
          grossItemRefunded: 100,
          discountReversed: 10,
          netItemRefunded: 90,
          shippingRefunded: 50,
          commissionReversed: 9,
          payoutReversed: 130,
          customerRefunded: 139,
        },
      ],
    };
    expect(() =>
      calculateRefund({
        refundId: 'call-2',
        originalSplit,
        previousRefunds: [badCustomer],
        refunds: [{ sellerId: 's1', grossItemAmount: 10 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_REFUND_HISTORY' }));
  });

  it('throws INVALID_REFUND_ID for empty or whitespace refundId in previousRefunds', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: { s1: { commissionBps: 1000 } },
    });

    const emptyId: RefundEvent = { refundId: '', delta: [] };
    expect(() =>
      calculateRefund({
        refundId: 'ok-id',
        originalSplit,
        previousRefunds: [emptyId],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_REFUND_ID' }));
  });
});
