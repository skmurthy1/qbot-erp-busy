# Migration samples

Three legacy exports, one per dialect Nexora reads. Drop any of them on `/ca/import`
(sign in as `ca.admin@nexora.test`) or run `npx tsx scripts/check-imports.ts`, which
imports all three, checks the arithmetic, and deletes the firms again.

| File | Dialect | What it is there to prove |
| --- | --- | --- |
| `sharma-traders-busy.dat` | BUSY `.DAT` (pipe-delimited sections) | Section headers in BUSY's own column order, `DD-MM-YYYY` dates, Dr/Cr openings, delimiter sniffing, a `31-Flurb-2026` row that must be skipped and counted rather than guessed, and a debit note whose only item (`Ceiling Fan 1200mm`) has no master — the document Nexora must refuse out loud instead of dropping silently. |
| `patna-kirana-tally.xml` | TallyPrime `<TALLYMESSAGE>` attributes | Ledger openings written as signed amounts (negative = debit), an UQC/unit table, mixed GST invoices, and a Sales Order that maps to `quotation` — a document type R1 does not post, so it belongs in the *not imported* list. |
| `mumbai-household-tally-import.xml` | Old Tally `<ENVELOPE>/<IMPORTDATA>` | The uppercase `.LIST` collection dialect with `ISDEEMEDPOSITIVE` signs and CDATA narration. A deliberately clean file: it must import with **no** refusals and no judgement calls, so a regression that invents complaints shows up. |

Each file is written the way the real export arrives — extra columns, aliases, a row
with a missing tax rate — because the parsers are meant to cope with the messy shape,
not with a tidied-up version of it.
