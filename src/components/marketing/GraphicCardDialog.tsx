import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { CardTemplate } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useToast } from '@/components/ui/Toast';
import { CARD_SIZES, renderCard, type CardSize } from '@/lib/marketing/graphics';
import { saveGeneratedAsset } from '@/lib/marketing/media';
import { useMarketing } from '@/state/marketing/MarketingProvider';

const TEMPLATES = [
  { id: 'quote', label: 'Quote' },
  { id: 'stat', label: 'Stat' },
  { id: 'checklist', label: 'Checklist' },
];

const SIZES = [
  { id: 'portrait', label: '1080 × 1350' },
  { id: 'square', label: '1080 × 1080' },
];

export function GraphicCardDialog({
  open,
  onClose,
  hook,
  cta,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  hook: string;
  cta: string;
  onCreated: (assetId: string) => void;
}) {
  const { dispatch } = useMarketing();
  const { toast } = useToast();
  const [template, setTemplate] = useState<CardTemplate>('quote');
  const [size, setSize] = useState<CardSize>('portrait');
  const [statValue, setStatValue] = useState('');
  const [statLabel, setStatLabel] = useState('');
  const [checklist, setChecklist] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = async () => {
    setError('');
    if (template === 'stat') {
      if (!statValue.trim() || !statLabel.trim()) {
        setError('Enter the number and the label it belongs to. No figure is pre-filled.');
        return;
      }
    } else if (!hook.trim()) {
      setError('Add a hook in the composer first; the card uses it as the headline.');
      return;
    }

    setBusy(true);
    try {
      const rendered = await renderCard({
        template,
        size,
        hook,
        cta,
        statValue,
        statLabel,
        checklist: checklist
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 5),
      });
      const asset = await saveGeneratedAsset(
        rendered.blob,
        `CloudBills ${template} card · ${size}`,
        template,
        rendered.width,
        rendered.height,
      );
      dispatch({ type: 'asset/add', assets: [asset] });
      onCreated(asset.id);
      toast('Card generated and attached to this draft.', 'success');
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The card could not be generated.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Generate an on-brand card"
      description="Cream ledger paper, red margin, serif headline. Exported as PNG and stored in this browser."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void create()} disabled={busy}>
            <Sparkles className="size-4" />
            {busy ? 'Rendering…' : 'Generate & attach'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Template
            </p>
            <div className="mt-1.5">
              <SegmentedControl
                items={TEMPLATES}
                value={template}
                onChange={(id) => setTemplate(id as CardTemplate)}
                ariaLabel="Card template"
              />
            </div>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Size
            </p>
            <div className="mt-1.5">
              <SegmentedControl
                items={SIZES}
                value={size}
                onChange={(id) => setSize(id as CardSize)}
                ariaLabel="Card size"
              />
            </div>
          </div>
          <p className="font-mono text-[10px] text-muted-foreground">
            {CARD_SIZES[size].width} × {CARD_SIZES[size].height} px
          </p>
        </div>

        {template === 'stat' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Number" htmlFor="card-stat-value" hint="You supply the figure and its source.">
              <Input
                id="card-stat-value"
                value={statValue}
                onChange={(event) => setStatValue(event.target.value)}
                placeholder="e.g. 2 min"
              />
            </Field>
            <Field label="What it measures" htmlFor="card-stat-label">
              <Input
                id="card-stat-label"
                value={statLabel}
                onChange={(event) => setStatLabel(event.target.value)}
                placeholder="e.g. to record a sale"
              />
            </Field>
          </div>
        ) : null}

        {template === 'checklist' ? (
          <Field label="Checklist lines" htmlFor="card-checklist" hint="Up to five lines. One per line.">
            <textarea
              id="card-checklist"
              value={checklist}
              onChange={(event) => setChecklist(event.target.value)}
              rows={5}
              className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:outline-none"
              placeholder={'Create the sale\nCheck the ledger\nSend the summary'}
            />
          </Field>
        ) : null}

        <div className="rounded-sm border border-border bg-muted/30 px-3 py-2.5">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Headline from the composer
          </p>
          <p className="mt-1 font-serif text-base leading-snug">
            {hook.trim() || 'No hook yet — add one in the composer.'}
          </p>
          {cta.trim() && cta !== 'None' ? (
            <p className="mt-1 text-xs text-muted-foreground">Subline: {cta}</p>
          ) : null}
        </div>

        {error ? <p className="text-xs text-destructive">{error}</p> : null}

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Every card carries “DEMO” and “NEXORA BOOKS · DEMO BUILD”. Never add customer names,
          GSTINs, PANs or figures you cannot source.
        </p>
      </div>
    </Dialog>
  );
}
