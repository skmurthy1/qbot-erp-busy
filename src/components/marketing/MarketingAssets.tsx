import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Film, Image as ImageIcon, Trash2, Upload } from 'lucide-react';
import type { MarketingAsset } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useToast } from '@/components/ui/Toast';
import {
  mediaStorageEstimate,
  type StorageEstimate,
} from '@/lib/marketing/assetStore';
import {
  MAX_MEDIA_BYTES,
  deleteAssetBlobs,
  downloadAsset,
  formatBytes,
  importMediaFiles,
} from '@/lib/marketing/media';
import { cn } from '@/lib/cn';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import {
  AssetThumb,
  EmptyState,
  SectionHeader,
  StorageMeter,
} from './primitives';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Videos' },
  { id: 'generated', label: 'Cards' },
];

export function MarketingAssets() {
  const { state, dispatch } = useMarketing();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<MarketingAsset | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MarketingAsset | null>(null);
  const [storage, setStorage] = useState<StorageEstimate | null>(null);

  useEffect(() => {
    let active = true;
    void mediaStorageEstimate().then((estimate) => {
      if (active) setStorage(estimate);
    });
    return () => {
      active = false;
    };
  }, [state.assets.length]);

  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const post of state.posts) {
      for (const id of post.mediaIds) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [state.posts]);

  const assets = state.assets.filter((asset) => {
    if (filter !== 'all' && asset.kind !== filter) return false;
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return [asset.name, asset.kind, ...asset.tags].join(' ').toLowerCase().includes(needle);
  });

  const ingest = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      const result = await importMediaFiles(files);
      if (result.assets.length > 0) {
        dispatch({ type: 'asset/add', assets: result.assets });
        toast(
          `${result.assets.length} file${result.assets.length === 1 ? '' : 's'} added to the local library.`,
          'success',
        );
      }
      for (const error of result.errors) toast(error, 'error');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const remove = async (asset: MarketingAsset) => {
    await deleteAssetBlobs(asset);
    dispatch({ type: 'asset/delete', id: asset.id });
    setPendingDelete(null);
    toast('Asset removed from this browser.');
  };

  return (
    <div className="space-y-4">
      <SectionHeader
        eyebrow="Local media"
        title="Asset library"
        description="Uploads and generated cards stay in IndexedDB. Nothing is uploaded to a social platform or a server."
        actions={
          <Button size="sm" onClick={() => inputRef.current?.click()} disabled={busy}>
            <Upload className="size-3.5" />
            {busy ? 'Reading files…' : 'Upload media'}
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void ingest(event.dataTransfer.files);
          }}
          className={cn(
            'flex min-h-[120px] flex-col items-center justify-center rounded-sm border border-dashed px-4 py-6 text-center transition-colors',
            dragging ? 'border-primary bg-primary/5' : 'border-border bg-muted/20',
          )}
        >
          <Upload className="size-5 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium">Drop images or videos here</p>
          <p className="mt-1 max-w-md text-xs text-muted-foreground">
            PNG, JPEG, WebP, MP4 or WebM · up to {formatBytes(MAX_MEDIA_BYTES)} each. Thumbnails are
            generated in the browser.
          </p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => inputRef.current?.click()}>
            Choose files
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
            multiple
            className="sr-only"
            onChange={(event) => void ingest(event.target.files)}
          />
        </div>

        <div className="rounded-sm border border-border bg-card px-4 py-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Storage
          </p>
          <div className="mt-2">
            <StorageMeter usage={storage?.usage ?? 0} quota={storage?.quota ?? 0} />
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            {state.assets.length} assets · {formatBytes(state.assets.reduce((sum, asset) => sum + asset.bytes, 0))} of
            known file size. Clearing browser storage removes uploads permanently.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          items={FILTERS}
          value={filter}
          onChange={setFilter}
          ariaLabel="Filter assets by type"
        />
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            {assets.length} of {state.assets.length}
          </span>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name or tag"
            className="h-8 w-[210px]"
            aria-label="Search assets"
          />
        </div>
      </div>

      {assets.length === 0 ? (
        <EmptyState
          title="No assets match"
          description="Upload a file, generate a card from the composer, or clear the filter."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {assets.map((asset) => {
            const used = usage.get(asset.id) ?? 0;
            return (
              <article key={asset.id} className="flex flex-col rounded-sm border border-border bg-card">
                <button
                  type="button"
                  onClick={() => setPreview(asset)}
                  className="block text-left"
                  aria-label={`Preview ${asset.name}`}
                >
                  <AssetThumb asset={asset} className="aspect-[4/3] w-full rounded-b-none border-0" />
                </button>
                <div className="flex flex-1 flex-col gap-1 px-3 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="line-clamp-1 text-xs font-medium">{asset.name}</p>
                    <span className="mt-0.5 shrink-0 text-muted-foreground">
                      {asset.kind === 'video' ? <Film className="size-3.5" /> : <ImageIcon className="size-3.5" />}
                    </span>
                  </div>
                  <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                    {asset.kind} · {asset.width ?? '?'}×{asset.height ?? '?'} · {formatBytes(asset.bytes)}
                    {asset.durationMs ? ` · ${Math.round(asset.durationMs / 1000)}s` : ''}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {asset.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[8px] uppercase tracking-[0.1em] text-muted-foreground"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <p
                    className={cn(
                      'mt-0.5 font-mono text-[9px] uppercase tracking-[0.1em]',
                      used > 0 ? 'text-primary' : 'text-muted-foreground',
                    )}
                  >
                    {used > 0 ? `Used by ${used} post${used === 1 ? '' : 's'}` : 'Unused'}
                  </p>
                  <div className="mt-auto flex flex-wrap gap-1 pt-2">
                    <Button variant="ghost" size="sm" onClick={() => setPreview(asset)}>
                      Preview
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void downloadAsset(asset).catch((caught: unknown) =>
                          toast(
                            caught instanceof Error ? caught.message : 'Download failed.',
                            'error',
                          ),
                        );
                      }}
                    >
                      <Download className="size-3.5" />
                      Save
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setPendingDelete(asset)}>
                      <Trash2 className="size-3.5" />
                      Delete
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Dialog
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={preview?.name ?? 'Asset'}
        description={
          preview
            ? `${preview.kind} · ${preview.mime} · ${preview.width ?? '?'}×${preview.height ?? '?'} · ${formatBytes(preview.bytes)}`
            : undefined
        }
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPreview(null)}>
              Close
            </Button>
            {preview ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void downloadAsset(preview).catch(() => toast('Download failed.', 'error'));
                }}
              >
                <Download className="size-4" />
                Download
              </Button>
            ) : null}
          </>
        }
      >
        {preview ? (
          <div className="space-y-3">
            <AssetThumb
              asset={preview}
              videoControls={preview.kind === 'video'}
              className="max-h-[420px] w-full object-contain"
            />
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <p>
                <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  Created
                </span>
                <br />
                {new Date(preview.createdAt).toLocaleString('en-IN')}
              </p>
              <p>
                <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                  Used by
                </span>
                <br />
                {(usage.get(preview.id) ?? 0) || 'No posts yet'}
              </p>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {preview.srcUrl
                ? 'This is a bundled seed image shipped with the demo.'
                : 'This file lives in this browser only. Exporting the studio JSON does not include media files.'}
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title="Delete this asset?"
        description="The file is removed from this browser. Posts that use it keep their copy but lose the media."
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingDelete(null)}>
              Keep asset
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (pendingDelete) void remove(pendingDelete);
              }}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        {pendingDelete ? (
          <div className="space-y-2 text-sm">
            <p className="font-medium">{pendingDelete.name}</p>
            <p className="text-xs text-muted-foreground">
              {usage.get(pendingDelete.id)
                ? `Used by ${usage.get(pendingDelete.id)} post${usage.get(pendingDelete.id) === 1 ? '' : 's'}. Those posts will show a missing-media warning.`
                : 'This asset is not used by any post.'}
            </p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
