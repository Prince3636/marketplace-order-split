# marketplace-order-split

[![npm version](https://img.shields.io/npm/v/marketplace-order-split.svg)](https://www.npmjs.com/package/marketplace-order-split)
[![CI](https://github.com/Prince3636/marketplace-order-split/actions/workflows/ci.yml/badge.svg)](https://github.com/Prince3636/marketplace-order-split/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![zero runtime dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

A small, zero-runtime-dependency TypeScript library that splits a multi-seller marketplace order into per-seller payouts, platform commission, shipping pass-through, proportional order-level discounts, and stateless partial/full refunds — using exact integer **paise** arithmetic (never floats).

## The Problem It Solves

In multi-seller marketplaces, splitting money accurately is deceptively hard:

- Floating-point math (`0.1 + 0.2`) introduces silent rounding drift.
- Naive percentage splits lose or gain a paisa (`₹1.00 / 3 = 33.33...`).
- Applying commission per item instead of per seller creates rounding mismatches.
- Partial refunds processed independently leave `±1` paisa stuck after a 100% refund.

This library is a pure calculation engine: pass order data in, get exact, deterministic integer breakdowns out. No database, no payment gateway, no UI, no runtime dependencies.

## Quick Start

```bash
npm install marketplace-order-split
```

```ts
import { splitOrder, calculateRefund } from 'marketplace-order-split';

const order = splitOrder({
  orderId: 'ORD-1001',
  items: [
    { itemId: 'item-1', sellerId: 'seller-a', amount: 60_000 }, // ₹600.00
    { itemId: 'item-2', sellerId: 'seller-b', amount: 40_000 }, // ₹400.00
  ],
  sellers: {
    'seller-a': { commissionBps: 1000, shipping: 5_000 }, // 10%, ₹50.00 shipping
    'seller-b': { commissionBps: 1250, shipping: 8_000 }, // 12.5%, ₹80.00 shipping
  },
  discount: 15_007, // ₹150.07 order-level coupon
});

console.log(order.totals);
// {
//   grossItemTotal: 100000,
//   discount: 15007,
//   netItemTotal: 84993,
//   shipping: 13000,
//   platformCommission: 9350,
//   sellerPayouts: 88643,
//   customerPaid: 97993   // === 88643 + 9350
// }

// Stateless partial refund (each refund event carries a unique refundId)
const refund1 = calculateRefund({
  refundId: 'ref-1',
  originalSplit: order,
  previousRefunds: [],
  refunds: [{ sellerId: 'seller-a', grossItemAmount: 20_000 }],
});

// Next refund passes `[refund1]` (or `{ refundId, delta }`)
const refund2 = calculateRefund({
  refundId: 'ref-2',
  originalSplit: order,
  previousRefunds: [refund1],
  refunds: [
    { sellerId: 'seller-a', grossItemAmount: 40_000, shippingAmount: 5_000 },
    { sellerId: 'seller-b', grossItemAmount: 40_000, shippingAmount: 8_000 },
  ],
});
// refund2.remainingTotals -> every field is 0
```

## Money Rules & Default Choices

- **Integer paise only:** All monetary values are non-negative safe integers in paise (`100` = `₹1.00`). Floats, `NaN`, `Infinity`, and negative numbers throw `OrderSplitError`.
- **Basis points (`bps`):** Commission rates are integers from `0` to `10000` (`1000` = `10%`) and can differ per seller.
- **Commission rounding (default: half-up, once per seller):** Calculated with `BigInt` integer math on the seller's **discounted item total** (`netItemTotal`), never per line item and never on shipping.
- **Shipping pass-through:** Shipping is configured per seller and goes **100%** to that seller.
- **Seller bears the discount:** An order-level discount is split across sellers proportionally to gross item value using the **Largest Remainder Method** (`BigInt` numerators, no floats). Ties break deterministically by `sellerId` ascending (locale-independent). Each seller's discount is also allocated across their line items by `itemId` ascending.
- **Discount > item value:** Throws `OrderSplitError('DISCOUNT_EXCEEDS_ITEMS')` (shipping is never discounted).
- **Conservation invariant:** Always true:
  ```text
  customerPaid === sellerPayouts + platformCommission
  ```
- **Stateless cumulative refunds with `refundId`:** `calculateRefund` requires a unique `refundId` per event and computes cumulative targets from `originalSplit` minus `previousRefunds: RefundEvent[]` (`{ refundId, delta }`). Duplicate or reused `refundId`s throw `OrderSplitError('DUPLICATE_REFUND_ID')`. Refunding 100% of every seller's items and shipping brings every payout, discount, shipping, and commission balance to **exactly `0`**.
- **Explicit shipping refund:** Callers pass `shippingAmount` explicitly per seller. Over-refunding items or shipping throws `OrderSplitError('REFUND_EXCEEDS_REMAINING')`.
- **Refund granularity:** Per-seller `grossItemAmount`.

## Error Codes

All validation errors throw `OrderSplitError` with a machine-readable `code`:

| Code | When thrown |
|------|-------------|
| `EMPTY_ITEMS` | `items` array is empty. |
| `INVALID_AMOUNT` | Any amount, shipping, discount, or weight is negative, non-integer, `NaN`, or unsafe. |
| `INVALID_COMMISSION_BPS` | `commissionBps` is not an integer in `0..10000`. |
| `MISSING_SELLER_CONFIG` | An item references a `sellerId` absent from `sellers`. |
| `DUPLICATE_ITEM_ID` | Two items share the same `itemId`. |
| `DISCOUNT_EXCEEDS_ITEMS` | Order `discount` is greater than total gross item value. |
| `UNKNOWN_SELLER` | A refund or `previousRefunds` entry references a `sellerId` not in `originalSplit`. |
| `REFUND_EXCEEDS_REMAINING` | Requested item or shipping refund pushes cumulative total past the original split. |
| `INVALID_REFUND_HISTORY` | A `previousRefunds` entry violates internal balance equations or exceeds `originalSplit`. |
| `INVALID_REFUND_ID` | A `refundId` is empty or whitespace-only. |
| `DUPLICATE_REFUND_ID` | A `refundId` appears more than once in `previousRefunds` or is reused by a new refund call. |

## Limitations

- **No tax / GST:** Tax, TDS, TCS, and invoice calculation are out of scope for v1.
- **No payments, database, or UI:** This library only performs pure calculations.
- **Refund history & concurrency are the caller's responsibility:** Although `calculateRefund` rejects duplicate or reused `refundId`s within the `previousRefunds` array it receives, the library has no database or lock. Callers must persist refund events safely (e.g., inside a database transaction with a unique `refundId` constraint) to prevent **duplicate or concurrent refunds** across requests. Two distinct `refundId`s carrying identical amounts are still allowed as long as totals stay within `originalSplit`.

## Development & Examples

```bash
npm install
npm run typecheck
npm test
npm run build

# Run examples after building
node examples/basic-order.mjs
node examples/partial-refunds.mjs
```

See [docs/SPEC.md](./docs/SPEC.md) for the full specification, worked numeric examples, and design decisions.

## License

[MIT](./LICENSE) © 2026 Prince
