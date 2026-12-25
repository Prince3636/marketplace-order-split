# Marketplace Order Split — Specification (v1)

> Status: **Accepted (v1 Spec Locked)** — all Phase 0 design decisions confirmed.

## 1. Overview

A small, zero-runtime-dependency, framework-independent TypeScript library that calculates how a multi-seller marketplace order is split into:

- Per-seller payouts
- Per-seller discount allocations
- Per-seller shipping pass-through
- Per-seller and total platform commission
- Partial and full refund reversals with exact zero residual balance

### Goals

- Pure deterministic calculation functions (no side effects, no I/O, no system clock).
- Exact integer arithmetic in **paise** (smallest INR unit: `100` paise = `₹1.00`).
- Zero floating-point math for money anywhere in the library.
- JSON-serializable plain objects (easy to store in Firestore, Postgres, or pass over REST/React).
- Strict TypeScript types, ESM + CJS builds, MIT license.

### Non-Goals (Out of Scope for v1)

- Payment gateway integration, payouts execution, or webhooks.
- Database persistence or ledger storage.
- UI components.
- Tax / GST calculation, TDS, TCS, or invoice generation.
- Multi-currency or FX conversion (single currency unit: integer paise).

---

## 2. Money Rules & Core Invariants

| # | Rule | Exact Definition |
|---|------|------------------|
| R1 | Integer money | Every monetary input and output is a safe integer in **paise** (`>= 0`). Floats, `NaN`, `Infinity`, and negative amounts are invalid. |
| R2 | Basis points | Commission rates are integers in basis points (`bps`): `0` to `10000`, where `1000 = 10%` and `10000 = 100%`. Each seller can have a different rate. |
| R3 | Commission base | Commission is computed on a seller's **item value after discount** (`netItemTotal`), **never** on shipping. |
| R4 | Shipping pass-through | Shipping is specified per seller and goes **100%** to that seller. |
| R5 | Order-level discount | An order-level discount is split across sellers proportionally to each seller's gross item value (`grossItemTotal`). The seller bears the discount. |
| R6 | Largest Remainder Method | Proportional splits use the **Largest Remainder Method (LRM)** with integer `BigInt` numerators so allocated shares always sum exactly to the target total. |
| R7 | Conservation invariant | Always true: `customerPaid === totalSellerPayouts + platformCommission`. |
| R8 | Refund conservation | Refunds calculate strictly from the original order's split numbers using cumulative rounding. Refunding 100% of every seller's items and shipping MUST bring every seller's remaining payout, discount, shipping, and platform commission to **exactly `0`**. |

### Derived Identities

For each seller `s`:

```text
netItemTotal[s]  = grossItemTotal[s] - discountAllocated[s]
sellerPayout[s]  = netItemTotal[s] - commission[s] + shipping[s]
customerShare[s] = netItemTotal[s] + shipping[s]  ===  sellerPayout[s] + commission[s]
```

Across the whole order:

```text
totalGrossItems    = sum(grossItemTotal[s])
totalDiscount      = sum(discountAllocated[s])      === order.discount
totalNetItems      = totalGrossItems - totalDiscount
totalShipping      = sum(shipping[s])
customerPaid       = totalNetItems + totalShipping
platformCommission = sum(commission[s])
totalSellerPayouts = sum(sellerPayout[s])
customerPaid       === totalSellerPayouts + platformCommission
```

---

## 3. Public API Design

All functions are pure and synchronous.

### 3.1 `splitOrder(input: SplitOrderInput): OrderSplitResult`

Calculates the initial split for a multi-seller order.

### 3.2 `calculateRefund(input: CalculateRefundInput): RefundResult`

Calculates a single partial or full refund strictly against the original `OrderSplitResult` and any prior `RefundResult[]` (or aggregate refunded totals). Returns both:

- `delta`: exact amounts to reverse for **this** refund event.
- `remaining`: exact remaining balance after applying this refund.

### 3.3 `allocateLargestRemainder(total: number, weights: number[]): number[]`

Optional exported utility implementing integer-only Largest Remainder allocation. Internally uses `BigInt` for `total * weight` products to eliminate overflow and float inaccuracy.

