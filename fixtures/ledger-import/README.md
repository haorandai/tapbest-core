# Synthetic statement and PayPal activity fixtures

**Every file here is synthetic.** The merchants (Demo Hardware, Demo Grocer, Demo Market, Example Outfitters, Sample
Bookshop, Placeholder Cafe), the amounts, the dates, the bank references and the PayPal transaction ids are invented for
testing. There is no real card, account or person behind them. Each file also says so in its first line. The PayPal column
layout follows PayPal's published Activity Download field names; the exact column set of a real personal download is
unverified, so the parser treats everything except Date, Gross and Transaction ID as optional.

| File | What it is |
|---|---|
| `statement-card-a.csv` | Card A, CSV, charges positive, `MM/DD/YYYY`, with Type, Status and Reference columns. 11 lines. |
| `statement-card-a-early.csv` | The same card exported on Oct 23: 4 lines, one still pending and without a bank reference. |
| `statement-card-b.ofx` | Card B, OFX 1.0.2 (SGML), 7 lines, charges negative. |
| `statement-card-b.csv` | The same 7 lines as `statement-card-b.ofx`, as a CSV with only Date, Description and Amount. |
| `paypal-activity.csv` | PayPal Activity Download, 9 rows, no Payment Source or Card Type columns. |
| `paypal-activity-with-source.csv` | 2 rows with the optional Payment Source and Card Type columns present. |

Cards are the made-up "Synthetic A" (3% through PayPal, 1.5% elsewhere) and "Synthetic B" (a grocery card), the same
ones used by the ledger tests. The records the matcher tests use are written in `ledger-match.test.ts`, with hand-written
expected states.

## Cases covered

| Case | Where |
|---|---|
| A plain charge matched by amount, date and merchant text | B `DEMO GROCER 0042` 64.37, Oct 6 |
| Two charges with the same amount, two lines that fit both (nothing is guessed) | B `DEMO MARKET #12` 25.00, Oct 17 and Oct 19 |
| Weekend posting (bought Friday evening, posted Monday) | B `DEMO GROCER 0042` 38.50, Oct 19 |
| A refund (negative amount) linked to the original | B `DEMO GROCER 0042` -64.37, Oct 20 |
| A `PAYPAL *` line, three-way linked to a PayPal row that names the real merchant | A `PAYPAL *DMHRDWRE` 120.00 and PayPal `Demo Hardware` -120.00 (a second PayPal row with the same amount names a different merchant) |
| A PayPal refund tied to its payment by Reference Txn ID | A `PAYPAL *DMHRDWRE` -19.99 and PayPal `Payment Refund` |
| A pending line whose posted version has a different id | `statement-card-a-early.csv` pending `PLACEHOLDER CAFE`, then A-1007 |
| Recommended through PayPal but paid directly | A `EXAMPLE OUTFITTERS 877-555-0142` 85.00 |
| Recommended for card A but paid with card B | B `SAMPLE BOOKSHOP 0003` 42.18 |
| Same amount, merchant text does not agree | A `DEMO GROCER 0042` 30.00 against a Demo Hardware purchase |
| Card payment, transfer, fee and reward credit (excluded) | A and B payment lines, `BALANCE TRANSFER`, `INTEREST CHARGE`, `CASH BACK REWARD` |
| A line no purchase record fits | A `SAMPLE BOOKSHOP 0003` 12.50 |
| PayPal rows that are not purchases or cannot be used | withdrawal, bank deposit, denied payment, euro payment, blank Fee and Net |
