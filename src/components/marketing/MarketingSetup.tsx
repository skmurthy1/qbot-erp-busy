import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileUp,
  Lock,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { MarketingPost } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import { parseCalendarCsv } from '@/lib/marketing/calendar';
import { formatIst } from '@/lib/marketing/schedule';
import {
  exportQueueCsv,
  exportStudioJson,
} from '@/services/marketingExport';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import { KeyValue, SectionHeader } from './primitives';

interface PendingImport {
  fileName: string;
  posts: MarketingPost[];
  errors: string[];
  dataRows: number;
}

export function MarketingSetup() {
  const { state, dispatch, resetStudio } = useMarketing();
  const { toast } = useToast();
  const importRef = useRef<HTMLInputElement>(null);
  const [hashtags, setHashtags] = useState(state.settings.defaultHashtags.join(' '));
  const [disclosure, setDisclosure] = useState(state.settings.disclosure);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const readImport = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const parsed = parseCalendarCsv(text, new Date().toISOString(), {
      prefix: `post-import-${Date.now()}`,
      source: 'import',
    });
    setPendingImport({
      fileName: file.name,
      posts: parsed.posts,
      errors: parsed.errors,
      dataRows: parsed.dataRows,
    });
    if (importRef.current) importRef.current.value = '';
  };

  const applyImport = (mode: 'replace' | 'append') => {
    if (!pendingImport) return;
    dispatch({ type: 'posts/import', posts: pendingImport.posts, mode });
    toast(
      `${pendingImport.posts.length} row${pendingImport.posts.length === 1 ? '' : 's'} imported${mode === 'replace' ? ' and replaced the calendar' : ''}.`,
      'success',
    );
    if (pendingImport.errors.length > 0) {
      toast(
        `${pendingImport.errors.length} malformed row${pendingImport.errors.length === 1 ? '' : 's'} skipped.`,
        'error',
      );
    }
    setPendingImport(null);
  };

  const saveSettingsText = () => {
    dispatch({
      type: 'settings/update',
      patch: {
        defaultHashtags: hashtags
          .split(/[\s,]+/)
          .map((tag) => tag.trim())
          .filter(Boolean)
          .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)),
        disclosure: disclosure.trim(),
      },
    });
    toast('Setup text saved.');
  };

  return (
    <div className="space-y-4">
      <SectionHeader
        eyebrow="Simulated workspace"
        title="Setup and local data"
        description="Accounts, rules and exports for this browser-only demo. There is no server, no OAuth and no API key."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => exportStudioJson(state)}>
              <Download className="size-3.5" />
              Export studio JSON
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                exportQueueCsv(state.posts);
                toast('Queue CSV exported.');
              }}
            >
              <Download className="size-3.5" />
              Export queue CSV
            </Button>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-sm border border-border bg-card">
          <div className="border-b border-border px-4 py-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Simulation status
            </p>
            <h2 className="mt-0.5 font-serif text-lg">What this build does</h2>
          </div>
          <div className="grid gap-3 px-4 py-3 sm:grid-cols-2">
            <KeyValue label="Publisher">
              <span className="text-xs">SimulatedPublisher · local</span>
            </KeyValue>
            <KeyValue label="Network calls">
              <span className="text-xs">None</span>
            </KeyValue>
            <KeyValue label="Timezone">
              <span className="font-mono text-xs">Asia/Kolkata · +05:30</span>
            </KeyValue>
            <KeyValue label="Queue check">
              <span className="text-xs">{state.settings.autoRunDue ? 'Every 30 s while open' : 'Manual only'}</span>
            </KeyValue>
            <KeyValue label="Last run">
              <span className="font-mono text-xs">
                {state.settings.lastRunAt ? formatIst(state.settings.lastRunAt) : 'Never'}
              </span>
            </KeyValue>
            <KeyValue label="Storage">
              <span className="text-xs">localStorage + IndexedDB</span>
            </KeyValue>
          </div>
          <p className="border-t border-border px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
            Published posts receive a <span className="font-mono">simulated://</span> permalink.
            Closing the tab stops the queue. Reopening it marks orphaned “publishing” rows as
            published with a recovery note.
          </p>
        </section>

        <section className="rounded-sm border border-border bg-card">
          <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Not available
              </p>
              <h2 className="mt-0.5 font-serif text-lg">Live publishing</h2>
            </div>
            <Lock className="size-4 text-muted-foreground" />
          </div>
          <div className="px-4 py-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Connecting real accounts requires a server-side integration. This build deliberately
              ships none of it:
            </p>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed">
              {[
                'A publishing proxy (for example Blotato) or per-platform OAuth apps',
                'App review and platform approvals for each network',
                'Durable media hosting with signed uploads',
                'A background worker for schedules while the tab is closed',
                'Analytics APIs with explicit, consented account connections',
              ].map((item) => (
                <li key={item} className="flex items-start gap-1.5">
                  <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground" aria-hidden />
                  {item}
                </li>
              ))}
            </ul>
            <Button variant="secondary" className="mt-3 w-full" disabled>
              <Lock className="size-3.5" />
              Configure live publishing
            </Button>
            <p className="mt-2 text-[10px] text-muted-foreground">
              Disabled by design. Swapping the Publisher interface later does not require a UI
              rewrite.
            </p>
          </div>
        </section>
      </div>

      <section className="rounded-sm border border-border bg-card">
        <div className="border-b border-border px-4 py-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Simulated accounts
          </p>
          <h2 className="mt-0.5 font-serif text-lg">Nine social connections</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Demo handles only. Disconnecting a platform prevents its posts from running.
          </p>
        </div>
        <div className="grid gap-x-8 gap-y-3 px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
          {state.accounts.map((account) => (
            <Switch
              key={account.platform}
              checked={account.connected}
              onCheckedChange={() =>
                dispatch({ type: 'account/toggle', platform: account.platform })
              }
              label={account.platform}
              description={account.handle}
            />
          ))}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-4 rounded-sm border border-border bg-card px-4 py-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Rules
            </p>
            <h2 className="mt-0.5 font-serif text-lg">Approval and queue</h2>
          </div>
          <Switch
            checked={state.settings.approvalRequired}
            onCheckedChange={(checked) =>
              dispatch({ type: 'settings/update', patch: { approvalRequired: checked } })
            }
            label="Require approval before scheduling"
            description="When on, only approved posts can enter the simulated queue."
          />
          <Switch
            checked={state.settings.autoRunDue}
            onCheckedChange={(checked) =>
              dispatch({ type: 'settings/update', patch: { autoRunDue: checked } })
            }
            label="Run due posts automatically"
            description="Checks every 30 seconds while this tab is open. Nothing runs in the background."
          />
          <Switch
            checked={state.settings.failNextPublish}
            onCheckedChange={(checked) =>
              dispatch({ type: 'settings/update', patch: { failNextPublish: checked } })
            }
            label="Fail the next simulated publish"
            description="Testing switch. Consumed once so retry can be verified."
          />

          <Field
            label="Default hashtags"
            htmlFor="setup-hashtags"
            hint="Applied to new composer drafts. Space separated."
          >
            <Input
              id="setup-hashtags"
              value={hashtags}
              onChange={(event) => setHashtags(event.target.value)}
            />
          </Field>

          <Field
            label="Disclosure sentence"
            htmlFor="setup-disclosure"
            hint="Use verbatim wherever the demo could be mistaken for a live service."
          >
            <textarea
              id="setup-disclosure"
              value={disclosure}
              onChange={(event) => setDisclosure(event.target.value)}
              rows={5}
              className="w-full rounded-sm border border-border bg-card px-3 py-2 text-xs leading-relaxed focus-visible:border-primary focus-visible:outline-none"
            />
          </Field>
          <div className="flex justify-end">
            <Button size="sm" onClick={saveSettingsText}>
              Save setup text
            </Button>
          </div>
        </section>

        <section className="space-y-3 rounded-sm border border-border bg-card px-4 py-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Data
            </p>
            <h2 className="mt-0.5 font-serif text-lg">Import and reset</h2>
          </div>

          <div className="rounded-sm border border-border bg-muted/30 px-3 py-2.5">
            <p className="text-xs font-medium">Import a content calendar CSV</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Columns: date, week, channel, track, pillar, asset, hook, cta, owner, status, utm.
              Draft, Planned and Hold map to studio statuses; nothing is auto-scheduled.
            </p>
            <input
              ref={importRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(event) => void readImport(event.target.files?.[0])}
            />
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => importRef.current?.click()}
            >
              <FileUp className="size-3.5" />
              Choose CSV
            </Button>
          </div>

          <div className="rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5">
            <p className="text-xs font-medium text-destructive">Reset studio data</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Clears <span className="font-mono">nexora.marketing.v1</span> and the IndexedDB media
              store, then reseeds the 90-day calendar. The ERP, admin and billing data are not
              touched.
            </p>
            <Button
              variant="destructive"
              size="sm"
              className="mt-2"
              onClick={() => setResetOpen(true)}
            >
              <RotateCcw className="size-3.5" />
              Reset studio
            </Button>
          </div>

          <div className="flex items-start gap-2 border-t border-border pt-3 text-[11px] leading-relaxed text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-brand-green" />
            Exported JSON contains posts, settings and blocker notes. Media blobs stay in
            IndexedDB and are not included.
          </div>
        </section>
      </div>

      <Dialog
        open={Boolean(pendingImport)}
        onClose={() => setPendingImport(null)}
        title="Import calendar"
        description={pendingImport ? `${pendingImport.fileName} · ${pendingImport.dataRows} data rows` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingImport(null)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={() => applyImport('append')}
              disabled={!pendingImport || pendingImport.posts.length === 0}
            >
              Append rows
            </Button>
            <Button
              variant="destructive"
              onClick={() => applyImport('replace')}
              disabled={!pendingImport || pendingImport.posts.length === 0}
            >
              Replace calendar
            </Button>
          </>
        }
      >
        {pendingImport ? (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-sm border border-border px-2.5 py-2">
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  Parsed
                </p>
                <p className="font-mono text-lg tabular-nums">{pendingImport.posts.length}</p>
              </div>
              <div className="rounded-sm border border-border px-2.5 py-2">
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  Skipped
                </p>
                <p className="font-mono text-lg tabular-nums">{pendingImport.errors.length}</p>
              </div>
              <div className="rounded-sm border border-border px-2.5 py-2">
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  Current
                </p>
                <p className="font-mono text-lg tabular-nums">{state.posts.length}</p>
              </div>
            </div>
            {pendingImport.errors.length > 0 ? (
              <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/10 px-3 py-2">
                <p className="flex items-center gap-1.5 text-xs font-medium text-[#6b5311]">
                  <AlertTriangle className="size-3.5" />
                  Malformed rows are skipped
                </p>
                <ul className="mt-1 space-y-0.5 text-[11px] text-[#6b5311]">
                  {pendingImport.errors.slice(0, 6).map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                  {pendingImport.errors.length > 6 ? (
                    <li>…and {pendingImport.errors.length - 6} more.</li>
                  ) : null}
                </ul>
              </div>
            ) : null}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Replace removes every current post, including published ones. Append keeps existing
              posts and adds the file as drafts/planned/hold. Both actions only change local data.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset the marketing studio?"
        description="This clears local studio data and media, then reloads the seeded 90-day calendar."
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetOpen(false)} disabled={resetting}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={resetting}
              onClick={async () => {
                setResetting(true);
                try {
                  await resetStudio();
                  toast('Studio reset to the seeded calendar.');
                  setResetOpen(false);
                } finally {
                  setResetting(false);
                }
              }}
            >
              {resetting ? 'Resetting…' : 'Reset studio data'}
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed">
          Published posts, uploads, generated cards, metrics and notes will be removed from this
          browser. The ERP and billing data are separate and remain untouched. Export a JSON backup
          first if you need the records.
        </p>
      </Dialog>
    </div>
  );
}