### 3.4 `OrderSplitError`

Custom `Error` subclass thrown on invalid inputs, exposing a machine-readable `code` property (see Section 8).

---

## 4. TypeScript Types

```ts
/** Integer monetary amount in paise (e.g., 1050 = ₹10.50). */
export type Paise = number;

/** Integer rate in basis points (0..10000; 1000 = 10%). */
export type BasisPoints = number;

export interface OrderItem {
  /** Unique identifier for this line item within the order. */
  itemId: string;
  /** Seller who owns this item. */
  sellerId: string;
  /** Total line-item gross value in paise (unitPrice * quantity), >= 0. */
  amount: Paise;
}

export interface SellerConfig {
  /** Per-seller shipping fee in paise, >= 0 (defaults to 0 if omitted). */
  shipping?: Paise;
  /** Per-seller commission rate in basis points (0..10000). */
  commissionBps: BasisPoints;
}

export interface SplitOrderInput {
  /** Optional caller-supplied order reference (echoed back in result). */
  orderId?: string;
  /** One or more line items belonging to one or more sellers. */
  items: OrderItem[];
  /** Configuration keyed by sellerId. */
  sellers: Record<string, SellerConfig>;
  /** Order-level discount in paise, >= 0 (defaults to 0). */
  discount?: Paise;
}

export interface ItemSplit {
  itemId: string;
  sellerId: string;
  grossAmount: Paise;
  discountAllocated: Paise;
  netAmount: Paise;
}

export interface SellerSplit {
  sellerId: string;
  commissionBps: BasisPoints;
  grossItemTotal: Paise;
  discountAllocated: Paise;
  netItemTotal: Paise;
  shipping: Paise;
  commission: Paise;
  /** Exact amount owed to the seller: netItemTotal - commission + shipping. */
  payout: Paise;
  /** Exact amount customer paid for this seller: netItemTotal + shipping. */
  customerPaid: Paise;
}

export interface OrderTotals {
  grossItemTotal: Paise;
  discount: Paise;
  netItemTotal: Paise;
  shipping: Paise;
  platformCommission: Paise;
  sellerPayouts: Paise;
  customerPaid: Paise;
}

export interface OrderSplitResult {
  orderId?: string;
  /** Sorted deterministically by sellerId ascending. */
  sellers: SellerSplit[];
  items: ItemSplit[];
  totals: OrderTotals;
}

export interface SellerRefundRequest {
  sellerId: string;
  /** Gross item amount (pre-discount) to refund for this seller in paise, >= 0. */
  grossItemAmount: Paise;
  /** Shipping amount to refund for this seller in paise, >= 0 (defaults to 0). */
  shippingAmount?: Paise;
}

export interface RefundSellerDelta {
  sellerId: string;
  grossItemRefunded: Paise;
  discountReversed: Paise;
  netItemRefunded: Paise;
  shippingRefunded: Paise;
  commissionReversed: Paise;
  payoutReversed: Paise;
  customerRefunded: Paise;
}

export interface RefundTotals {
  grossItemRefunded: Paise;
  discountReversed: Paise;
  netItemRefunded: Paise;
  shippingRefunded: Paise;
  platformCommissionReversed: Paise;
  sellerPayoutsReversed: Paise;
  customerRefunded: Paise;
}

export interface RefundEvent {
  /** Unique caller-supplied idempotency identifier for this refund event. */
  refundId: string;
  /** Per-seller reversal deltas produced by calculateRefund. */
  delta: RefundSellerDelta[];
}

export interface CalculateRefundInput {
  /** Unique identifier for this refund event. Must not match any previous refundId. */
  refundId: string;
  originalSplit: OrderSplitResult;
  /** Prior refund events already processed for this order (defaults to []). */
  previousRefunds?: RefundEvent[];
  /** Requested refund amounts per seller for this refund event. */
  refunds: SellerRefundRequest[];
}

export interface RefundResult {
  /** Echoed unique identifier for this refund event (pass back inside previousRefunds). */
  refundId: string;
  /** Exact reversals for THIS refund event. */
  delta: RefundSellerDelta[];
  deltaTotals: RefundTotals;
  /** Remaining balances per seller after this refund (all 0 when 100% refunded). */
  remaining: SellerSplit[];
  remainingTotals: OrderTotals;
}
```

