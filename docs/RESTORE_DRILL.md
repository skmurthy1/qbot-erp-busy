# Restore drill — record

- **Executed:** 2026-11-29T16:31:51Z (22:01 local)
- **Script:** `scripts/restore-drill.mjs` · **Source:** `data/nexora.db` (seeded demo database)
- **Result:** **PASS** — exit 0

## 1. Method

1. Open the live database read-only.
2. Take a consistent copy with `VACUUM INTO` (never `cp` a live WAL file).
3. Gzip the copy at level 9.
4. Gunzip it to a fresh file — simulating recovery from the compressed backup.
5. Open the restored file and run `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, per-table row counts, and the postings Dr/Cr total.
6. Compare source and restored; write `report.json` next to the artifacts.

Why `VACUUM INTO`: it is the SQLite-sanctioned online snapshot. Copying the `.db` file while WAL is active can capture a torn database; `VACUUM INTO` cannot.

## 2. Results

| Check | Source | Restored |
|---|---|---|
| `PRAGMA integrity_check` | ok | ok |
| `PRAGMA foreign_key_check` | — | **0 violations** |
| Row-count mismatches | — | **none** (17/17 tables identical) |
| Postings Dr / Cr | 318,940.00 / 318,940.00 | balanced |
| Bytes on disk | 315,392 | 315,392 |
| Gzip size | — | 36,474 (11.6% of original) |

Row counts recorded in the report: `ca_firms` 1, `client_firms` 3, `users` 7, `sessions` 1, `account_groups` 39, `ledgers` 71, `units` 9, `items` 4, `voucher_series` 10, `vouchers` 13, `voucher_lines` 18, `postings` 41, `return_snapshots` 0, `return_filings` 0, `audit_events` 200, `company_pins` 0, `gst_rates` 16.

The run used a copy: the live database was not modified. The generated drill folder is runtime output and is excluded from git (`backups/drill-*/`).

## 3. What this proves, and what it does not

**Proves:** the snapshot method round-trips a real database with referential integrity intact, in compressed form, on this machine. The same steps are what `deploy/restore.sh` automates on the server.

**Does not prove:** that the drill equals production backup hygiene. Since 2026-11-29 the hourly job **is** installed on the production host (Hostinger VPS) and the first artifact was independently verified: `integrity_check=ok`, 18 tables, 1 user, restorable from `nexora-20261129-181751.db.gz`. Off-box copying (S3) is still not configured.

**Separate feature:** per-firm JSON backup/restore (`/api/firms/[code]/backup`, `/ca/restore`) is a client-facing export, not a whole-database restore. It is exercised in the acceptance script (step 9), not in this drill.

## 4. Repeat

```bash
cd nexora-books
NEXORA_DB_PATH=data/nexora.db node scripts/restore-drill.mjs   # exit 0 pass, 1 mismatch, 2 cannot open
```

Run it before every cutover and once a quarter. On the server, the equivalent user-facing command is `nexora-restore.sh` (see `deploy/RUNBOOK.md` §7), which also stops/restarts the app and parks the previous database.