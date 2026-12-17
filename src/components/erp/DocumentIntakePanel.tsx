import { CheckCircle2, CircleAlert, LoaderCircle, ScanText, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import {
  INTAKE_ACCEPT,
  INTAKE_MAX_BYTES,
  formatBytes,
  intakeItemStatus,
  type IntakeFile,
  type IntakeResult,
  uploadIntakeFile,
} from '@/lib/intake';
import type { VoucherType } from '@/types/erp';
import { cn } from '@/lib/cn';

type ItemStatus = 'reading' | 'ready' | 'needs_review' | 'attach_only' | 'failed';

interface QueueItem {
  key: string;
  file: File;
  status: ItemStatus;
  result?: IntakeResult;
  error?: string;
}

interface DocumentIntakePanelProps {
  clientId: string;
  voucherType: VoucherType;
  /** True on voucher types whose rows this reader cannot reconstruct (stock, payroll). */
  attachOnlyType: boolean;
  onReview: (result: IntakeResult, files: IntakeFile[]) => void;
  onAttach: (files: IntakeFile[], result?: IntakeResult) => void;
}

const STATUS_LABEL: Record<ItemStatus, string> = {
  reading: 'Reading…',
  ready: 'Read — review fields',
  needs_review: 'Read — check the fields',
  attach_only: 'Stored — link to this voucher',
  failed: 'Could not read',
};

/**
 * The upload strip under the entry-mode bar. Every file is stored on the server; PDF
 * and Word text is read there. Nothing is filled into the voucher until the operator
 * presses Review, and even then nothing is saved until they press a save button.
 */
export function DocumentIntakePanel({
  clientId,
  voucherType,
  attachOnlyType,
  onReview,
  onAttach,
}: DocumentIntakePanelProps) {
  const { toast } = useToast();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [asOneDocument, setAsOneDocument] = useState(false);
  const [busy, setBusy] = useState(false);

  const runUploads = async (files: File[]) => {
    if (files.length === 0 || busy) return;
    const accepted = files.filter((file) => {
      if (file.size <= INTAKE_MAX_BYTES) return true;
      toast(`${file.name} is larger than 20 MB — split or compress it.`, 'error');
      return false;
    });
    if (accepted.length === 0) return;

    const items: QueueItem[] = accepted.map((file) => ({
      key: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      status: 'reading',
    }));
    setQueue((previous) => [...previous, ...items]);
    setBusy(true);

    const results: IntakeResult[] = [];
    for (const item of items) {
      try {
        const result = await uploadIntakeFile(item.file, clientId, voucherType);
        results.push(result);
        const status: ItemStatus = intakeItemStatus(result.proposal, attachOnlyType);
        setQueue((previous) =>
          previous.map((row) => (row.key === item.key ? { ...row, status, result } : row)),
        );
      } catch (error) {
        setQueue((previous) =>
          previous.map((row) =>
            row.key === item.key
              ? { ...row, status: 'failed', error: (error as Error)?.message ?? 'Upload failed.' }
              : row,
          ),
        );
      }
    }
    setBusy(false);

    if (asOneDocument && results.length > 0) {
      const files2 = results.map((result) => result.file);
      const readable = attachOnlyType
        ? null
        : (results.find((result) => !result.proposal.attachmentOnly) ?? null);
      if (readable) {
        onReview(readable, files2);
        toast(`Read ${results.length} page(s) as one document — review the fields.`, 'success');
      } else {
        onAttach(files2, results[0]);
        toast('No readable rows in these pages — all were linked to the voucher.', 'default');
      }
    }
  };

  const remove = (key: string) => setQueue((previous) => previous.filter((item) => item.key !== key));

  return (
    <section className="rounded-sm border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <ScanText className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">Read a document</span>
        <span className="text-[11px] text-muted-foreground">
          PDF, Word, photos and scans are read into this voucher — you check every field before saving.
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={asOneDocument}
              onChange={(event) => setAsOneDocument(event.target.checked)}
              className="size-3.5 accent-current"
            />
            These files are pages of one document
          </label>
          <label
            className={cn(
              'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-sm border border-border bg-card px-3 text-xs font-medium hover:bg-muted',
              busy && 'pointer-events-none opacity-50',
            )}
          >
            <Upload className="size-3.5" />
            Choose files
            <input
              type="file"
              multiple
              accept={INTAKE_ACCEPT}
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const chosen = Array.from(event.target.files ?? []);
                event.target.value = '';
                void runUploads(chosen);
              }}
            />
          </label>
        </div>
      </div>

      {attachOnlyType ? (
        <p className="px-3 pt-2 text-[11px] text-muted-foreground">
          This voucher type is entered by hand. A document uploaded here is stored and linked, and
          the date and narration are filled in; the rows are not guessed.
        </p>
      ) : null}

      {queue.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground">
          Drop or choose a bill, receipt, purchase order or scan. One file is one voucher unless you
          mark the files as pages of one document.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {queue.map((item) => {
            // A hand-entered voucher type never reviews rows, even for files queued
            // before the operator switched type.
            const shown =
              attachOnlyType && (item.status === 'ready' || item.status === 'needs_review')
                ? 'attach_only'
                : item.status;
            return (
            <li key={item.key} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium">{item.file.name}</p>
                <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  {formatBytes(item.file.size)} · {STATUS_LABEL[shown]}
                  {item.result?.proposal.invoiceNumber
                    ? ` · ${item.result.proposal.invoiceNumber}`
                    : ''}
                </p>
                {item.error ? (
                  <p className="mt-0.5 text-[11px] text-brand-red">{item.error}</p>
                ) : null}
                {item.result && item.result.proposal.warnings.length > 0 ? (
                  <p className="mt-0.5 flex items-start gap-1 text-[11px] text-brand-amber">
                    <CircleAlert className="mt-px size-3 shrink-0" />
                    {item.result.proposal.warnings[0]}
                  </p>
                ) : null}
              </div>
              {shown === 'reading' ? (
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" /> Reading
                </span>
              ) : shown === 'ready' || shown === 'needs_review' ? (
                <Button
                  size="sm"
                  variant={shown === 'ready' ? 'primary' : 'secondary'}
                  onClick={() => {
                    if (!item.result) return;
                    onReview(item.result, [item.result.file]);
                  }}
                >
                  <CheckCircle2 className="size-3.5" />
                  Review
                </Button>
              ) : shown === 'attach_only' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (!item.result) return;
                    onAttach([item.result.file], item.result);
                    toast(`${item.file.name} linked to the voucher.`, 'success');
                  }}
                >
                  Attach
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setQueue((previous) => previous.filter((row) => row.key !== item.key));
                    void runUploads([item.file]);
                  }}
                >
                  Retry
                </Button>
              )}
              <button
                type="button"
                aria-label={`Remove ${item.file.name} from this list`}
                onClick={() => remove(item.key)}
                className="text-muted-foreground transition-colors hover:text-brand-red"
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