> **Note:** An ergonomic shortcut (e.g., `calculateFullRefund(originalSplit)` or `refundAll: true`) can be added during Phase 3 if desired.

---

## 5. Algorithms (Integer-Only, Zero Floats)

### 5.1 Largest Remainder Method (LRM)

Given `total >= 0` (integer) and `weights` (array of non-negative integers with `weightSum > 0`), sorted canonically by `sellerId`:

```text
totalBig     = BigInt(total)
weightSumBig = sum(BigInt(w))

For each entry i:
  numerator    = totalBig * BigInt(weights[i])
  quotient[i]  = numerator / weightSumBig       // exact integer floor division
  remainder[i] = numerator % weightSumBig       // exact integer remainder

leftover = totalBig - sum(quotient[i])          // guaranteed in [0, n - 1]

Sort indices by:
  1. remainder[i] DESC
  2. sellerId ASC  (proposed deterministic tie-breaker; see Section 9 Q2)

Add +1 to quotient[idx] for the first `leftover` indices.
```

Because `totalBig * weight` and `%` use `BigInt`, there is zero floating-point drift and zero intermediate overflow.

### 5.2 Commission Calculation (Proposed Default: Half-Up)

```text
// commission = roundHalfUp(netItemTotal * commissionBps / 10000)
commission = Number((BigInt(netItemTotal) * BigInt(commissionBps) + 5000n) / 10000n)
payout     = netItemTotal - commission + shipping
```

> Pending confirmation in Section 9 Q1 (`half-up` vs `floor` vs `half-even`).

### 5.3 Cumulative Refund Calculation (Zero-Drift Guarantee)

Refunds never round deltas in isolation. For each seller `s` with original values `(origGross, origDiscount, origComm, origShipping)`:

1. Compute already-refunded cumulative totals from `previousRefunds`:
   `(prevGross, prevDiscount, prevComm, prevShipping)`.
2. Compute new cumulative gross: `newCumGross = prevGross + req.grossItemAmount`.
3. Validate `newCumGross <= origGross` and `prevShipping + reqShipping <= origShipping`.
4. Compute exact cumulative targets from the original order totals using integer half-up:
   - If `newCumGross === origGross`:
     - `targetCumDiscount = origDiscount`
     - `targetCumComm = origComm`
   - Else (if `origGross > 0`):
     - `targetCumDiscount = roundHalfUpDiv(origDiscount * newCumGross, origGross)`
     - `targetCumComm     = roundHalfUpDiv(origComm * newCumGross, origGross)`
   - Guard monotonicity & bounds:
     - `targetCumDiscount` clamped to `[prevDiscount, origDiscount]`
     - `targetCumNet = newCumGross - targetCumDiscount`
     - `targetCumComm` clamped to `[prevComm, Math.min(origComm, targetCumNet)]`
     - Ensure `deltaPayout = deltaNet - deltaComm + deltaShipping >= 0` (holds whenever `deltaComm <= deltaNet`, guaranteed when commission is clamped).
5. Derive deltas for this refund:
   - `discountReversed   = targetCumDiscount - prevDiscount`
   - `netItemRefunded    = req.grossItemAmount - discountReversed`
   - `commissionReversed = targetCumComm - prevComm`
   - `payoutReversed     = netItemRefunded - commissionReversed + reqShipping`
   - `customerRefunded   = netItemRefunded + reqShipping`

**Proof of exact zero on full refund:**
When `newCumGross === origGross` and `newCumShipping === origShipping`:
- `targetCumDiscount === origDiscount` → remaining discount = `0`
- `remainingNet = 0`
- `targetCumComm === origComm` → remaining commission = `0`
- `remainingShipping = 0`
- `remainingPayout = 0`

And at every single partial refund step:
`payoutReversed + commissionReversed === netItemRefunded + shippingRefunded === customerRefunded`.

### 5.4 Stateless Usage Pattern for `calculateRefund` (No Database Required)

This library holds **no internal state and requires no database**. The caller owns persistence (in-memory array, Firestore document, Postgres table, etc.) and passes previous refund deltas back on each subsequent call:

