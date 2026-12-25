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
