import { useEffect, useState, type ReactNode } from 'react';
import { Film, Image as ImageIcon } from 'lucide-react';
import type { MarketingAsset, MarketingChannel, PostStatus } from '@/types/marketing';
import type { CadenceWeek, ChannelMixRow } from '@/state/marketing/selectors';
import type { StatusTone } from '@/lib/marketing/transitions';
import { STATUS_META } from '@/lib/marketing/transitions';
import { channelMeta } from '@/lib/marketing/channels';
import { cn } from '@/lib/cn';
import { getMediaBlob } from '@/lib/marketing/assetStore';
import { formatBytes } from '@/lib/marketing/media';

const TONE_TEXT: Record<StatusTone, string> = {
  muted: 'text-muted-foreground',
  info: 'text-primary',
  success: 'text-brand-green',
  warning: 'text-brand-amber',
  danger: 'text-destructive',
};

const TONE_DOT: Record<StatusTone, string> = {
  muted: 'bg-muted-foreground',
  info: 'bg-primary',
  success: 'bg-brand-green',
  warning: 'bg-brand-amber',
  danger: 'bg-destructive',
};

export function PostStatusDot({
  status,
  showLabel = true,
  className,
}: {
  status: PostStatus;
  showLabel?: boolean;
  className?: string;
}) {
  const meta = STATUS_META[status];
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-xs', TONE_TEXT[meta.tone], className)}
      title={meta.description}
    >
      <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[meta.tone])} aria-hidden />
      {showLabel ? meta.label : null}
    </span>
  );
}

export function ChannelChip({
  channel,
  size = 'sm',
  showTask = true,
  className,
}: {
  channel: MarketingChannel;
  size?: 'sm' | 'md';
  showTask?: boolean;
  className?: string;
}) {
  const meta = channelMeta(channel);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border border-border bg-card px-1.5 py-0.5 text-xs',
        className,
      )}
      title={meta.note}
    >
      <span
        className={cn(
          'inline-flex items-center justify-center rounded-sm bg-primary font-mono font-semibold uppercase text-primary-foreground',
          size === 'sm' ? 'size-4 text-[8px]' : 'size-5 text-[9px]',
        )}
        aria-hidden
      >
        {meta.short}
      </span>
      <span className={size === 'sm' ? 'text-[11px]' : 'text-xs'}>{channel}</span>
      {showTask && meta.kind === 'manual' ? (
        <span className="font-mono text-[8px] uppercase tracking-[0.12em] text-muted-foreground">
          task
        </span>
      ) : null}
    </span>
  );
}

export function SectionHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-3', className)}>
      <div>
        {eyebrow ? (
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            {eyebrow}
          </p>
        ) : null}
        <h2 className={cn('font-serif text-xl leading-tight', eyebrow && 'mt-1')}>{title}</h2>
        {description ? (
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-sm border border-dashed border-border bg-muted/20 px-4 py-10 text-center">
      <p className="font-serif text-lg">{title}</p>
      {description ? (
        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function SimulationBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border border-brand-amber/40 bg-brand-amber/10 px-2 py-1 font-mono text-[9px] uppercase tracking-[0.14em] text-[#7a5a10]',
        className,
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-brand-amber" aria-hidden />
      <span className="truncate">
        Simulation only
        <span className="hidden sm:inline"> · no network calls</span>
      </span>
    </span>
  );
}

export function useAssetObjectUrl(
  asset: MarketingAsset | undefined,
  preferThumb = true,
): string | null {
  const [url, setUrl] = useState<string | null>(asset?.srcUrl ?? null);

  useEffect(() => {
    if (!asset) {
      setUrl(null);
      return;
    }
    if (asset.srcUrl) {
      setUrl(asset.srcUrl);
      return;
    }
    let active = true;
    let objectUrl: string | null = null;
    const key = preferThumb && asset.thumbKey ? asset.thumbKey : asset.id;
    void getMediaBlob(key)
      .then((blob) => {
        if (!active || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [asset, preferThumb]);

  return url;
}

export function AssetThumb({
  asset,
  className,
  videoControls = false,
}: {
  asset: MarketingAsset;
  className?: string;
  videoControls?: boolean;
}) {
  const url = useAssetObjectUrl(asset);
  if (!url) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-sm border border-border bg-muted/40 text-muted-foreground',
          className,
        )}
      >
        {asset.kind === 'video' ? <Film className="size-4" /> : <ImageIcon className="size-4" />}
      </div>
    );
  }
  if (asset.kind === 'video' && videoControls) {
    return (
      <video
        src={url}
        controls
        muted
        playsInline
        className={cn('rounded-sm border border-border bg-black', className)}
      />
    );
  }
  return (
    <img
      src={url}
      alt={asset.name}
      className={cn('rounded-sm border border-border object-cover', className)}
      draggable={false}
    />
  );
}

export function StorageMeter({
  usage,
  quota,
}: {
  usage: number;
  quota: number;
}) {
  const percent = quota > 0 ? Math.min(100, Math.round((usage / quota) * 100)) : 0;
  return (
    <div>
      <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
        <span>Browser media store</span>
        <span>
          {formatBytes(usage)} / {quota ? formatBytes(quota) : 'unknown'}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-sm bg-muted">
        <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function CadenceStrip({ weeks }: { weeks: CadenceWeek[] }) {
  const max = Math.max(1, ...weeks.map((week) => week.total));
  return (
    <div>
      <div className="flex items-end gap-1">
        {weeks.map((week) => {
          const height = Math.max(4, Math.round((week.total / max) * 56));
          const doneHeight = week.total > 0 ? Math.round((week.done / week.total) * height) : 0;
          const phaseColor =
            week.phase === 'Foundation'
              ? 'bg-primary/70'
              : week.phase === 'CA seeding'
                ? 'bg-brand-amber'
                : 'bg-brand-green';
          return (
            <div key={week.week} className="flex flex-1 flex-col items-center gap-1">
              <div
                className="relative w-full overflow-hidden rounded-sm bg-muted"
                style={{ height: 56 }}
                title={`Week ${week.week} · ${week.total} planned · ${week.done} done`}
              >
                <div
                  className="absolute inset-x-0 bottom-0 bg-primary/15"
                  style={{ height }}
                />
                <div
                  className={cn('absolute inset-x-0 bottom-0', phaseColor)}
                  style={{ height: doneHeight }}
                />
              </div>
              <span className="font-mono text-[8px] text-muted-foreground">{week.week}</span>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-primary/70" /> Foundation
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-brand-amber" /> CA seeding
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-brand-green" /> Scale
        </span>
      </div>
    </div>
  );
}

export function ChannelMixBars({ rows }: { rows: ChannelMixRow[] }) {
  const max = Math.max(1, ...rows.map((row) => row.total));
  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <div key={row.channel} className="grid grid-cols-[110px_1fr_54px] items-center gap-2">
          <span className="truncate text-xs">
            {row.channel}
            {row.kind === 'manual' ? (
              <span className="ml-1 font-mono text-[8px] uppercase text-muted-foreground">task</span>
            ) : null}
          </span>
          <div className="h-2 overflow-hidden rounded-sm bg-muted">
            <div
              className={cn('h-full', row.kind === 'social' ? 'bg-primary' : 'bg-brand-amber')}
              style={{ width: `${Math.max(3, (row.total / max) * 100)}%` }}
            />
          </div>
          <span className="text-right font-mono text-[11px] tabular-nums text-muted-foreground">
            {row.done}/{row.total}
          </span>
        </div>
      ))}
    </div>
  );
}

export function KeyValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
      <div className="mt-0.5 text-sm">{children}</div>
    </div>
  );
}