```ts
const originalSplit = splitOrder(orderInput);

// Refund 1 (no prior refunds)
const r1 = calculateRefund({
  refundId: 'ref-1',
  originalSplit,
  previousRefunds: [],
  refunds: [{ sellerId: 'sA', grossItemAmount: 333 }],
});

// Refund 2 (caller passes r1 — or { refundId: r1.refundId, delta: r1.delta })
const r2 = calculateRefund({
  refundId: 'ref-2',
  originalSplit,
  previousRefunds: [r1],
  refunds: [{ sellerId: 'sA', grossItemAmount: 333 }],
});

// Refund 3 (caller passes [r1, r2])
const r3 = calculateRefund({
  refundId: 'ref-3',
  originalSplit,
  previousRefunds: [r1, r2],
  refunds: [{ sellerId: 'sA', grossItemAmount: 334 }],
});
// r3.remainingTotals -> all 0
```

Each entry in `previousRefunds` is a `RefundEvent` (`{ refundId, delta }`). Since `RefundResult` satisfies `RefundEvent`, callers can pass prior results directly. Internally, the library checks `refundId` uniqueness across `previousRefunds` and the new `input.refundId`, and sums `delta` entries per seller to reconstruct `prevGross`, `prevDiscount`, `prevComm`, and `prevShipping`.

- If `refundId` is empty or whitespace, throw `OrderSplitError('INVALID_REFUND_ID')`.
- If `previousRefunds` contains a duplicate `refundId`, or the new call reuses an existing `refundId`, throw `OrderSplitError('DUPLICATE_REFUND_ID')`.
- If total refunded items (`prevGross + requestedGross`) exceed `origGross`, throw `OrderSplitError('REFUND_EXCEEDS_REMAINING')`.
- If total refunded shipping (`prevShipping + requestedShipping`) exceeds `origShipping`, throw `OrderSplitError('REFUND_EXCEEDS_REMAINING')`.
- **Important Limitation:** `DUPLICATE_REFUND_ID` only catches duplicates present in the `previousRefunds` array passed to a single call. Callers MUST still persist refund history safely in a database transaction and enforce unique `refundId` / concurrency locking outside this library. Passing identical monetary deltas under two *different* `refundId`s is still allowed as long as totals stay within `originalSplit`.

---

## 6. Worked Numeric Examples

### Example 1 — Basic 2-Seller Split (No Shipping, No Discount)

Inputs:
- Seller `s1`: `i1 = 10000` (₹100.00), `commissionBps = 1000` (10%)
- Seller `s2`: `i2 = 25000` (₹250.00), `commissionBps = 1500` (15%)

| Seller | Gross | Discount | Net | Shipping | Rate | Commission | Payout | Customer Paid |
|--------|-------|----------|-----|----------|------|------------|--------|---------------|
| `s1` | 10000 | 0 | 10000 | 0 | 1000 bps | 1000 | 9000 | 10000 |
| `s2` | 25000 | 0 | 25000 | 0 | 1500 bps | 3750 | 21250 | 25000 |
| **Total** | **35000** | **0** | **35000** | **0** | — | **4750** | **30250** | **35000** |

Check: `30250 + 4750 = 35000` ✅

---

### Example 2 — Largest Remainder Tie-Break (₹1 Discount Across 3 Equal Sellers)

Inputs:
- Sellers `sA`, `sB`, `sC`: each `1000` paise, `commissionBps = 1000` (10%)
- Order discount: `100` paise (₹1.00)

LRM Allocation:
- Exact share per seller: `100 * 1000 / 3000 = 33` remainder `1000`.
- Sum of floors: `33 + 33 + 33 = 99`. Leftover: `1` paisa.
- Tie broken by `sellerId ASC` (`sA < sB < sC`) → `sA` gets `+1`.

| Seller | Gross | Discount | Net | Commission (10% half-up) | Payout |
|--------|-------|----------|-----|--------------------------|--------|
| `sA` | 1000 | 34 | 966 | 97 | 869 |
| `sB` | 1000 | 33 | 967 | 97 | 870 |
| `sC` | 1000 | 33 | 967 | 97 | 870 |
| **Total** | **3000** | **100** | **2900** | **291** | **2609** |

