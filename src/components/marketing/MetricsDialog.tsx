import { useState } from 'react';
import type { MarketingMetrics, MarketingPost } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { useMarketing } from '@/state/marketing/MarketingProvider';

const FIELDS: { key: keyof Omit<MarketingMetrics, 'enteredAt'>; label: string }[] = [
  { key: 'impressions', label: 'Impressions' },
  { key: 'likes', label: 'Likes' },
  { key: 'comments', label: 'Comments' },
  { key: 'clicks', label: 'Link clicks' },
  { key: 'shares', label: 'Shares' },
];

export function MetricsDialog({
  post,
  open,
  onClose,
}: {
  post: MarketingPost;
  open: boolean;
  onClose: () => void;
}) {
  const { dispatch } = useMarketing();
  const { toast } = useToast();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      FIELDS.map((field) => [
        field.key,
        typeof post.metrics?.[field.key] === 'number' ? String(post.metrics?.[field.key]) : '',
      ]),
    ),
  );
  const [error, setError] = useState('');

  const save = () => {
    const next: MarketingMetrics = { enteredAt: new Date().toISOString() };
    for (const field of FIELDS) {
      const raw = values[field.key]?.trim();
      if (!raw) continue;
      const numeric = Number(raw);
      if (!Number.isFinite(numeric) || numeric < 0) {
        setError(`${field.label} must be zero or a positive number.`);
        return;
      }
      next[field.key] = Math.round(numeric);
    }
    dispatch({ type: 'post/metrics', id: post.id, metrics: next });
    toast('Metrics saved. These are manual entries, not platform analytics.');
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Enter results by hand"
      description="This build has no analytics connection. Anything you enter here is your own record."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save metrics</Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map((field) => (
          <Field key={field.key} label={field.label} htmlFor={`metric-${field.key}`}>
            <Input
              id={`metric-${field.key}`}
              type="number"
              min={0}
              inputMode="numeric"
              value={values[field.key] ?? ''}
              onChange={(event) => {
                setError('');
                setValues((previous) => ({ ...previous, [field.key]: event.target.value }));
              }}
              placeholder="0"
            />
          </Field>
        ))}
      </div>
      {error ? <p className="mt-3 text-xs text-destructive">{error}</p> : null}
      <p className="mt-4 border-t border-border pt-3 text-[11px] leading-relaxed text-muted-foreground">
        Leave a field blank if you do not have the number. Do not paste client books, GSTINs or
        personal data into this record.
      </p>
    </Dialog>
  );
}
