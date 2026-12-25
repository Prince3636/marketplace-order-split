/** Integer monetary amount in paise (e.g., 1050 = ₹10.50). */
export type Paise = number;

/** Integer commission rate in basis points (0..10000; 1000 = 10%). */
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
  /** Per-seller shipping fee in paise, >= 0 (defaults to 0). Goes 100% to the seller. */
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
  /** Order-level discount in paise, >= 0 (defaults to 0). Borne proportionally by sellers. */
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
