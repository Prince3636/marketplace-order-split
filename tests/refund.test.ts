import { describe, expect, it } from 'vitest';
import {
  calculateRefund,
  splitOrder,
  type OrderItem,
  type RefundEvent,
  type SellerConfig,
  type SellerRefundRequest,
} from '../src/index.js';

/** Simple deterministic Mulberry32 PRNG so randomized tests are reproducible in CI. */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

describe('calculateRefund (Phase 3: partial & full refunds with refundId)', () => {
  it('refunds a discounted seller in 3 partial steps reaching exact zero (Spec Example 4)', () => {
    const originalSplit = splitOrder({
      items: [
        { itemId: 'iA', sellerId: 'sA', amount: 1_000 },
        { itemId: 'iB', sellerId: 'sB', amount: 1_000 },
        { itemId: 'iC', sellerId: 'sC', amount: 1_000 },
      ],
      sellers: {
        sA: { commissionBps: 1000 },
        sB: { commissionBps: 1000 },
        sC: { commissionBps: 1000 },
      },
      discount: 100,
    });

    const r1 = calculateRefund({
      refundId: 'ref-1',
      originalSplit,
      previousRefunds: [],
      refunds: [{ sellerId: 'sA', grossItemAmount: 333 }],
    });

    expect(r1.refundId).toBe('ref-1');
    expect(r1.delta).toEqual([
      {
        sellerId: 'sA',
        grossItemRefunded: 333,
        discountReversed: 11,
        netItemRefunded: 322,
        shippingRefunded: 0,
        commissionReversed: 32,
        payoutReversed: 290,
        customerRefunded: 322,
      },
    ]);
    expect(r1.remaining.find((s) => s.sellerId === 'sA')).toMatchObject({
      grossItemTotal: 667,
      discountAllocated: 23,
      netItemTotal: 644,
      commission: 65,
      payout: 579,
    });

    const r2 = calculateRefund({
      refundId: 'ref-2',
      originalSplit,
      previousRefunds: [{ refundId: r1.refundId, delta: r1.delta }],
      refunds: [{ sellerId: 'sA', grossItemAmount: 333 }],
    });

    expect(r2.refundId).toBe('ref-2');
    expect(r2.delta).toEqual([
      {
        sellerId: 'sA',
        grossItemRefunded: 333,
        discountReversed: 12,
        netItemRefunded: 321,
        shippingRefunded: 0,
        commissionReversed: 33,
        payoutReversed: 288,
        customerRefunded: 321,
      },
    ]);
    expect(r2.remaining.find((s) => s.sellerId === 'sA')).toMatchObject({
      grossItemTotal: 334,
      discountAllocated: 11,
      netItemTotal: 323,
      commission: 32,
      payout: 291,
    });

    const r3 = calculateRefund({
      refundId: 'ref-3',
      originalSplit,
      previousRefunds: [r1, r2],
      refunds: [{ sellerId: 'sA', grossItemAmount: 334 }],
    });

    expect(r3.refundId).toBe('ref-3');
    expect(r3.delta).toEqual([
      {
        sellerId: 'sA',
        grossItemRefunded: 334,
        discountReversed: 11,
        netItemRefunded: 323,
        shippingRefunded: 0,
        commissionReversed: 32,
        payoutReversed: 291,
        customerRefunded: 323,
      },
    ]);

    expect(r3.remaining.find((s) => s.sellerId === 'sA')).toMatchObject({
      grossItemTotal: 0,
      discountAllocated: 0,
      netItemTotal: 0,
      shipping: 0,
      commission: 0,
      payout: 0,
      customerPaid: 0,
    });
  });

  it('handles full refund with shipping and discount in one call (all zeros remaining)', () => {
    const originalSplit = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 60_000 },
        { itemId: 'i2', sellerId: 's2', amount: 40_000 },
      ],
      sellers: {
        s1: { commissionBps: 1000, shipping: 5_000 },
        s2: { commissionBps: 1250, shipping: 8_000 },
      },
      discount: 15_007,
    });

    const full = calculateRefund({
      refundId: 'full-1',
      originalSplit,
      refunds: [
        { sellerId: 's1', grossItemAmount: 60_000, shippingAmount: 5_000 },
        { sellerId: 's2', grossItemAmount: 40_000, shippingAmount: 8_000 },
      ],
    });

    expect(full.deltaTotals).toEqual({
      grossItemRefunded: 100_000,
      discountReversed: 15_007,
      netItemRefunded: 84_993,
      shippingRefunded: 13_000,
      platformCommissionReversed: 9_350,
      sellerPayoutsReversed: 88_643,
      customerRefunded: 97_993,
    });
    expect(full.remainingTotals).toEqual({
      grossItemTotal: 0,
      discount: 0,
      netItemTotal: 0,
      shipping: 0,
      platformCommission: 0,
      sellerPayouts: 0,
      customerPaid: 0,
    });
  });

  it('handles explicit shipping refunds separately from item refunds', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 10_000 }],
      sellers: { s1: { commissionBps: 1000, shipping: 5_000 } },
    });

    const r1 = calculateRefund({
      refundId: 'item-only',
      originalSplit,
      refunds: [{ sellerId: 's1', grossItemAmount: 10_000 }],
    });

    expect(r1.deltaTotals.shippingRefunded).toBe(0);
    expect(r1.deltaTotals.platformCommissionReversed).toBe(1_000);
    expect(r1.deltaTotals.sellerPayoutsReversed).toBe(9_000);
    expect(r1.remainingTotals).toMatchObject({
      grossItemTotal: 0,
      netItemTotal: 0,
      shipping: 5_000,
      platformCommission: 0,
      sellerPayouts: 5_000,
      customerPaid: 5_000,
    });

    const r2 = calculateRefund({
      refundId: 'shipping-only',
      originalSplit,
      previousRefunds: [r1],
      refunds: [{ sellerId: 's1', grossItemAmount: 0, shippingAmount: 5_000 }],
    });

    expect(r2.deltaTotals).toMatchObject({
      shippingRefunded: 5_000,
      platformCommissionReversed: 0,
      sellerPayoutsReversed: 5_000,
      customerRefunded: 5_000,
    });
    expect(r2.remainingTotals).toEqual({
      grossItemTotal: 0,
      discount: 0,
      netItemTotal: 0,
      shipping: 0,
      platformCommission: 0,
      sellerPayouts: 0,
      customerPaid: 0,
    });
  });

  it('throws DUPLICATE_REFUND_ID when previousRefunds contains duplicate IDs or new refund reuses an old ID', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: { s1: { commissionBps: 1000 } },
    });

    const r1 = calculateRefund({
      refundId: 'ref-dup',
      originalSplit,
      refunds: [{ sellerId: 's1', grossItemAmount: 300 }],
    });

    // Same refundId repeated twice inside previousRefunds (even though 300+300+100=700 <= 1000)
    expect(() =>
      calculateRefund({
        refundId: 'ref-new',
        originalSplit,
        previousRefunds: [r1, r1],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_REFUND_ID' }));

    // New refund reuses an old refundId
    expect(() =>
      calculateRefund({
        refundId: 'ref-dup',
        originalSplit,
        previousRefunds: [r1],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_REFUND_ID' }));

    // Blank refundId is rejected
    expect(() =>
      calculateRefund({
        refundId: '   ',
        originalSplit,
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_REFUND_ID' }));
  });

  it('throws REFUND_EXCEEDS_REMAINING on over-refund of items or shipping', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: { s1: { commissionBps: 1000, shipping: 500 } },
    });

    expect(() =>
      calculateRefund({
        refundId: 'over-item-1',
        originalSplit,
        refunds: [{ sellerId: 's1', grossItemAmount: 1_001 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'REFUND_EXCEEDS_REMAINING' }));

    expect(() =>
      calculateRefund({
        refundId: 'over-ship-1',
        originalSplit,
        refunds: [{ sellerId: 's1', grossItemAmount: 0, shippingAmount: 501 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'REFUND_EXCEEDS_REMAINING' }));

    const r1 = calculateRefund({
      refundId: 'partial-1',
      originalSplit,
      refunds: [{ sellerId: 's1', grossItemAmount: 600, shippingAmount: 300 }],
    });

    expect(() =>
      calculateRefund({
        refundId: 'over-item-2',
        originalSplit,
        previousRefunds: [r1],
        refunds: [{ sellerId: 's1', grossItemAmount: 401 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'REFUND_EXCEEDS_REMAINING' }));

    expect(() =>
      calculateRefund({
        refundId: 'over-ship-2',
        originalSplit,
        previousRefunds: [r1],
        refunds: [{ sellerId: 's1', grossItemAmount: 0, shippingAmount: 201 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'REFUND_EXCEEDS_REMAINING' }));
  });

  it('rejects unknown sellerId, negative amounts, and mismatched previousRefunds', () => {
    const originalSplit = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
      sellers: { s1: { commissionBps: 1000, shipping: 200 } },
      discount: 100,
    });

    expect(() =>
      calculateRefund({
        refundId: 'bad-seller',
        originalSplit,
        refunds: [{ sellerId: 'ghost', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'UNKNOWN_SELLER' }));

    expect(() =>
      calculateRefund({
        refundId: 'neg-item',
        originalSplit,
        refunds: [{ sellerId: 's1', grossItemAmount: -10 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));

    expect(() =>
      calculateRefund({
        refundId: 'neg-ship',
        originalSplit,
        refunds: [{ sellerId: 's1', grossItemAmount: 10, shippingAmount: -1 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));

    expect(() =>
      calculateRefund({
        refundId: 'float-item',
        originalSplit,
        refunds: [{ sellerId: 's1', grossItemAmount: 10.5 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));

    const badSellerHistory: RefundEvent = {
      refundId: 'hist-1',
      delta: [
        {
          sellerId: 'other_order_seller',
          grossItemRefunded: 100,
          discountReversed: 0,
          netItemRefunded: 100,
          shippingRefunded: 0,
          commissionReversed: 10,
          payoutReversed: 90,
          customerRefunded: 100,
        },
      ],
    };
    expect(() =>
      calculateRefund({
        refundId: 'next-1',
        originalSplit,
        previousRefunds: [badSellerHistory],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'UNKNOWN_SELLER' }));

    const tamperedHistory: RefundEvent = {
      refundId: 'hist-2',
      delta: [
        {
          sellerId: 's1',
          grossItemRefunded: 100,
          discountReversed: 10,
          netItemRefunded: 90,
          shippingRefunded: 0,
          commissionReversed: 9,
          payoutReversed: 82, // should be 81
          customerRefunded: 90,
        },
      ],
    };
    expect(() =>
      calculateRefund({
        refundId: 'next-2',
        originalSplit,
        previousRefunds: [tamperedHistory],
        refunds: [{ sellerId: 's1', grossItemAmount: 100 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_REFUND_HISTORY' }));

    const oversizedHistory: RefundEvent = {
      refundId: 'hist-3',
      delta: [
        {
          sellerId: 's1',
          grossItemRefunded: 1_500,
          discountReversed: 100,
          netItemRefunded: 1_400,
          shippingRefunded: 0,
          commissionReversed: 100,
          payoutReversed: 1_300,
          customerRefunded: 1_400,
        },
      ],
    };
    expect(() =>
      calculateRefund({
        refundId: 'next-3',
        originalSplit,
        previousRefunds: [oversizedHistory],
        refunds: [{ sellerId: 's1', grossItemAmount: 0 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_REFUND_HISTORY' }));

    const negativeHistory: RefundEvent = {
      refundId: 'hist-4',
      delta: [
        {
          sellerId: 's1',
          grossItemRefunded: 100,
          discountReversed: -5,
          netItemRefunded: 105,
          shippingRefunded: 0,
          commissionReversed: 5,
          payoutReversed: 100,
          customerRefunded: 105,
        },
      ],
    };
    expect(() =>
      calculateRefund({
        refundId: 'next-4',
        originalSplit,
        previousRefunds: [negativeHistory],
        refunds: [{ sellerId: 's1', grossItemAmount: 0 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
  });

  it('guarantees zero residual balance and non-negative invariants across 300 random refund sequences', () => {
    const rng = createRng(99887766);

    for (let trial = 0; trial < 300; trial++) {
      const sellerCount = randomInt(rng, 1, 5);
      const sellers: Record<string, SellerConfig> = {};
      const items: OrderItem[] = [];
      let totalGross = 0;
      let itemIdx = 0;

      for (let s = 0; s < sellerCount; s++) {
        const sellerId = `s${s}`;
        sellers[sellerId] = {
          commissionBps: randomInt(rng, 0, 10_000),
          shipping: randomInt(rng, 0, 15_000),
        };
        const itemCount = randomInt(rng, 1, 4);
        for (let k = 0; k < itemCount; k++) {
          const amount = rng() < 0.15 ? randomInt(rng, 1, 20) : randomInt(rng, 1, 50_000);
          totalGross += amount;
          items.push({ itemId: `i${itemIdx++}`, sellerId, amount });
        }
      }

      const discount = totalGross === 0 ? 0 : randomInt(rng, 0, totalGross);
      const originalSplit = splitOrder({ items, sellers, discount });

      const previousRefunds: RefundEvent[] = [];
      const remGross = new Map<string, number>();
      const remShip = new Map<string, number>();
      for (const s of originalSplit.sellers) {
        remGross.set(s.sellerId, s.grossItemTotal);
        remShip.set(s.sellerId, s.shipping);
      }

      let lastResult = null;
      let guard = 0;

      while (true) {
        guard++;
        if (guard > 50) throw new Error('Infinite refund loop guard triggered');

        const anyLeft = originalSplit.sellers.some(
          (s) => (remGross.get(s.sellerId) ?? 0) > 0 || (remShip.get(s.sellerId) ?? 0) > 0,
        );
        if (!anyLeft) break;

        const refunds: SellerRefundRequest[] = [];
        for (const s of originalSplit.sellers) {
          const gLeft = remGross.get(s.sellerId) ?? 0;
          const shLeft = remShip.get(s.sellerId) ?? 0;
          if (gLeft === 0 && shLeft === 0) continue;

          const takeAll = rng() < 0.25 || gLeft <= 3;
          const gReq =
            gLeft === 0
              ? 0
              : takeAll
                ? gLeft
                : rng() < 0.2
                  ? 1
                  : randomInt(rng, 0, gLeft);
          const shReq =
            shLeft === 0
              ? 0
              : takeAll
                ? shLeft
                : randomInt(rng, 0, shLeft);

          if (gReq > 0 || shReq > 0) {
            refunds.push({
              sellerId: s.sellerId,
              grossItemAmount: gReq,
              shippingAmount: shReq,
            });
            remGross.set(s.sellerId, gLeft - gReq);
            remShip.set(s.sellerId, shLeft - shReq);
          }
        }

        if (refunds.length === 0) continue;

        const res = calculateRefund({
          refundId: `trial-${trial}-step-${guard}`,
          originalSplit,
          previousRefunds,
          refunds,
        });

        for (const d of res.delta) {
          expect(d.grossItemRefunded).toBeGreaterThanOrEqual(0);
          expect(d.discountReversed).toBeGreaterThanOrEqual(0);
          expect(d.netItemRefunded).toBeGreaterThanOrEqual(0);
          expect(d.shippingRefunded).toBeGreaterThanOrEqual(0);
          expect(d.commissionReversed).toBeGreaterThanOrEqual(0);
          expect(d.payoutReversed).toBeGreaterThanOrEqual(0);
          expect(d.customerRefunded).toBeGreaterThanOrEqual(0);
          expect(d.customerRefunded).toBe(d.payoutReversed + d.commissionReversed);
          expect(d.customerRefunded).toBe(d.netItemRefunded + d.shippingRefunded);
        }

        expect(res.deltaTotals.customerRefunded).toBe(
          res.deltaTotals.sellerPayoutsReversed + res.deltaTotals.platformCommissionReversed,
        );

        for (const r of res.remaining) {
          expect(r.grossItemTotal).toBeGreaterThanOrEqual(0);
          expect(r.discountAllocated).toBeGreaterThanOrEqual(0);
          expect(r.netItemTotal).toBeGreaterThanOrEqual(0);
          expect(r.shipping).toBeGreaterThanOrEqual(0);
          expect(r.commission).toBeGreaterThanOrEqual(0);
          expect(r.payout).toBeGreaterThanOrEqual(0);
          expect(r.customerPaid).toBeGreaterThanOrEqual(0);
          expect(r.customerPaid).toBe(r.payout + r.commission);
        }

        expect(res.remainingTotals.customerPaid).toBe(
          res.remainingTotals.sellerPayouts + res.remainingTotals.platformCommission,
        );

        previousRefunds.push({ refundId: res.refundId, delta: res.delta });
        lastResult = res;
      }

      expect(lastResult).not.toBeNull();
      expect(lastResult!.remainingTotals).toEqual({
        grossItemTotal: 0,
        discount: 0,
        netItemTotal: 0,
        shipping: 0,
        platformCommission: 0,
        sellerPayouts: 0,
        customerPaid: 0,
      });
      for (const r of lastResult!.remaining) {
        expect(r.grossItemTotal).toBe(0);
        expect(r.discountAllocated).toBe(0);
        expect(r.netItemTotal).toBe(0);
        expect(r.shipping).toBe(0);
        expect(r.commission).toBe(0);
        expect(r.payout).toBe(0);
        expect(r.customerPaid).toBe(0);
      }
    }
  });
});