Check: `2609 + 291 = 2900` ✅

---

### Example 3 — Shipping, Non-Trivial Discount & Different Commission Rates

Inputs:
- `s1`: items `[i1: 40000, i2: 20000]` (`gross = 60000`), `shipping = 5000`, `commissionBps = 1000` (10%)
- `s2`: item `[i3: 40000]` (`gross = 40000`), `shipping = 8000`, `commissionBps = 1250` (12.5%)
- Order discount: `15007` paise (₹150.07)

Discount allocation (`totalGross = 100000`):
- `s1`: `15007 * 60000 / 100000 = 9004` remainder `20000` (0.2)
- `s2`: `15007 * 40000 / 100000 = 6002` remainder `80000` (0.8) → larger remainder, gets `+1`
- Allocated: `s1 = 9004`, `s2 = 6003` (sum = `15007`)

Commission (applied to net item total only, NOT shipping):
- `s1`: `roundHalfUp(50996 * 1000 / 10000) = roundHalfUp(5099.6) = 5100`
- `s2`: `roundHalfUp(33997 * 1250 / 10000) = roundHalfUp(4249.625) = 4250`

| Seller | Gross | Discount | Net | Shipping | Commission | Payout | Customer Paid |
|--------|-------|----------|-----|----------|------------|--------|---------------|
| `s1` | 60000 | 9004 | 50996 | 5000 | 5100 | 50896 | 55996 |
| `s2` | 40000 | 6003 | 33997 | 8000 | 4250 | 37747 | 41997 |
| **Total** | **100000** | **15007** | **84993** | **13000** | **9350** | **88643** | **97993** |

Check: `88643 + 9350 = 97993` ✅

---

### Example 4 — Multi-Step Partial Refund Reaching Exact Zero

Continuing with seller `sA` from Example 2:
Original values: `gross = 1000`, `discount = 34`, `net = 966`, `commission = 97`, `payout = 869`, `shipping = 0`.

Refunded in 3 partial steps: `333`, `333`, `334` paise gross.

| Step | Gross Refund | Cum. Gross | Discount Reversed | Net Refunded | Comm. Reversed | Payout Reversed | Remaining Payout | Remaining Comm. |
|------|--------------|------------|-------------------|--------------|----------------|-----------------|------------------|-----------------|
| 1 | 333 | 333 | 11 | 322 | 32 | 290 | 579 | 65 |
| 2 | 333 | 666 | 12 | 321 | 33 | 288 | 291 | 32 |
| 3 | 334 | 1000 | 11 | 323 | 32 | 291 | **0** | **0** |
| **Sum** | **1000** | — | **34** | **966** | **97** | **869** | — | — |

Check per step:
- Step 1: `290 + 32 = 322` ✅
- Step 2: `288 + 33 = 321` ✅
- Step 3: `291 + 32 = 323` ✅
- Final remaining balances: gross `0`, discount `0`, net `0`, commission `0`, payout `0` ✅

---

## 7. Edge Cases Matrix

| Case | Scenario | Expected Behavior |
|------|----------|-------------------|
| E1 | Single seller order | Works identically; seller gets 100% of discount share and shipping. |
| E2 | Multiple items from same seller | Grouped under one `SellerSplit`; commission calculated on seller's combined `netItemTotal`, while `items[]` preserves per-item discount allocation via LRM. |
| E3 | `0` bps commission (0%) | `commission = 0`, `payout = netItemTotal + shipping`. |
| E4 | `10000` bps commission (100%) | `commission = netItemTotal`, `payout = shipping`. |
| E5 | 100% discount (`discount === totalGrossItems`) | All `netItemTotal = 0`, `commission = 0`, `payout = shipping`. No divide-by-zero. |
| E6 | Discount exceeds total item value (`discount > totalGrossItems`) | Throw `OrderSplitError('DISCOUNT_EXCEEDS_ITEMS')` (confirmed). |
| E7 | Zero-value item (`amount = 0`) | Allowed; receives `0` discount share. If all items sum to `0` and `discount === 0`, all outputs are `0`. |
| E8 | Seller in `items` missing from `sellers` config | Throw `OrderSplitError('MISSING_SELLER_CONFIG')`. |
| E9 | Unused seller key in `sellers` config (has no items) | Proposed: ignore (or reject if non-zero shipping — confirm in Phase 4). |
| E10 | Non-integer / float / `NaN` / negative amount or bps | Throw `OrderSplitError` immediately. |
| E11 | Over-refund (`prevGross + refundGross > origGross` or shipping) | Throw `OrderSplitError('REFUND_EXCEEDS_REMAINING')`. |
| E12 | Duplicate `itemId` | Throw `OrderSplitError('DUPLICATE_ITEM_ID')`. |

