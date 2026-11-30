import { useEffect, useRef, useState } from 'react';
import { Check, Film, Image as ImageIcon, Upload } from 'lucide-react';
import type { MarketingAsset } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import { importMediaFiles, formatBytes } from '@/lib/marketing/media';
import { cn } from '@/lib/cn';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import { AssetThumb, EmptyState } from './primitives';

export function MediaPickerDialog({
  open,
  onClose,
  onPick,
  max,
  initialSelected = [],
}: {
  open: boolean;
  onClose: () => void;
  onPick: (ids: string[]) => void;
  max: number;
  initialSelected?: string[];
}) {
  const { state, dispatch } = useMarketing();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string[]>(initialSelected);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'all' | MarketingAsset['kind']>('all');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSelected(initialSelected);
      setSearch('');
      setKind('all');
    }
    // Reset only when the dialog is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const assets = state.assets.filter((asset) => {
    if (kind !== 'all' && asset.kind !== kind) return false;
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return [asset.name, asset.kind, ...asset.tags].join(' ').toLowerCase().includes(needle);
  });

  const toggle = (id: string) => {
    setSelected((previous) => {
      if (previous.includes(id)) return previous.filter((item) => item !== id);
      if (previous.length >= max) {
        toast(`This channel accepts up to ${max} attachment${max === 1 ? '' : 's'}.`, 'error');
        return previous;
      }
      return [...previous, id];
    });
  };

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      const result = await importMediaFiles(files);
      if (result.assets.length > 0) {
        dispatch({ type: 'asset/add', assets: result.assets });
        setSelected((previous) =>
          [...previous, ...result.assets.map((asset) => asset.id)].slice(0, max),
        );
        toast(`${result.assets.length} file${result.assets.length === 1 ? '' : 's'} added.`, 'success');
      }
      for (const error of result.errors) toast(error, 'error');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Attach media"
      description={`Files stay in this browser (IndexedDB). Up to ${max} attachment${max === 1 ? '' : 's'} for this channel.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onPick(selected);
              onClose();
            }}
          >
            Attach {selected.length || 'none'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search the media library"
            className="max-w-xs flex-1"
            aria-label="Search media"
          />
          <div className="w-[150px]">
            <Select
              value={kind}
              onChange={(event) => setKind(event.target.value as typeof kind)}
              aria-label="Filter by type"
            >
              <option value="all">All types</option>
              <option value="image">Images</option>
              <option value="video">Videos</option>
              <option value="generated">Generated cards</option>
            </Select>
          </div>
          <Button variant="secondary" onClick={() => inputRef.current?.click()} disabled={busy}>
            <Upload className="size-4" />
            {busy ? 'Reading…' : 'Upload files'}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
            multiple
            className="sr-only"
            onChange={(event) => void upload(event.target.files)}
          />
        </div>

        {assets.length === 0 ? (
          <EmptyState
            title="No media matches"
            description="Upload a PNG, JPEG, WebP, MP4 or WebM file up to 25 MB."
          />
        ) : (
          <div className="grid max-h-[380px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
            {assets.map((asset) => {
              const active = selected.includes(asset.id);
              return (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => toggle(asset.id)}
                  aria-pressed={active}
                  className={cn(
                    'group relative rounded-sm border p-1.5 text-left transition-colors',
                    active
                      ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                      : 'border-border bg-card hover:border-primary/40',
                  )}
                >
                  <AssetThumb asset={asset} className="aspect-[4/3] w-full" />
                  <p className="mt-1 truncate text-[11px]">{asset.name}</p>
                  <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                    {asset.kind} · {asset.width ?? '?'}×{asset.height ?? '?'} · {formatBytes(asset.bytes)}
                  </p>
                  <span
                    className={cn(
                      'absolute right-2 top-2 inline-flex size-5 items-center justify-center rounded-sm border',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-card text-muted-foreground',
                    )}
                    aria-hidden
                  >
                    {active ? <Check className="size-3.5" /> : null}
                  </span>
                  <span className="absolute left-2 top-2 inline-flex size-5 items-center justify-center rounded-sm bg-card/90 text-muted-foreground">
                    {asset.kind === 'video' ? <Film className="size-3" /> : <ImageIcon className="size-3" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
