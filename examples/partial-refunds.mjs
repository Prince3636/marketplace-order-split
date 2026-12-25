import { calculateRefund, splitOrder } from '../dist/index.mjs';

const originalSplit = splitOrder({
  orderId: 'ORD-2002',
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
  discount: 100, // ₹1.00 split -> sA: 34, sB: 33, sC: 33
});

const r1 = calculateRefund({
  refundId: 'ref-1',
  originalSplit,
  previousRefunds: [],
  refunds: [{ sellerId: 'sA', grossItemAmount: 333 }],
});
const r2 = calculateRefund({
  refundId: 'ref-2',
  originalSplit,
  previousRefunds: [r1],
  refunds: [{ sellerId: 'sA', grossItemAmount: 333 }],
});
const r3 = calculateRefund({
  refundId: 'ref-3',
  originalSplit,
  previousRefunds: [r1, r2],
  refunds: [{ sellerId: 'sA', grossItemAmount: 334 }],
});

console.log('Step 1:', r1.refundId, r1.delta[0]);
console.log('Step 2:', r2.refundId, r2.delta[0]);
console.log('Step 3:', r3.refundId, r3.delta[0]);
console.log('sA remaining after 3 steps:', r3.remaining.find((s) => s.sellerId === 'sA'));
