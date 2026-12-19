import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  Download,
  FileUp,
  Info,
  Upload,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, PlanConfig, TenantClient } from '@/types/admin';
import type { ErpDataset } from '@/types/erp';
import { createBackup, readBackupFile, type BackupCheck } from '@/lib/backup';
import type { BusyParseResult } from '@/lib/busyDat';
import { buildBusyDat, materializeBusyImport, parseBusyDat, sampleBusyDat } from '@/lib/busyDat';
import { VOUCHER_META } from '@/lib/constants';
import { countOf } from '@/lib/count';
import { activeVouchers } from '@/lib/dataset';
import { flushCloudWithin } from '@/lib/cloudFlush';
import { datasetForRestore } from '@/lib/restore';
import { formatDate, nowISO } from '@/lib/date';
import { slugify } from '@/lib/id';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { buildTallyXml, parseTallyXml, planTallyImport, tallyImportSummary, type TallyImportResult } from '@/lib/tallyXml';
import { backupFileName } from '@/lib/driveBackup';
import { DriveBackupPanel } from '@/components/drive/DriveBackupPanel';
import { useDriveBackup } from '@/components/drive/useDriveBackup';
import { downloadText, downloadWorkbook as writeWorkbook } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

const FIELD_MAP: [string, string][] = [
  ['VCH_TYPE / TYPE', 'Voucher type · SALES, PURCHASE, RECEIPT, PAYMENT'],
  ['VCH_DATE / DATE', 'Voucher date · DD-MM-YYYY, DD/MM/YYYY, DD-MMM-YYYY, YYYY-MM-DD'],
  ['VCH_NO / VCHNO', 'Voucher number · kept exactly as printed'],
  ['PARTY / LEDGER_NAME', 'Party account and debtor / creditor ledger'],
  ['GST_NO / GSTIN', 'Party GSTIN · drives CGST+SGST vs IGST'],
  ['TAXABLE_AMT', 'Taxable value per voucher line'],
  ['GST_RATE', 'GST rate · tax split when explicit columns are blank'],
  ['CGST / SGST / IGST', 'Output or input tax ledgers'],
  ['AMOUNT', 'Voucher total · cross-checked against components'],
  ['NARRATION', 'Voucher narration'],
];

function makeBackup(client: TenantClient, plan: PlanConfig, dataset: ErpDataset) {
  // J-11 — the manifest is built from the dataset itself: table counts, byte length and a SHA-256
  // over sorted-key JSON, so restore can prove the file is the one this button wrote.
  return createBackup(client, plan, dataset, nowISO());
}

