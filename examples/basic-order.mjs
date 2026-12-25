import { splitOrder } from '../dist/index.mjs';

const result = splitOrder({
  orderId: 'ORD-1001',
  items: [
    { itemId: 'item-1', sellerId: 'seller-a', amount: 60_000 }, // ₹600.00
    { itemId: 'item-2', sellerId: 'seller-b', amount: 40_000 }, // ₹400.00
  ],
  sellers: {
    'seller-a': { commissionBps: 1000, shipping: 5_000 }, // 10% + ₹50.00 shipping
    'seller-b': { commissionBps: 1250, shipping: 8_000 }, // 12.5% + ₹80.00 shipping
  },
  discount: 15_007, // ₹150.07
});

console.log('Order Split Result:');
console.log(JSON.stringify(result, null, 2));
console.log(
  '\nInvariant check:',
  result.totals.sellerPayouts,
  '+',
  result.totals.platformCommission,
  '===',
  result.totals.customerPaid,
);
