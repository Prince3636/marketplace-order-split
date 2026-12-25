import { describe, expect, it } from 'vitest';
import {
  allocateLargestRemainder,
  OrderSplitError,
  splitOrder,
  type OrderItem,
  type SellerConfig,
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

describe('allocateLargestRemainder', () => {
  it('allocates proportionally using largest remainders', () => {
    // 15007 split 60000:40000 -> 9004.2 (rem 0.2) and 6002.8 (rem 0.8)
    expect(allocateLargestRemainder(15_007, [60_000, 40_000], ['s1', 's2'])).toEqual([
      9_004, 6_003,
    ]);
  });

  it('breaks equal remainder ties by tieBreakKeys ascending', () => {
    // Input order intentionally scrambled: sC, sA, sB -> sA gets the extra paisa
    expect(allocateLargestRemainder(100, [1_000, 1_000, 1_000], ['sC', 'sA', 'sB'])).toEqual([
      33, 34, 33,
    ]);
  });

  it('never allocates leftover paise to zero-weight recipients', () => {
    expect(allocateLargestRemainder(1, [0, 100, 100], ['a', 'b', 'c'])).toEqual([0, 1, 0]);
  });

  it('handles total = 0 even when all weights are zero', () => {
    expect(allocateLargestRemainder(0, [0, 0, 0])).toEqual([0, 0, 0]);
    expect(allocateLargestRemainder(0, [])).toEqual([]);
  });

  it('rejects positive total with all-zero weights or negative inputs', () => {
    expect(() => allocateLargestRemainder(10, [0, 0])).toThrowError(
      expect.objectContaining({ code: 'INVALID_AMOUNT' }),
    );
    expect(() => allocateLargestRemainder(-1, [100])).toThrowError(
      expect.objectContaining({ code: 'INVALID_AMOUNT' }),
    );
    expect(() => allocateLargestRemainder(10, [10.5])).toThrowError(
      expect.objectContaining({ code: 'INVALID_AMOUNT' }),
    );
  });

  it('handles very large BigInt-range numerators without overflow', () => {
    const shares = allocateLargestRemainder(
      1_000_000_000_001,
      [1_000_000_000_000, 1_000_000_000_000, 1_000_000_000_000],
      ['s1', 's2', 's3'],
    );
    expect(shares).toEqual([333_333_333_334, 333_333_333_334, 333_333_333_333]);
    expect(shares[0]! + shares[1]! + shares[2]!).toBe(1_000_000_000_001);
  });
});

describe('splitOrder (Phase 1: items + commission)', () => {
  it('splits a single-seller order correctly', () => {
    const result = splitOrder({
      orderId: 'ORD-1',
      items: [{ itemId: 'i1', sellerId: 's1', amount: 10_000 }],
      sellers: { s1: { commissionBps: 1000 } },
    });

    expect(result.orderId).toBe('ORD-1');
    expect(result.sellers).toEqual([
      {
        sellerId: 's1',
        commissionBps: 1000,
        grossItemTotal: 10_000,
        discountAllocated: 0,
        netItemTotal: 10_000,
        shipping: 0,
        commission: 1_000,
        payout: 9_000,
        customerPaid: 10_000,
      },
    ]);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(
      result.totals.customerPaid,
    );
  });

  it('splits a multi-seller order with different commission rates (Spec Example 1)', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 10_000 },
        { itemId: 'i2', sellerId: 's2', amount: 25_000 },
      ],
      sellers: {
        s1: { commissionBps: 1000 },
        s2: { commissionBps: 1500 },
      },
    });

    expect(result.orderId).toBeUndefined();
    expect(result.sellers[0]).toMatchObject({ sellerId: 's1', commission: 1_000, payout: 9_000 });
    expect(result.sellers[1]).toMatchObject({
      sellerId: 's2',
      commission: 3_750,
      payout: 21_250,
    });
    expect(result.totals.platformCommission).toBe(4_750);
    expect(result.totals.sellerPayouts).toBe(30_250);
    expect(result.totals.customerPaid).toBe(35_000);
  });

  it('applies half-up commission ONCE per seller, not per item', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 1_005 },
        { itemId: 'i2', sellerId: 's1', amount: 1_005 },
      ],
      sellers: { s1: { commissionBps: 1000 } },
    });

    expect(result.sellers[0]?.grossItemTotal).toBe(2_010);
    expect(result.sellers[0]?.commission).toBe(201);
    expect(result.sellers[0]?.payout).toBe(1_809);
  });

  it('rounds half-up accurately on .4 and .5 boundaries', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's_down', amount: 1_004 },
        { itemId: 'i2', sellerId: 's_up', amount: 1_005 },
      ],
      sellers: {
        s_down: { commissionBps: 1000 },
        s_up: { commissionBps: 1000 },
      },
    });

    expect(result.sellers.find((s) => s.sellerId === 's_down')?.commission).toBe(100);
    expect(result.sellers.find((s) => s.sellerId === 's_up')?.commission).toBe(101);
  });

  it('handles 0 bps (0%) and 10000 bps (100%) commission rates', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 'zero', amount: 5_000 },
        { itemId: 'i2', sellerId: 'full', amount: 5_000 },
      ],
      sellers: {
        zero: { commissionBps: 0 },
        full: { commissionBps: 10_000 },
      },
    });

    expect(result.sellers.find((s) => s.sellerId === 'zero')).toMatchObject({
      commission: 0,
      payout: 5_000,
    });
    expect(result.sellers.find((s) => s.sellerId === 'full')).toMatchObject({
      commission: 5_000,
      payout: 0,
    });
  });

  it('handles zero-value items cleanly', () => {
    const result = splitOrder({
      items: [{ itemId: 'free', sellerId: 's1', amount: 0 }],
      sellers: { s1: { commissionBps: 1200 } },
    });

    expect(result.totals).toEqual({
      grossItemTotal: 0,
      discount: 0,
      netItemTotal: 0,
      shipping: 0,
      platformCommission: 0,
      sellerPayouts: 0,
      customerPaid: 0,
    });
  });

  it('sorts output sellers deterministically by sellerId ascending', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 'sC', amount: 1_000 },
        { itemId: 'i2', sellerId: 'sA', amount: 2_000 },
        { itemId: 'i3', sellerId: 'sB', amount: 3_000 },
      ],
      sellers: {
        sC: { commissionBps: 500 },
        sA: { commissionBps: 500 },
        sB: { commissionBps: 500 },
      },
    });

    expect(result.sellers.map((s) => s.sellerId)).toEqual(['sA', 'sB', 'sC']);
  });

  it('safely handles large paise integers without floating-point overflow', () => {
    const amount = 1_000_000_000_000;
    const result = splitOrder({
      items: [{ itemId: 'big', sellerId: 's1', amount }],
      sellers: { s1: { commissionBps: 1234 } },
    });

    expect(result.sellers[0]?.commission).toBe(123_400_000_000);
    expect(result.sellers[0]?.payout).toBe(876_600_000_000);
  });

  it('rejects invalid inputs with typed OrderSplitError', () => {
    expect(() => splitOrder({ items: [], sellers: {} })).toThrowError(OrderSplitError);
    expect(() =>
      splitOrder({
        items: [{ itemId: 'i1', sellerId: 's1', amount: 99.5 }],
        sellers: { s1: { commissionBps: 1000 } },
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
    expect(() =>
      splitOrder({
        items: [{ itemId: 'i1', sellerId: 's1', amount: 100 }],
        sellers: { s1: { commissionBps: 10_001 } },
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_COMMISSION_BPS' }));
    expect(() =>
      splitOrder({
        items: [{ itemId: 'i1', sellerId: 'missing', amount: 100 }],
        sellers: {},
      }),
    ).toThrowError(expect.objectContaining({ code: 'MISSING_SELLER_CONFIG' }));
    expect(() =>
      splitOrder({
        items: [
          { itemId: 'dup', sellerId: 's1', amount: 100 },
          { itemId: 'dup', sellerId: 's1', amount: 200 },
        ],
        sellers: { s1: { commissionBps: 1000 } },
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ITEM_ID' }));
  });
});

describe('splitOrder (Phase 2: shipping + order-level discount with LRM)', () => {
  it('splits a ₹1 (100 paise) discount across 3 equal sellers with sellerId tie-break (Spec Example 2)', () => {
    const result = splitOrder({
      items: [
        { itemId: 'iC', sellerId: 'sC', amount: 1_000 },
        { itemId: 'iA', sellerId: 'sA', amount: 1_000 },
        { itemId: 'iB', sellerId: 'sB', amount: 1_000 },
      ],
      sellers: {
        sA: { commissionBps: 1000 },
        sB: { commissionBps: 1000 },
        sC: { commissionBps: 1000 },
      },
      discount: 100,
    });

    expect(result.sellers).toEqual([
      {
        sellerId: 'sA',
        commissionBps: 1000,
        grossItemTotal: 1_000,
        discountAllocated: 34,
        netItemTotal: 966,
        shipping: 0,
        commission: 97,
        payout: 869,
        customerPaid: 966,
      },
      {
        sellerId: 'sB',
        commissionBps: 1000,
        grossItemTotal: 1_000,
        discountAllocated: 33,
        netItemTotal: 967,
        shipping: 0,
        commission: 97,
        payout: 870,
        customerPaid: 967,
      },
      {
        sellerId: 'sC',
        commissionBps: 1000,
        grossItemTotal: 1_000,
        discountAllocated: 33,
        netItemTotal: 967,
        shipping: 0,
        commission: 97,
        payout: 870,
        customerPaid: 967,
      },
    ]);
    expect(result.totals).toEqual({
      grossItemTotal: 3_000,
      discount: 100,
      netItemTotal: 2_900,
      shipping: 0,
      platformCommission: 291,
      sellerPayouts: 2_609,
      customerPaid: 2_900,
    });
  });

  it('splits shipping, non-trivial discount, and differing commission rates (Spec Example 3)', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 40_000 },
        { itemId: 'i2', sellerId: 's1', amount: 20_000 },
        { itemId: 'i3', sellerId: 's2', amount: 40_000 },
      ],
      sellers: {
        s1: { commissionBps: 1000, shipping: 5_000 },
        s2: { commissionBps: 1250, shipping: 8_000 },
      },
      discount: 15_007,
    });

    expect(result.sellers[0]).toEqual({
      sellerId: 's1',
      commissionBps: 1000,
      grossItemTotal: 60_000,
      discountAllocated: 9_004,
      netItemTotal: 50_996,
      shipping: 5_000,
      commission: 5_100,
      payout: 50_896,
      customerPaid: 55_996,
    });
    expect(result.sellers[1]).toEqual({
      sellerId: 's2',
      commissionBps: 1250,
      grossItemTotal: 40_000,
      discountAllocated: 6_003,
      netItemTotal: 33_997,
      shipping: 8_000,
      commission: 4_250,
      payout: 37_747,
      customerPaid: 41_997,
    });
    expect(result.totals).toEqual({
      grossItemTotal: 100_000,
      discount: 15_007,
      netItemTotal: 84_993,
      shipping: 13_000,
      platformCommission: 9_350,
      sellerPayouts: 88_643,
      customerPaid: 97_993,
    });

    // Item-level discount allocation sums back to seller's allocated discount
    const s1ItemDiscountSum = result.items
      .filter((i) => i.sellerId === 's1')
      .reduce((acc, i) => acc + i.discountAllocated, 0);
    expect(s1ItemDiscountSum).toBe(9_004);
  });

  it('handles explicit discount = 0', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 10_000 },
        { itemId: 'i2', sellerId: 's2', amount: 20_000 },
      ],
      sellers: {
        s1: { commissionBps: 1000, shipping: 4_000 },
        s2: { commissionBps: 500, shipping: 6_000 },
      },
      discount: 0,
    });

    expect(result.totals.discount).toBe(0);
    expect(result.totals.netItemTotal).toBe(30_000);
    expect(result.totals.shipping).toBe(10_000);
    expect(result.totals.platformCommission).toBe(2_000);
    expect(result.totals.sellerPayouts).toBe(38_000);
    expect(result.totals.customerPaid).toBe(40_000);
  });

  it('handles 100% discount (discount === total item value) while paying full shipping', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 12_000 },
        { itemId: 'i2', sellerId: 's2', amount: 8_000 },
      ],
      sellers: {
        s1: { commissionBps: 1500, shipping: 5_000 },
        s2: { commissionBps: 2000, shipping: 7_500 },
      },
      discount: 20_000,
    });

    expect(result.sellers[0]).toMatchObject({
      sellerId: 's1',
      grossItemTotal: 12_000,
      discountAllocated: 12_000,
      netItemTotal: 0,
      shipping: 5_000,
      commission: 0,
      payout: 5_000,
      customerPaid: 5_000,
    });
    expect(result.sellers[1]).toMatchObject({
      sellerId: 's2',
      grossItemTotal: 8_000,
      discountAllocated: 8_000,
      netItemTotal: 0,
      shipping: 7_500,
      commission: 0,
      payout: 7_500,
      customerPaid: 7_500,
    });
    expect(result.totals).toEqual({
      grossItemTotal: 20_000,
      discount: 20_000,
      netItemTotal: 0,
      shipping: 12_500,
      platformCommission: 0,
      sellerPayouts: 12_500,
      customerPaid: 12_500,
    });
  });

  it('splits a 1 paisa discount across 3 sellers deterministically (sellerId ascending)', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i3', sellerId: 'seller_c', amount: 5_000 },
        { itemId: 'i2', sellerId: 'seller_b', amount: 5_000 },
        { itemId: 'i1', sellerId: 'seller_a', amount: 5_000 },
      ],
      sellers: {
        seller_a: { commissionBps: 1000 },
        seller_b: { commissionBps: 1000 },
        seller_c: { commissionBps: 1000 },
      },
      discount: 1,
    });

    expect(result.sellers.map((s) => [s.sellerId, s.discountAllocated])).toEqual([
      ['seller_a', 1],
      ['seller_b', 0],
      ['seller_c', 0],
    ]);
    expect(result.totals.discount).toBe(1);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(
      result.totals.customerPaid,
    );
  });

  it('calculates commission strictly on discounted item value and NEVER on shipping', () => {
    const withoutShipping = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 10_000 }],
      sellers: { s1: { commissionBps: 1000, shipping: 0 } },
      discount: 2_000,
    });
    const withShipping = splitOrder({
      items: [{ itemId: 'i1', sellerId: 's1', amount: 10_000 }],
      sellers: { s1: { commissionBps: 1000, shipping: 50_000 } },
      discount: 2_000,
    });

    // Net item value is 8,000 -> 10% commission MUST be 800 in both cases
    expect(withoutShipping.sellers[0]?.netItemTotal).toBe(8_000);
    expect(withoutShipping.sellers[0]?.commission).toBe(800);
    expect(withShipping.sellers[0]?.commission).toBe(800);
    // Shipping passes through 100% to seller and customerPaid
    expect(withShipping.sellers[0]?.payout).toBe(withoutShipping.sellers[0]!.payout + 50_000);
    expect(withShipping.sellers[0]?.customerPaid).toBe(
      withoutShipping.sellers[0]!.customerPaid + 50_000,
    );
  });

  it('throws DISCOUNT_EXCEEDS_ITEMS when discount exceeds total gross item value', () => {
    expect(() =>
      splitOrder({
        items: [{ itemId: 'i1', sellerId: 's1', amount: 40_000 }],
        sellers: { s1: { commissionBps: 1000, shipping: 10_000 } },
        discount: 40_001, // Even though gross + shipping = 50,000, shipping is not discountable
      }),
    ).toThrowError(expect.objectContaining({ code: 'DISCOUNT_EXCEEDS_ITEMS' }));
  });

  it('rejects negative or non-integer shipping and discount', () => {
    expect(() =>
      splitOrder({
        items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
        sellers: { s1: { commissionBps: 1000, shipping: -100 } },
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));

    expect(() =>
      splitOrder({
        items: [{ itemId: 'i1', sellerId: 's1', amount: 1_000 }],
        sellers: { s1: { commissionBps: 1000 } },
        discount: 10.5,
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
  });

  it('maintains conservation invariants across 500 deterministic random orders', () => {
    const rng = createRng(20261225);

    for (let trial = 0; trial < 500; trial++) {
      const sellerCount = randomInt(rng, 1, 10);
      const sellers: Record<string, SellerConfig> = {};
      const items: OrderItem[] = [];
      let totalGross = 0;
      let itemCounter = 0;

      for (let s = 0; s < sellerCount; s++) {
        const sellerId = `seller_${s}`;
        sellers[sellerId] = {
          commissionBps: randomInt(rng, 0, 10_000),
          shipping: randomInt(rng, 0, 50_000),
        };

        const itemCount = randomInt(rng, 1, 6);
        for (let k = 0; k < itemCount; k++) {
          // Include occasional 0-value items and small 1-paisa items
          const roll = rng();
          const amount =
            roll < 0.08
              ? 0
              : roll < 0.2
                ? randomInt(rng, 1, 25)
                : randomInt(rng, 1, 250_000);
          totalGross += amount;
          items.push({ itemId: `item_${itemCounter++}`, sellerId, amount });
        }
      }

      const discount = totalGross === 0 ? 0 : randomInt(rng, 0, totalGross);
      const result = splitOrder({
        orderId: `RAND-${trial}`,
        items,
        sellers,
        discount,
      });

      // Global conservation invariant
      expect(result.totals.customerPaid).toBe(
        result.totals.sellerPayouts + result.totals.platformCommission,
      );
      expect(result.totals.grossItemTotal).toBe(totalGross);
      expect(result.totals.discount).toBe(discount);
      expect(result.totals.netItemTotal).toBe(totalGross - discount);
      expect(result.totals.customerPaid).toBe(
        result.totals.netItemTotal + result.totals.shipping,
      );

      // Sum-of-sellers invariants
      let sumGross = 0;
      let sumDiscount = 0;
      let sumNet = 0;
      let sumShipping = 0;
      let sumCommission = 0;
      let sumPayout = 0;
      let sumCustomerPaid = 0;

      for (const seller of result.sellers) {
        expect(Number.isSafeInteger(seller.grossItemTotal)).toBe(true);
        expect(Number.isSafeInteger(seller.discountAllocated)).toBe(true);
        expect(Number.isSafeInteger(seller.netItemTotal)).toBe(true);
        expect(Number.isSafeInteger(seller.shipping)).toBe(true);
        expect(Number.isSafeInteger(seller.commission)).toBe(true);
        expect(Number.isSafeInteger(seller.payout)).toBe(true);
        expect(seller.discountAllocated).toBeGreaterThanOrEqual(0);
        expect(seller.discountAllocated).toBeLessThanOrEqual(seller.grossItemTotal);
        expect(seller.netItemTotal).toBe(seller.grossItemTotal - seller.discountAllocated);
        expect(seller.commission).toBeGreaterThanOrEqual(0);
        expect(seller.commission).toBeLessThanOrEqual(seller.netItemTotal);
        expect(seller.payout).toBe(seller.netItemTotal - seller.commission + seller.shipping);
        expect(seller.customerPaid).toBe(seller.payout + seller.commission);

        // Item-level allocations sum exactly to this seller
        const sellerItemSplits = result.items.filter((i) => i.sellerId === seller.sellerId);
        const itemDiscountSum = sellerItemSplits.reduce((a, i) => a + i.discountAllocated, 0);
        const itemNetSum = sellerItemSplits.reduce((a, i) => a + i.netAmount, 0);
        expect(itemDiscountSum).toBe(seller.discountAllocated);
        expect(itemNetSum).toBe(seller.netItemTotal);

        sumGross += seller.grossItemTotal;
        sumDiscount += seller.discountAllocated;
        sumNet += seller.netItemTotal;
        sumShipping += seller.shipping;
        sumCommission += seller.commission;
        sumPayout += seller.payout;
        sumCustomerPaid += seller.customerPaid;
      }

      expect(sumGross).toBe(result.totals.grossItemTotal);
      expect(sumDiscount).toBe(result.totals.discount);
      expect(sumNet).toBe(result.totals.netItemTotal);
      expect(sumShipping).toBe(result.totals.shipping);
      expect(sumCommission).toBe(result.totals.platformCommission);
      expect(sumPayout).toBe(result.totals.sellerPayouts);
      expect(sumCustomerPaid).toBe(result.totals.customerPaid);
    }
  });
});
