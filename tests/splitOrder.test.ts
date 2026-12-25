import { describe, expect, it } from 'vitest';
import { OrderSplitError, splitOrder } from '../src/index.js';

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
    expect(result.totals).toEqual({
      grossItemTotal: 10_000,
      discount: 0,
      netItemTotal: 10_000,
      shipping: 0,
      platformCommission: 1_000,
      sellerPayouts: 9_000,
      customerPaid: 10_000,
    });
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
        s1: { commissionBps: 1000 }, // 10%
        s2: { commissionBps: 1500 }, // 15%
      },
    });

    expect(result.orderId).toBeUndefined();
    expect(result.sellers).toHaveLength(2);
    expect(result.sellers[0]).toMatchObject({
      sellerId: 's1',
      commission: 1_000,
      payout: 9_000,
    });
    expect(result.sellers[1]).toMatchObject({
      sellerId: 's2',
      commission: 3_750,
      payout: 21_250,
    });
    expect(result.totals.platformCommission).toBe(4_750);
    expect(result.totals.sellerPayouts).toBe(30_250);
    expect(result.totals.customerPaid).toBe(35_000);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(
      result.totals.customerPaid,
    );
  });

  it('applies half-up commission ONCE per seller, not per item', () => {
    // Two items of 1005 paise at 10% (1000 bps):
    // - Per-item half-up would be: 101 + 101 = 202 (WRONG)
    // - Per-seller half-up on 2010: roundHalfUp(201.0) = 201 (CORRECT)
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's1', amount: 1_005 },
        { itemId: 'i2', sellerId: 's1', amount: 1_005 },
      ],
      sellers: { s1: { commissionBps: 1000 } },
    });

    expect(result.sellers).toHaveLength(1);
    expect(result.sellers[0]?.grossItemTotal).toBe(2_010);
    expect(result.sellers[0]?.commission).toBe(201);
    expect(result.sellers[0]?.payout).toBe(1_809);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(
      result.totals.customerPaid,
    );
  });

  it('rounds half-up accurately on .4 and .5 boundaries', () => {
    const result = splitOrder({
      items: [
        { itemId: 'i1', sellerId: 's_down', amount: 1_004 }, // 100.4 -> 100
        { itemId: 'i2', sellerId: 's_up', amount: 1_005 },   // 100.5 -> 101
      ],
      sellers: {
        s_down: { commissionBps: 1000 },
        s_up: { commissionBps: 1000 },
      },
    });

    const down = result.sellers.find((s) => s.sellerId === 's_down');
    const up = result.sellers.find((s) => s.sellerId === 's_up');

    expect(down?.commission).toBe(100);
    expect(down?.payout).toBe(904);
    expect(up?.commission).toBe(101);
    expect(up?.payout).toBe(904);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(
      result.totals.customerPaid,
    );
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

    const zero = result.sellers.find((s) => s.sellerId === 'zero');
    const full = result.sellers.find((s) => s.sellerId === 'full');

    expect(zero?.commission).toBe(0);
    expect(zero?.payout).toBe(5_000);
    expect(full?.commission).toBe(5_000);
    expect(full?.payout).toBe(0);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(
      result.totals.customerPaid,
    );
  });

  it('handles zero-value items cleanly', () => {
    const result = splitOrder({
      items: [{ itemId: 'free', sellerId: 's1', amount: 0 }],
      sellers: { s1: { commissionBps: 1200 } },
    });

    expect(result.totals.customerPaid).toBe(0);
    expect(result.totals.platformCommission).toBe(0);
    expect(result.totals.sellerPayouts).toBe(0);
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

  it('safely handles large paise integers without floating-point or overflow bugs', () => {
    // 10^12 paise = ₹10,000,000,000 (₹1,000 crore)
    // amount * 10000 would exceed Number.MAX_SAFE_INTEGER if not using BigInt
    const amount = 1_000_000_000_000;
    const result = splitOrder({
      items: [{ itemId: 'big', sellerId: 's1', amount }],
      sellers: { s1: { commissionBps: 1234 } }, // 12.34%
    });

    expect(result.sellers[0]?.commission).toBe(123_400_000_000);
    expect(result.sellers[0]?.payout).toBe(876_600_000_000);
    expect(result.totals.sellerPayouts + result.totals.platformCommission).toBe(amount);
  });

  it('rejects invalid basic inputs with typed OrderSplitError', () => {
    expect(() =>
      splitOrder({ items: [], sellers: {} }),
    ).toThrowError(OrderSplitError);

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