export function DataBackupRestoreView({
  client,
  plan,
  today,
}: {
  client: TenantClient;
  plan: PlanConfig;
  today: ISODate;
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  // P-213 / TC-631 — exports and migration writes belong to the operator holding data.export.
  const { operator: workingAs, can } = useOperator();
  const mayExport = can('data.export');
  const mayImport = can('masters.manage');
  const refused = (what: string): boolean => {
    if (what === 'export' ? mayExport : mayImport) return false;
    toast(
      `${workingAs?.name ?? 'This operator'} may not ${what} — the owner grants that under Security control (Alt+O).`,
      'error',
    );
    return true;
  };

  const [result, setResult] = useState<BusyParseResult | null>(null);
  // The Drive copy is the same JSON this page downloads, written to the operator's own Google account.
  const driveBackup = useDriveBackup({
    clients: [client],
    today,
    build: (one) => ({
      name: backupFileName(one, today),
      text: JSON.stringify(makeBackup(one, plan, dataset), null, 2),
    }),
  });

  const [sourceName, setSourceName] = useState('');
  const [readError, setReadError] = useState('');
  /** Kept apart from the BUSY panel's error so a refused restore shows where it happened. */
  const [restoreError, setRestoreError] = useState('');
  const [imported, setImported] = useState<{ count: number; duplicates: number } | null>(null);
  const [restoreCandidate, setRestoreCandidate] = useState<{
    filename: string;
    dataset: ErpDataset;
    check: BackupCheck;
  } | null>(null);
  const busyInput = useRef<HTMLInputElement>(null);
  const jsonInput = useRef<HTMLInputElement>(null);

  // P-212 / P-213 — Tally XML is previewed before anything is written, like the BUSY path.
  const [tally, setTally] = useState<TallyImportResult | null>(null);
  const [tallyName, setTallyName] = useState('');
  const [tallyError, setTallyError] = useState('');
  const tallyInput = useRef<HTMLInputElement>(null);
  const tallyPlan = tally ? planTallyImport(tally, dataset, { clientId: client.id }) : null;

  const existingKeys = new Set(
    dataset.vouchers.map(
      (voucher) => `${voucher.type}:${voucher.date}:${voucher.number.trim().toUpperCase()}`,
    ),
  );
  const duplicateCount =
    result?.drafts.filter((draft) =>
      existingKeys.has(`${draft.type}:${draft.date}:${draft.number.trim().toUpperCase()}`),
    ).length ?? 0;
  const importableCount = (result?.drafts.length ?? 0) - duplicateCount;

  const acceptBusyFile = async (file: File) => {
    setReadError('');
    setImported(null);
    if (file.size > 5 * 1024 * 1024) {
      setReadError('That file is larger than 5 MB. Split the BUSY export by financial year.');
      return;
    }
    try {
      const text = await file.text();
      setResult(parseBusyDat(text));
      setSourceName(file.name);
    } catch {
      setReadError('Could not read that file. Export it again from BUSY as a .DAT or text file.');
    }
  };

  const importDrafts = () => {
    if (!result || refused('import')) return;
    const materialized = materializeBusyImport(result, {
      clientId: client.id,
      existing: dataset.vouchers,
    });
    if (materialized.vouchers.length === 0) {
      toast('Nothing new to import — every voucher already exists.', 'error');
      return;
    }
    dispatch({
      type: 'voucher/import',
      clientId: client.id,
      vouchers: materialized.vouchers,
      entries: materialized.ledgers,
    });
    setImported({ count: materialized.vouchers.length, duplicates: materialized.duplicates });
    toast(`${countOf(materialized.vouchers.length, 'voucher')} imported from BUSY`, 'success');
  };

  const downloadBusy = () => {
    if (refused('export')) return;
    const content = buildBusyDat({
      company: {
        name: client.businessName,
        gstin: client.gstin,
        stateCode: client.stateCode,
        address: 'Migrated to CloudBills',
      },
      vouchers: dataset.vouchers,
      today,
    });
    downloadText(`busy-${slugify(client.businessName) || 'workspace'}-${today}.dat`, content, 'text/plain');
    toast('BUSY .DAT export downloaded', 'success');
  };

  const downloadJson = () => {
    if (refused('export')) return;
    const backup = makeBackup(client, plan, dataset);
    downloadText(
      `nexora-${slugify(client.businessName) || 'workspace'}-backup-${today}.json`,
      JSON.stringify(backup, null, 2),
      'application/json',
    );
    toast(
      `JSON backup downloaded · SHA-256 ${backup.hash.value.slice(0, 12)}… over ${backup.totalRows.toLocaleString('en-IN')} rows`,
      'success',
    );
  };

  const downloadTallyXml = () => {
    if (refused('export')) return;
    const xml = buildTallyXml(dataset, { companyName: client.businessName, gstin: client.gstin });
    downloadText(
      `tally-${slugify(client.businessName) || 'workspace'}-${today}.xml`,
      xml,
      'application/xml',
    );
    toast('Tally XML export downloaded', 'success');
  };

  /**
   * P-213 — masters and vouchers as a real workbook, which is the file a CA asks for when the
   * books are being checked in Excel. Typed figures, a GSTIN that stays text instead of turning
   * into 2.7E+14, and a header band frozen on every sheet so a 3,000-row voucher list still names
   * its columns.
   */
  const downloadMasters = () => {
    if (refused('export')) return;
    const live = dataset.vouchers.filter((voucher) => !voucher.deleted);
    writeWorkbook(
      `nexora-${slugify(client.businessName) || 'workspace'}-masters-${today}.xlsx`,
      [
        {
          name: 'Company',
          headerRow: 1,
          rows: [
            ['Field', 'Value'],
            ['Company', client.businessName],
            ['GSTIN', client.gstin],
            ['State code', client.stateCode],
            ['Plan', client.planTier],
            ['Ledgers', dataset.accounts.length],
            ['Stock items', dataset.stockItems.length],
            ['Vouchers', live.length],
            ['Exported on', today],
          ],
        },
        {
          name: 'Ledgers',
          headerRow: 1,
          rows: [
            ['Name', 'Group', 'Sub group', 'Opening Dr', 'Opening Cr', 'GSTIN', 'Taxability', 'Credit limit', 'MSME UDYAM', 'Last altered by'],
            ...dataset.accounts.map((account) => [
              account.name,
              account.group,
              account.subGroup ?? '',
              account.openingType === 'dr' ? account.openingBalance : '',
              account.openingType === 'cr' ? account.openingBalance : '',
              account.gstin ?? '',
              account.taxability ?? '',
              account.creditLimit ?? '',
              account.msmeUdyam ?? '',
              account.lastAlteredBy ?? '',
            ]),
          ],
        },
        {
          name: 'Stock items',
          headerRow: 1,
          rows: [
            ['Name', 'SKU', 'HSN', 'UQC', 'GST %', 'Opening qty', 'Rate', 'Opening value', 'Godown', 'Batch', 'Serial', 'Reorder level'],
            ...dataset.stockItems.map((item) => [
              item.name,
              item.sku,
              item.hsn,
              item.unit,
              item.gstRate,
              item.openingQty,
              item.openingRate,
              Math.round(item.openingQty * item.openingRate * 100) / 100,
              item.godown,
              item.batchTracking ? 'yes' : 'no',
              item.serialTracking ? 'yes' : 'no',
              item.reorderLevel,
            ]),
          ],
        },
        {
          name: 'Vouchers',
          headerRow: 1,
          widths: [12, 14, 14, 26, 18, 14, 12, 12, 12, 14, 10, 46, 16, 40],
          rows: [
            ['Date', 'Number', 'Type', 'Party', 'Party GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Mode', 'IRN', 'E-way bill', 'Narration'],
            ...live.map((voucher) => [
              voucher.date,
              voucher.number,
              VOUCHER_META[voucher.type]?.label ?? voucher.type,
              voucher.partyName,
              voucher.partyGstin ?? '',
              voucher.subtotal,
              voucher.cgst,
              voucher.sgst,
              voucher.igst,
              voucher.total,
              voucher.paymentMode ?? '',
              voucher.einvoice?.irn ?? voucher.irn ?? '',
              voucher.ewayBill?.number ?? '',
              voucher.narration ?? '',
            ]),
          ],
        },
        {
          name: 'Audit trail',
          headerRow: 1,
          rows: [
            ['When', 'Who', 'Action', 'Entity', 'Detail'],
            ...dataset.audit.map((entry) => [entry.at, entry.actor, entry.action, entry.entity, entry.detail]),
          ],
        },
      ],
      {
        title: `${client.businessName} · masters and vouchers`,
        subject: `Exported ${today}`,
        creator: 'CloudBills',
      },
    );
    toast('Excel workbook downloaded · 5 sheets', 'success');
  };

  const acceptTallyFile = async (file: File) => {
    setTallyError('');
    if (file.size > 10 * 1024 * 1024) {
      setTallyError('That XML is larger than 10 MB. Export one financial year at a time from Tally.');
      return;
    }
    try {
      const parsed = parseTallyXml(await file.text());
      setTally(parsed);
      setTallyName(file.name);
      if (parsed.errors.length) setTallyError(parsed.errors.join(' '));
    } catch {
      setTallyError('Could not read that file. Export it from Tally as XML (Gateway of Tally → Export → Accounting Vouchers).');
    }
  };

  const importTally = () => {
    if (!tally || !tallyPlan || refused('import')) return;
    const created = tallyPlan.accounts.length + tallyPlan.stockItems.length + tallyPlan.vouchers.length;
    if (created === 0) {
      toast('Nothing new to import — these masters and vouchers already exist.', 'error');
      return;
    }
    dispatch({
      type: 'tally/import',
      clientId: client.id,
      accounts: tallyPlan.accounts,
      stockItems: tallyPlan.stockItems,
      vouchers: tallyPlan.vouchers,
    });
    toast(
      `${countOf(tallyPlan.accounts.length, 'ledger')} · ${countOf(tallyPlan.stockItems.length, 'item')} · ${countOf(tallyPlan.vouchers.length, 'voucher')} imported from Tally`,
      'success',
    );
    setTally(null);
    setTallyName('');
  };

  const readBackup = async (file: File) => {
    setRestoreError('');
    setRestoreCandidate(null);
    try {
      const check = readBackupFile(await file.text());
      // J-11 — an edited file never reaches the confirmation dialog. The two hashes are shown
      // instead, because "restore refused" without the evidence is not an answer anyone can act on.
      const source = check.dataset;
      if (check.verdict === 'invalid' || check.verdict === 'tampered' || !source) {
        setRestoreError(check.reason);
        return;
      }
      setRestoreCandidate({
        filename: file.name,
        dataset: datasetForRestore(client, source, check.verdict, today),
        check,
      });
    } catch {
      setRestoreError('Could not read that file. Use a CloudBills backup or the admin client export.');
    }
  };

  return (
    <div className="space-y-4">
      {workingAs && (!mayExport || !mayImport) ? (
        <p className="flex items-start gap-1.5 rounded-sm border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          Working as {workingAs.name} ·{' '}
          {[!mayExport && 'exports', !mayImport && 'migration imports'].filter(Boolean).join(' and ')}{' '}
          stay greyed out until the owner grants the right under Security control (Alt+O).
        </p>
      ) : null}
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-4">
          <div className="max-w-xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              BUSY → CloudBills
            </p>
            <h2 className="mt-1 font-serif text-xl leading-tight">Migrate a BUSY .DAT export</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              BUSY writes pipe-delimited text exports. Drop the .DAT here and CloudBills will read the
              legacy column names, rebuild GST splits and post balanced ledger entries. Nothing is
              written until you confirm the preview.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setResult(parseBusyDat(sampleBusyDat(today)));
                setSourceName('sample-sunrise-busy.dat');
                setImported(null);
                setReadError('');
              }}
            >
              <Database className="size-3.5" />
              Preview sample
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                downloadText(
                  'sample-busy-sunrise.dat',
                  sampleBusyDat(today),
                  'text/plain',
                );
                toast('Sample .DAT downloaded — upload it to test the parser', 'success');
              }}
            >
              <Download className="size-3.5" />
              Save sample
            </Button>
            <button
              type="button"
              className={buttonClasses({ size: 'sm' })}
              onClick={() => busyInput.current?.click()}
            >
              <FileUp className="size-3.5" />
              Choose .DAT
            </button>
            <input
              ref={busyInput}
              type="file"
              accept=".dat,.txt,.csv,text/plain"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void acceptBusyFile(file);
                event.target.value = '';
              }}
            />
          </div>
        </div>

        <div className="px-4 py-4">
          {readError ? (
            <p className="mb-3 flex items-start gap-2 rounded-sm border border-brand-red/30 bg-brand-red/[0.05] px-3 py-2 text-xs text-brand-red">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {readError}
            </p>
          ) : null}

          {!result ? (
            <div className="rounded-sm border border-dashed border-border px-5 py-8 text-center">
              <Upload className="mx-auto size-5 text-muted-foreground" aria-hidden />
              <p className="mt-2 font-serif text-base">No file loaded</p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                Load the sample to see how the preview, mapping and issue list behave. Real exports
                usually contain [Company], [Vouchers] and [VoucherItems] sections.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-muted/40 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px]">{sourceName || 'pasted data'}</p>
                  <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    {result.company.name ?? client.businessName} ·{' '}
                    {result.company.gstin ?? 'no GSTIN'} · delimiter{' '}
                    {result.delimiter === '\t' ? 'tab' : result.delimiter}
                  </p>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  <span>{countOf(result.drafts.length, 'voucher')}</span>
                  <span>{result.skipped} skipped</span>
                  <span>{result.masterRows} master rows</span>
                  <span className={result.ok ? 'text-brand-green' : 'text-brand-amber'}>
                    {result.ok ? 'ready' : 'needs attention'}
                  </span>
                </div>
              </div>

              {imported ? (
                <p className="flex items-start gap-2 rounded-sm border border-brand-green/30 bg-brand-green/[0.06] px-3 py-2 text-xs">
                  <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-green" aria-hidden />
                  <span>
                    Imported {countOf(imported.count, 'voucher')} with balanced ledgers.
                    {imported.duplicates
                      ? ` ${imported.duplicates} duplicate voucher${imported.duplicates === 1 ? '' : 's'} skipped.`
                      : ''}{' '}
                    <a href="#/erp/daybook" className="text-primary hover:underline">
                      Open the day book →
                    </a>
                  </span>
                </p>
              ) : null}

              {result.issues.length > 0 ? (
                <div>
                  <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                    Parser notes
                  </h3>
                  <ul className="mt-1.5 space-y-1.5">
                    {result.issues.map((issue, index) => (
                      <li
                        key={`${issue.line}-${index}`}
                        className={
                          issue.severity === 'error'
                            ? 'flex items-start gap-2 rounded-sm border border-brand-red/25 bg-brand-red/[0.04] px-2.5 py-1.5 text-xs text-brand-red'
                            : 'flex items-start gap-2 rounded-sm border border-border bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground'
                        }
                      >
                        {issue.severity === 'error' ? (
                          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
                        ) : (
                          <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
                        )}
                        <span>
                          {issue.line ? <span className="font-mono text-[10px]">L{issue.line} · </span> : null}
                          {issue.message}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
                <div>
                  <h3 className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                    Field mapping
                  </h3>
                  <Table minWidth={360}>
                    <THead>
                      <tr>
                        <Th>BUSY field</Th>
                        <Th>CloudBills target</Th>
                      </tr>
                    </THead>
                    <tbody>
                      {FIELD_MAP.map(([from, to]) => (
                        <Tr key={from}>
                          <Td mono>{from}</Td>
                          <Td className="text-xs">{to}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </div>

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                      Voucher preview
                    </h3>
                    <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      {result.drafts.length - duplicateCount} new · {duplicateCount} existing
                    </span>
                  </div>
                  {result.drafts.length === 0 ? (
                    <div className="rounded-sm border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                      No valid vouchers were found. Check the parser notes above.
                    </div>
                  ) : (
                    <Table minWidth={620}>
                      <THead>
                        <tr>
                          <Th>Voucher</Th>
                          <Th>Type</Th>
                          <Th>Party</Th>
                          <Th align="right">Taxable</Th>
                          <Th align="right">Total</Th>
                        </tr>
                      </THead>
                      <tbody>
                        {result.drafts.slice(0, 8).map((draft) => (
                          <Tr key={`${draft.sourceLine}-${draft.number}`}>
                            <Td mono>
                              <span className="block">{draft.number}</span>
                              <span className="text-[10px] text-muted-foreground">
                                {formatDate(draft.date)}
                              </span>
                            </Td>
                            <Td>{VOUCHER_META[draft.type].label}</Td>
                            <Td>
                              <span className="block text-xs">{draft.partyName}</span>
                              <span className="font-mono text-[9px] text-muted-foreground">
                                {draft.partyGstin || 'Unregistered'}
                              </span>
                            </Td>
                            <Td align="right" mono>{formatINR(draft.subtotal)}</Td>
                            <Td align="right" mono>{formatINRDecimal(draft.total)}</Td>
                          </Tr>
                        ))}
                      </tbody>
                    </Table>
                  )}
                  {result.drafts.length > 8 ? (
                    <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      Showing first 8 of {result.drafts.length}
                    </p>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button onClick={importDrafts} disabled={importableCount === 0 || !mayImport} title={mayImport ? undefined : 'Needs the "Create and edit masters" right (Alt+O)'}>
                      <ArrowRight className="size-3.5" />
                      Import {importableCount > 0 ? importableCount : ''} voucher
                      {importableCount === 1 ? '' : 's'}
                    </Button>
                    <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      Posts to {client.businessName} · demo
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-sm border border-border bg-card">
          <div className="border-b border-border px-4 py-3">
            <h2 className="font-serif text-base">Export this workspace</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Take the books to BUSY, a CA, or another CloudBills workspace.
            </p>
          </div>
          <div className="space-y-3 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm">BUSY .DAT export</p>
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  {countOf(dataset.vouchers.length, 'voucher')} ·{' '}
                  {countOf(dataset.ledgers.length, 'ledger entry', 'ledger entries')}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={downloadBusy} disabled={!mayExport} title={mayExport ? undefined : 'Needs the "Export and back up" right (Alt+O)'}>
                <Download className="size-3.5" />
                .DAT
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div>
                <p className="text-sm">CloudBills JSON backup</p>
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  Client, plan, full dataset and a SHA-256 manifest
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={downloadJson} disabled={!mayExport} title={mayExport ? undefined : 'Needs the "Export and back up" right (Alt+O)'}>
                <Download className="size-3.5" />
                JSON
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div>
                <p className="text-sm">TallyPrime XML</p>
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  {dataset.accounts.length} ledgers · {dataset.stockItems.length} items ·{' '}
                  {countOf(dataset.vouchers.filter((voucher) => !voucher.deleted).length, 'voucher')}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={downloadTallyXml} disabled={!mayExport} title={mayExport ? undefined : 'Needs the "Export and back up" right (Alt+O)'}>
                <Download className="size-3.5" />
                XML
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div>
                <p className="text-sm">Excel workbook</p>
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  5 sheets · figures stay numbers, GSTINs stay text
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={downloadMasters} disabled={!mayExport} title={mayExport ? undefined : 'Needs the "Export and back up" right (Alt+O)'}>
                <Download className="size-3.5" />
                .XLSX
              </Button>
            </div>
          </div>
        </section>

        <section className="rounded-sm border border-border bg-card">
          <div className="border-b border-border px-4 py-3">
            <h2 className="font-serif text-base">Restore a JSON backup</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Replaces this workspace&apos;s vouchers and ledgers after a confirmation. Every
              backup carries a manifest — row counts, byte length and a SHA-256 — that is checked
              before the restore is offered.
            </p>
          </div>
          <div className="px-4 py-3.5">
            <button
              type="button"
              className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              onClick={() => jsonInput.current?.click()}
            >
              <Upload className="size-3.5" />
              Choose backup JSON
            </button>
            <input
              ref={jsonInput}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readBackup(file);
                event.target.value = '';
              }}
            />
            {/* J-11 — a refused restore has to be visible on the card that refused it, not in the
                migration panel above, or the click looks like it did nothing. */}
            {restoreError ? (
              <p
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-sm border border-brand-red/30 bg-brand-red/[0.05] px-3 py-2 text-xs text-brand-red"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {restoreError}
              </p>
            ) : null}
            <p className="mt-3 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
              Accepts CloudBills backups and admin client exports · demo
            </p>
          </div>
        </section>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <DriveBackupPanel
          backup={driveBackup}
          labelFor={() => client.businessName}
          allowed={mayExport}
          deniedNote="This operator may not export data, so Drive backups stay off. The owner grants “Export and back up” under Security (Alt+O)."
        />
        <section className="rounded-sm border border-border bg-card">
          <div className="border-b border-border px-4 py-3">
            <h2 className="font-serif text-base">What a Drive copy holds</h2>
          </div>
          <ul className="space-y-2.5 px-4 py-3.5 text-xs leading-relaxed text-muted-foreground">
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-green" />
              The same JSON this page downloads: client, plan, every table and the SHA-256 manifest that a
              restore is checked against.
            </li>
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-green" />
              One file per firm per day, named with the firm and the date, rewritten in place instead of
              piling up copies.
            </li>
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-green" />
              Only the files CloudBills itself created — the permission Google gives is per-file, so the
              rest of the Drive is never readable from here.
            </li>
            <li className="flex gap-2">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              Copies happen while a CloudBills window is open. Google expires the permission about hourly,
              so an open window asks for one click each hour to keep going.
            </li>
          </ul>
        </section>
      </div>

      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-4">
          <div className="max-w-xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Tally → CloudBills
            </p>
            <h2 className="mt-1 font-serif text-xl leading-tight">Import a Tally XML export</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Gateway of Tally → Export → Data (XML) writes an envelope of ledgers, stock items and
              vouchers. Drop the file here and CloudBills lists what it found, skips anything already in
              the books by name, and writes only on your confirmation.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClasses({ size: 'sm' })}
              onClick={() => tallyInput.current?.click()}
            >
              <FileUp className="size-3.5" />
              Choose .xml
            </button>
            <input
              ref={tallyInput}
              type="file"
              accept=".xml,text/xml,application/xml"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void acceptTallyFile(file);
                event.target.value = '';
              }}
            />
          </div>
        </div>
        {tally && tallyPlan ? (
          <div className="space-y-3 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">
                <span className="font-mono text-[11px] text-muted-foreground">{tallyName}</span> ·{' '}
                {tallyImportSummary(tally)}
              </p>
              <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                new {tallyPlan.accounts.length + tallyPlan.stockItems.length + tallyPlan.vouchers.length} ·
                already here{' '}
                {tallyPlan.skipped.accounts + tallyPlan.skipped.stockItems + tallyPlan.skipped.vouchers}
              </p>
            </div>
            {tally.companyName ? (
              <p className="text-xs text-muted-foreground">
                Company in the envelope: <span className="text-foreground">{tally.companyName}</span>
              </p>
            ) : null}
            {tallyError ? (
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                {tallyError}
              </p>
            ) : null}
            <div className="overflow-hidden rounded-sm border border-border">
              <Table>
                <THead>
                  <Tr>
                    <Th>Kind</Th>
                    <Th>Name</Th>
                    <Th>Group / HSN / type</Th>
                    <Th className="text-right">Opening</Th>
                  </Tr>
                </THead>
                {tally.ledgers.slice(0, 6).map((ledger) => (
                  <Tr key={`l-${ledger.name}`}>
                    <Td>Ledger</Td>
                    <Td>{ledger.name}</Td>
                    <Td>{ledger.tallyGroup}</Td>
                    <Td className="text-right">{formatINRDecimal(ledger.openingBalance)}</Td>
                  </Tr>
                ))}
                {tally.stockItems.slice(0, 6).map((stock) => (
                  <Tr key={`s-${stock.name}`}>
                    <Td>Stock item</Td>
                    <Td>{stock.name}</Td>
                    <Td>
                      HSN {stock.hsn} · {stock.unit} · {stock.gstRate}%
                    </Td>
                    <Td className="text-right">
                      {stock.openingQty} @ {formatINRDecimal(stock.openingRate)}
                    </Td>
                  </Tr>
                ))}
                {tally.vouchers.slice(0, 6).map((row, index) => (
                  <Tr key={`v-${index}`}>
                    <Td>Voucher</Td>
                    <Td>{row.number || '—'}</Td>
                    <Td>
                      {row.type} · {row.date || 'no date'} · {row.partyName || '—'}
                    </Td>
                    <Td className="text-right">{formatINR(row.total)}</Td>
                  </Tr>
                ))}
              </Table>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={importTally} disabled={tallyPlan.accounts.length + tallyPlan.stockItems.length + tallyPlan.vouchers.length === 0 || !mayImport} title={mayImport ? undefined : 'Needs the "Create and edit masters" right (Alt+O)'}>
                <CheckCircle2 className="size-3.5" />
                Import into this company
              </Button>
              <Button variant="secondary" onClick={() => { setTally(null); setTallyName(''); setTallyError(''); }}>
                Discard
              </Button>
              <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                Names match case-insensitively · GST splits are not carried by Tally XML
              </p>
            </div>
          </div>
        ) : (
          <div className="px-4 py-3.5">
            <p className="text-xs text-muted-foreground">
              No file chosen yet. Exports from this screen open in TallyPrime as data, and import
              back here unchanged.
            </p>
          </div>
        )}
      </section>

      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        Legacy opening balances are not migrated · enter them in Ledgers after import
      </p>

      <Dialog
        open={Boolean(restoreCandidate)}
        onClose={() => setRestoreCandidate(null)}
        title="Replace this workspace's books?"
        description="The current vouchers and ledgers will be discarded in this browser."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRestoreCandidate(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!restoreCandidate) return;
                dispatch({
                  type: 'voucher/replaceAll',
                  clientId: client.id,
                  dataset: restoreCandidate.dataset,
                });
                await flushCloudWithin();
                toast(
                  `Restored ${countOf(restoreCandidate.dataset.vouchers.length, 'voucher')} from ${restoreCandidate.filename}`,
                  'success',
                );
                setRestoreCandidate(null);
              }}
            >
              Replace books
            </Button>
          </>
        }
      >
        {restoreCandidate ? (
          <div className="space-y-2 text-sm">
            <p className="truncate font-mono text-xs">{restoreCandidate.filename}</p>
            {restoreCandidate.check.verdict === 'verified' ? (
              <p className="flex items-start gap-1.5 rounded-sm border border-brand-green/30 bg-brand-green/[0.06] px-2.5 py-1.5 text-xs">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-green" aria-hidden />
                {restoreCandidate.check.reason}
              </p>
            ) : (
              <p className="flex items-start gap-1.5 rounded-sm border border-brand-amber/40 bg-highlight px-2.5 py-1.5 text-xs">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {restoreCandidate.check.reason}
              </p>
            )}
            {restoreCandidate.check.manifest?.tables.length ? (
              <p className="font-mono text-[9px] leading-relaxed uppercase tracking-[0.08em] text-muted-foreground">
                {restoreCandidate.check.manifest.tables
                  .filter((table) => table.rows > 0)
                  .map((table) => `${table.name} ${table.rows.toLocaleString('en-IN')}`)
                  .join(' · ')}
              </p>
            ) : null}
            {restoreCandidate.check.otherClient &&
            restoreCandidate.check.otherClient !== client.id ? (
              <p className="text-xs text-brand-amber">
                Exported from{' '}
                {restoreCandidate.check.manifest?.client.businessName || 'another workspace'} —
                restoring will put that company&apos;s books into {client.businessName}.
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Incoming: {countOf(restoreCandidate.dataset.vouchers.length, 'voucher')} ·{' '}
              {countOf(restoreCandidate.dataset.ledgers.length, 'ledger entry', 'ledger entries')}.
            </p>
            <p className="text-xs text-muted-foreground">
              Currently posted: {countOf(activeVouchers(dataset).length, 'voucher')} ·{' '}
              {countOf(dataset.ledgers.length, 'ledger entry', 'ledger entries')}.
            </p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
