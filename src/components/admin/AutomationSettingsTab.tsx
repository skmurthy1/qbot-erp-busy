import { Copy, MessageCircle, Plus, Save, Send, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input, inputClasses } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, ReminderRule } from '@/types/admin';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/id';
import { formatINR } from '@/lib/money';
import { buildManualReminder } from '@/lib/reminders';
import { buildUpiLink } from '@/lib/whatsapp';
import { clampNumber, toInteger } from '@/lib/validation';
import {
  copyToClipboard,
  openExternal,
} from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { planFor } from '@/state/selectors';

const PLACEHOLDERS = ['{client_name}', '{plan_name}', '{due_date}', '{amount}', '{payment_link}'];

function SectionHeader({
  title,
  description,
  dirty,
  onSave,
  saveLabel = 'Save',
}: {
  title: string;
  description: string;
  dirty: boolean;
  onSave: () => void;
  saveLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
      <div>
        <h3 className="font-serif text-base">{title}</h3>
        <p className="mt-0.5 max-w-[56ch] text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {dirty ? (
          <span
            aria-label="Unsaved changes"
            className="size-1.5 rounded-full bg-brand-amber"
          />
        ) : null}
        <Button size="sm" variant={dirty ? 'primary' : 'secondary'} disabled={!dirty} onClick={onSave}>
          <Save className="size-3.5" />
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}

