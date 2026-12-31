# tapbest-core

Pure offline TypeScript ranking, rules, statement credits, sign-up bonus (SUB) priority, and savings math engine powering **[TapBest](https://haorandai.com/tapbest/)** — the 100% free, zero-ads, offline-first US credit card optimizer.

This repository exists so security- and privacy-conscious users can independently audit the offline card-picking math without accounts, trackers, or network access.

## What's Inside

- **90 US Credit Card Templates** (`20` starter cards + `70` extended cards across major US issuers) with explicit source URLs and check dates.
- **Verified Q1 2027 Rotating 5% Categories** — kept unactivated by default until you explicitly confirm activation and cap status.
- **640 Merchant Domains (`101` curated + `539` extended) & 30 Merchant Caveats** — separates in-store vs. online acceptance (e.g., Costco warehouse Visa-only vs. Costco.com Visa/Mastercard; wholesale club grocery exclusions; `130` no-Apple-Pay host flags).
- **120 Statement Credits Tracker** — evaluates monthly, quarterly, semiannual, and annual credits against your wallet and current merchant domain.
- **SUB Priority Math** — helps route spend toward active sign-up bonus targets with honest deadline and progress tracking.
- **Honest Savings & Range Math** — computes conservative reward ranges (`lower` / `upper`), handles ties and consequential unknowns explicitly, and distinguishes expected estimates from verified received credits.
- **Canonical Sync Schema (`cardwise.sync` v2)** — strict whitelist schema (`sync-doc.schema.json`) that strips raw offer text, card numbers, CVVs, coordinates, and extra fields during manual JSON backup/export.
- **Local Statement Import** — CSV/OFX/PayPal activity parsers isolated under the `./ledger-import` subpath so `./selection` stays 100% free of Node, browser, DOM, and external imports.

## Package Exports

| Subpath | Contents |
| --- | --- |
| `tapbest-core` | Full core exports (selection, ledger, statement import, matching, savings) |
| `tapbest-core/selection` | Pure offline selection, ranking, rotating bonuses, credits, SUB math, caveats (zero Node/DOM/external deps) |
| `tapbest-core/extended-cards` | Full 90-card US template library and helpers |
| `tapbest-core/extended-merchants` | Extended 539-merchant classifier & Apple Pay caveat lookup |
| `tapbest-core/merchant-caveats` | 30 in-store vs. online acceptance and exclusion caveats |
| `tapbest-core/sync-doc` | Strict whitelist `cardwise.sync` v2 JSON projection and merge logic |
| `tapbest-core/ledger-import` | On-device CSV/OFX statement parsers (`csv-parse`, `ofx-js`) |

## Quick Start

Requires Node.js 22+ and npm.

```sh
npm install
npm run typecheck
npm test
```

## Privacy & Design Principles

- **Offline-first by design:** `src/selection.ts` has zero network calls, zero browser/extension globals, and zero third-party runtime dependencies. (`src/merchant-classifier.ts` exports a pure optional helper accepting a caller-supplied endpoint and `fetch`, defaulting to zero network calls when unused.)
- **No bank credentials or card numbers:** All card selection operates on user-maintained rate rules and public merchant domains.
- **Estimates, not financial advice:** Final MCC coding, bonus caps, and reward payouts are determined solely by your card issuer.

## License & Trademarks

- **Source code:** Licensed under the **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (`SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0`). Required Notice: Copyright Haoran Dai (https://haorandai.com/tapbest/). Personal, research, educational, and non-commercial use is permitted. Commercial use, paid redistribution, ad-supported forks, and SaaS hosting are **not** permitted without a separate written commercial license.
- **Trademarks & branding:** **"TapBest"**, icons, and brand assets are reserved exclusively to Haoran Dai — see [`TRADEMARKS.md`](./TRADEMARKS.md).
- **Commercial licensing:** `haorand16@gmail.com`
- **Website:** <https://haorandai.com/tapbest/>
