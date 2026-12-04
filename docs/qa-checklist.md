# QA checklist — Nexora Books staging

Run this on <https://staging.nexorasoftwares.space> with the staging demo account
(`demo+staging@nexorasoftwares.space`, company `Nexora Demo Books`). Every row is a
black-box check: click through the screen, compare with the expected result, note pass or
fail. Vouchers post immediately, so use the demo company and delete nothing you did not
create.

| # | Check and where | Expected result |
|---|-----------------|-----------------|
| 1 | **Sign in** — `#/erp/login`, email + password | Lands on `#/erp/dashboard`; Overview shows the company, code `NX-1001` and the trial banner. |
| 2 | **Sign up** — `#/erp/signup`: business, owner, mobile, email, password → *Create workspace* | A new empty workspace opens on Overview with "Trial · 7 days left"; the same email cannot register twice. |
| 3 | **Sign out** — left rail *Sign out* (or the *Cloud status* chip) | Returns to `#/erp/login`; a reload stays signed out. |
| 4 | **Create company** — *Company (F3)* → *Create new company*: name, code, GSTIN, state, FY start | Banner switches to the new company with empty books; a duplicate code or malformed GSTIN is refused inline. |
| 5 | **Switch company** — *Company (F3)* or `Alt+0`, pick a row | Banner, Overview and day book switch; each company keeps its own books and vouchers. |
| 6 | **Account master** — `#/erp/accounts` → *New account*: name, group, GSTIN, state | Account appears in the list and in the voucher party picker; its state drives intra/inter GST. |
| 7 | **Item master** — `#/erp/items` → *New item*: name, SKU, HSN, rate, GST % | Item appears in the list and the voucher item picker with the HSN and rate carried onto the line. |
| 8 | **Sales, intra-state** — `#/erp/voucher` (`F8`), party GSTIN in the company's state | Header reads "Intra-state · <state> · CGST + SGST"; an 18% line splits into 9% + 9% of equal halves. |
| 9 | **Sales, inter-state** — same voucher, party GSTIN and place of supply in another state | Header reads "Inter-state · <state> · IGST"; the same line charges one 18% IGST amount. |
| 10 | **Purchase** — `#/erp/voucher` (`F9`), same party and GST steps | Posts a purchase; stock rises, input credit appears in the GST summary and the party shows under payables. |
| 11 | **Print** — Day book → posted voucher → *Print*, then *Print settings* | Invoice shows heading, GSTIN, HSN lines, CGST/SGST or IGST and amount in words; a print switch (bank details, declaration) changes the next print. |
| 12 | **Register and GST summary** — Day book, then *Reports* | The posted voucher is in the voucher register; GST summary taxable and tax totals equal the voucher's. |
| 13 | **Trial balance** — *Statements* | Total debit equals total credit, the party appears on its side, and totals move after each new voucher. |
| 14 | **Backup and restore** — `#/erp/backup` → *Export this workspace* → JSON, then *Restore a JSON backup* | The file downloads with row counts matching the day book; *Replace books* restores those counts and the books look the same. |
| 15 | **POS** — `#/erp/pos` → item tiles, quantity, Cash/UPI tender | The receipt opens for printing and a POS invoice with the GST split appears in the day book. |

Known issue (04 Dec 2026): on the public site, *Client portal* opens the "Sign in to your
books" panel on top of the sign-in card, and signing in there can leave you on the
portal page. Press `Esc` to dismiss the panel and sign in with the card, or open
`#/erp/login` directly.