export function AutomationSettingsTab({ today }: { today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [rules, setRules] = useState<ReminderRule[]>(() =>
    state.rules.map((rule) => ({ ...rule })),
  );
  const [templateBody, setTemplateBody] = useState(state.template.body);
  const [upiId, setUpiId] = useState(state.settings.upiId);
  const [payeeName, setPayeeName] = useState(state.settings.payeeName);
  const [autoTrialExpiry, setAutoTrialExpiry] = useState(state.settings.autoTrialExpiry);
  const [autoDeactivateExpired, setAutoDeactivateExpired] = useState(
    state.settings.autoDeactivateExpired,
  );
  const [autoReminders, setAutoReminders] = useState(state.settings.autoReminders);
  const [grace, setGrace] = useState(String(state.settings.gracePeriodDays));
  const [testOpen, setTestOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const rulesDirty = JSON.stringify(rules) !== JSON.stringify(state.rules);
  const templateDirty = templateBody !== state.template.body;
  const paymentDirty =
    upiId !== state.settings.upiId || payeeName !== state.settings.payeeName;
  const lifecycleDirty =
    autoTrialExpiry !== state.settings.autoTrialExpiry ||
    autoDeactivateExpired !== state.settings.autoDeactivateExpired ||
    autoReminders !== state.settings.autoReminders ||
    toInteger(grace, 0) !== state.settings.gracePeriodDays;

  const sampleClient = useMemo(
    () => state.clients.find((client) => client.id === 'cl-sunrise') ?? state.clients[0],
    [state.clients],
  );
  const samplePlan = sampleClient ? planFor(state, sampleClient) : state.plans[0];

  const preview = useMemo(() => {
    if (!sampleClient) return null;
    return buildManualReminder(
      sampleClient,
      samplePlan,
      { ...state.settings, upiId, payeeName },
      templateBody,
      today,
    );
  }, [sampleClient, samplePlan, state.settings, upiId, payeeName, templateBody, today]);

  const upiLink = buildUpiLink(
    upiId.trim() || 'nexora@upi',
    payeeName.trim() || 'Nexora Softwares',
    999,
    `Nexora Books ${samplePlan.name}`,
  );

  const insertToken = (token: string) => {
    const element = textareaRef.current;
    if (!element) {
      setTemplateBody((body) => body + token);
      return;
    }
    const start = element.selectionStart ?? templateBody.length;
    const end = element.selectionEnd ?? start;
    const next = templateBody.slice(0, start) + token + templateBody.slice(end);
    setTemplateBody(next);
    window.requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const saveRules = () => {
    if (rules.length === 0) {
      toast('Keep at least one reminder rule, or turn reminders off instead.', 'error');
      return;
    }
    const next = rules.map((rule, index) => ({
      ...rule,
      offsetDays: clampNumber(toInteger(String(rule.offsetDays), 0), -30, 30),
      label: rule.label.trim() || `Reminder ${index + 1}`,
    }));
    dispatch({ type: 'rules/update', rules: next });
    setRules(next);
    toast('Reminder rules saved', 'success');
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-5">
        <section className="rounded-sm border border-border bg-card xl:col-span-2">
          <SectionHeader
            title="Reminder rules"
            description="Offsets relative to the trial or due date. Each rule fires once per period; sent rules enter the dispatch log."
            dirty={rulesDirty}
            onSave={saveRules}
            saveLabel="Save rules"
          />
          <div className="divide-y divide-border">
            {rules.map((rule) => (
              <div key={rule.id} className="px-4 py-3">
                <div className="flex items-start gap-3">
                  <div className="w-20 shrink-0">
                    <label
                      htmlFor={`${rule.id}-offset`}
                      className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
                    >
                      Offset
                    </label>
                    <div className="mt-1 flex items-center gap-1">
                      <Input
                        id={`${rule.id}-offset`}
                        type="number"
                        min={-30}
                        max={30}
                        value={rule.offsetDays}
                        onChange={(event) =>
                          setRules((previous) =>
                            previous.map((entry) =>
                              entry.id === rule.id
                                ? { ...entry, offsetDays: toInteger(event.target.value, 0) }
                                : entry,
                            ),
                          )
                        }
                        className="h-9 font-mono text-xs tabular-nums"
                      />
                      <span className="font-mono text-[9px] uppercase text-muted-foreground">d</span>
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor={`${rule.id}-label`}
                      className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
                    >
                      Label
                    </label>
                    <Input
                      id={`${rule.id}-label`}
                      value={rule.label}
                      onChange={(event) =>
                        setRules((previous) =>
                          previous.map((entry) =>
                            entry.id === rule.id ? { ...entry, label: event.target.value } : entry,
                          ),
                        )
                      }
                      className="mt-1 h-9 text-xs"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${rule.label}`}
                    title="Remove rule"
                    onClick={() => setRules((previous) => previous.filter((entry) => entry.id !== rule.id))}
                    className="mt-5 rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
                <div className="mt-2 flex items-center justify-between gap-3 pl-[5.5rem]">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    {rule.offsetDays === 0
                      ? 'Fires on the due date'
                      : rule.offsetDays > 0
                        ? `${rule.offsetDays} days before due`
                        : `${Math.abs(rule.offsetDays)} days after due`}
                  </span>
                  <Switch
                    checked={rule.enabled}
                    onCheckedChange={(checked) =>
                      setRules((previous) =>
                        previous.map((entry) =>
                          entry.id === rule.id ? { ...entry, enabled: checked } : entry,
                        ),
                      )
                    }
                    label="Enabled"
                    className="items-center gap-2"
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="border-t border-border px-4 py-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setRules((previous) => [
                  ...previous,
                  { id: uid('rule'), offsetDays: 7, label: '7 days before due', enabled: true },
                ])
              }
            >
              <Plus className="size-3.5" />
              Add rule
            </Button>
          </div>
        </section>

        <section className="rounded-sm border border-border bg-card xl:col-span-3">
          <SectionHeader
            title="WhatsApp template"
            description="Click a placeholder to insert it at the cursor. Messages open WhatsApp with the text pre-filled."
            dirty={templateDirty}
            onSave={() => {
              if (!templateBody.trim()) {
                toast('Template cannot be empty', 'error');
                return;
              }
              dispatch({ type: 'template/update', body: templateBody });
              toast('WhatsApp template saved', 'success');
            }}
            saveLabel="Save template"
          />
          <div className="space-y-3 px-4 py-3.5">
            <div className="flex flex-wrap gap-1.5">
              {PLACEHOLDERS.map((token) => (
                <button
                  key={token}
                  type="button"
                  onClick={() => insertToken(token)}
                  className="rounded-sm border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground/80 transition-colors hover:border-primary/40 hover:text-primary"
                >
                  {token}
                </button>
              ))}
            </div>
            <textarea
              ref={textareaRef}
              rows={4}
              value={templateBody}
              aria-label="WhatsApp message template"
              onChange={(event) => setTemplateBody(event.target.value)}
              className={cn(inputClasses(), 'h-auto resize-y py-2 text-xs leading-relaxed')}
            />
            <div className="rounded-sm border border-border bg-muted/30 px-3 py-2.5">
              <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                Preview · {sampleClient ? sampleClient.businessName : 'sample client'}
              </p>
              <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed">
                {preview?.message ?? 'Add a client workspace to preview this template.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => setTestOpen(true)}>
                <Send className="size-3.5" />
                Test message
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const ok = await copyToClipboard(templateBody);
                  toast(ok ? 'Template copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
                }}
              >
                <Copy className="size-3.5" />
                Copy template
              </Button>
            </div>
          </div>
        </section>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <section className="rounded-sm border border-border bg-card">
          <SectionHeader
            title="Payment details"
            description="Used to build the UPI payment link inside every reminder."
            dirty={paymentDirty}
            onSave={() => {
              if (!upiId.trim() || !payeeName.trim()) {
                toast('UPI ID and payee name are required', 'error');
                return;
              }
              dispatch({
                type: 'settings/update',
                patch: { upiId: upiId.trim(), payeeName: payeeName.trim() },
              });
              toast('Payment details saved', 'success');
            }}
          />
          <div className="grid gap-3 px-4 py-3.5 sm:grid-cols-2">
            <Field label="UPI ID" htmlFor="upi-id">
              <Input
                id="upi-id"
                value={upiId}
                onChange={(event) => setUpiId(event.target.value)}
                className="font-mono text-xs"
              />
            </Field>
            <Field label="Payee name" htmlFor="payee-name">
              <Input
                id="payee-name"
                value={payeeName}
                onChange={(event) => setPayeeName(event.target.value)}
                className="text-xs"
              />
            </Field>
            <div className="sm:col-span-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Link preview · {formatINR(999)} sample
              </p>
              <p className="mt-1 break-all rounded-sm bg-muted/50 px-2.5 py-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
                {upiLink}
              </p>
            </div>
          </div>
        </section>

        <section className="rounded-sm border border-border bg-card">
          <SectionHeader
            title="Lifecycle"
            description="Checks run once when the app loads and whenever you press Run checks now."
            dirty={lifecycleDirty}
            onSave={() => {
              dispatch({
                type: 'settings/update',
                patch: {
                  autoTrialExpiry,
                  autoDeactivateExpired,
                  autoReminders,
                  gracePeriodDays: clampNumber(toInteger(grace, 0), 0, 30),
                },
              });
              setGrace(String(clampNumber(toInteger(grace, 0), 0, 30)));
              toast('Automation settings saved', 'success');
            }}
          />
          <div className="space-y-4 px-4 py-3.5">
            <Switch
              checked={autoTrialExpiry}
              onCheckedChange={setAutoTrialExpiry}
              label="Deactivate ended trials"
              description="Trial workspaces are switched off when the trial date passes."
            />
            <Switch
              checked={autoDeactivateExpired}
              onCheckedChange={setAutoDeactivateExpired}
              label="Deactivate overdue subscriptions"
              description="Paid subscriptions are switched off after the grace period. Payment-pending clients are exempt."
            />
            <Switch
              checked={autoReminders}
              onCheckedChange={setAutoReminders}
              label="Build the reminder queue"
              description="Derives daily candidates from the rules. Sending stays manual."
            />
            <Field label="Grace period · days" htmlFor="grace-days">
              <div className="flex items-center gap-2">
                <Input
                  id="grace-days"
                  type="number"
                  min={0}
                  max={30}
                  value={grace}
                  onChange={(event) => setGrace(event.target.value)}
                  className="w-24 font-mono tabular-nums"
                />
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  days after expiry
                </span>
              </div>
            </Field>
          </div>
        </section>
      </div>

      <Dialog
        open={testOpen && Boolean(preview)}
        onClose={() => setTestOpen(false)}
        title="Test WhatsApp message"
        description={
          sampleClient
            ? `${sampleClient.businessName} · +${preview?.phone ?? sampleClient.mobile}`
            : undefined
        }
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                if (!preview) return;
                const ok = await copyToClipboard(preview.message);
                toast(ok ? 'Message copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
              }}
            >
              <Copy className="size-3.5" />
              Copy message
            </Button>
            <Button
              size="sm"
              disabled={!preview?.waUrl}
              onClick={() => {
                if (!preview?.waUrl) return;
                openExternal(preview.waUrl);
                setTestOpen(false);
              }}
            >
              <MessageCircle className="size-3.5" />
              Open WhatsApp
            </Button>
          </>
        }
      >
        {preview ? (
          <>
            <div className="rounded-sm border border-border bg-muted/40 px-3.5 py-3">
              <p className="whitespace-pre-wrap text-sm leading-relaxed">{preview.message}</p>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div>
                <dt className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                  Due date
                </dt>
                <dd className="mt-0.5 font-mono">{preview.dueDate}</dd>
              </div>
              <div>
                <dt className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                  Amount
                </dt>
                <dd className="mt-0.5 font-mono">{formatINR(preview.amount)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
              Demo only — opening WhatsApp requires a logged-in WhatsApp Web session. The
              dispatch log is not updated by test messages.
            </p>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}