---

## 8. Error Model

```ts
export type OrderSplitErrorCode =
  | 'EMPTY_ITEMS'
  | 'INVALID_AMOUNT'
  | 'INVALID_COMMISSION_BPS'
  | 'MISSING_SELLER_CONFIG'
  | 'DUPLICATE_ITEM_ID'
  | 'DISCOUNT_EXCEEDS_ITEMS'
  | 'UNKNOWN_SELLER'
  | 'REFUND_EXCEEDS_REMAINING'
  | 'INVALID_REFUND_HISTORY'
  | 'INVALID_REFUND_ID'
  | 'DUPLICATE_REFUND_ID';

export class OrderSplitError extends Error {
  readonly code: OrderSplitErrorCode;

  constructor(code: OrderSplitErrorCode, message: string) {
    super(message);
    this.name = 'OrderSplitError';
    this.code = code;
  }
}
```

---

## 9. Confirmed Design Decisions

All v1 decisions were confirmed before Phase 1:

1. **Commission rounding:** `half-up` (`roundHalfUp(netItemTotal * commissionBps / 10000)`), applied **once per seller** on `netItemTotal`, never per line item.
2. **LRM tie-breaker:** `sellerId` ascending using locale-independent code-unit comparison (`a < b ? -1 : a > b ? 1 : 0`).
3. **Discount > total item value:** Throw `OrderSplitError('DISCOUNT_EXCEEDS_ITEMS')`.
4. **Shipping on refund:** Caller passes `shippingAmount` explicitly per seller in `calculateRefund`. Throw `OrderSplitError('REFUND_EXCEEDS_REMAINING')` if total refunded shipping exceeds the original shipping.
5. **Refund granularity:** Per-seller `grossItemAmount`. Throw `OrderSplitError('REFUND_EXCEEDS_REMAINING')` if total refunded item gross exceeds the original gross.
6. **Stateless previous refunds with `refundId`:** Caller passes `previousRefunds: RefundEvent[]` (`{ refundId, delta }`) and a unique `refundId` on each `calculateRefund` call. Duplicate or reused `refundId`s throw `OrderSplitError('DUPLICATE_REFUND_ID')`, keeping cumulative zero-drift rounding pure without any database or internal state.

---

## 10. Project Structure & Roadmap

```text
marketplace-order-split/
├── docs/
│   └── SPEC.md          # Phase 0 (this document)
├── src/
│   ├── index.ts         # Public exports
│   ├── types.ts         # All TypeScript interfaces & types
│   ├── errors.ts        # OrderSplitError
│   ├── lrm.ts           # BigInt Largest Remainder allocator
│   ├── splitOrder.ts    # Phase 1 & 2
│   └── refund.ts        # Phase 3
├── tests/
│   ├── splitOrder.test.ts
│   ├── refund.test.ts
│   └── validation.test.ts
├── examples/            # Phase 4
├── .github/workflows/   # Phase 4 (CI test workflow)
├── LICENSE              # MIT
├── README.md            # Phase 4
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

### Phases

- **Phase 0:** `docs/SPEC.md` *(current)*
- **Phase 1:** Basic split — items + per-seller commission (with Vitest tests).
- **Phase 2:** Shipping and order-level discount via Largest Remainder Method.
- **Phase 3:** Partial and full refunds with cumulative zero-drift guarantee.
- **Phase 4:** Full input validation, README, examples, GitHub Actions CI.
- **Phase 5:** npm publish preparation (check package name availability, build ESM/CJS, dry run).
