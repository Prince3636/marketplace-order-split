# marketplace-order-split

A small, zero-runtime-dependency TypeScript library to split multi-seller marketplace orders into seller payouts, platform commissions, shipping pass-through, proportional discounts, and stateless partial/full refunds — using exact integer **paise** arithmetic (never floats).

> **Status:** Early development (Phase 3 of 5 complete). See [docs/SPEC.md](./docs/SPEC.md) for the full specification and roadmap. Full API documentation, examples, and CI workflow arrive in Phase 4.

## Key Rules

- All monetary values are non-negative safe integers in **paise** (`100` = ₹1.00).
- Commission rates are in **basis points** (`1000` = 10%), applied **once per seller** on discounted item value (never on shipping), using half-up integer rounding.
- Order-level discounts are allocated proportionally via the **Largest Remainder Method** (`BigInt`, tie-break: `sellerId` ascending).
- Always true: `customerPaid === sellerPayouts + platformCommission`.
- Refunds are **stateless** and cumulative — refunding 100% brings every payout and commission balance to exactly `0`.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

## License

[MIT](./LICENSE) © 2026 Prince
