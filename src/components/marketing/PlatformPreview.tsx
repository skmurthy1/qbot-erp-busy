import type { MarketingAsset, MarketingChannel } from '@/types/marketing';
import { channelMeta, composeText } from '@/lib/marketing/channels';
import { cn } from '@/lib/cn';
import { useAssetObjectUrl } from './primitives';

function PreviewMedia({ asset }: { asset: MarketingAsset }) {
  const url = useAssetObjectUrl(asset, false);
  if (!url) {
    return (
      <div className="flex aspect-[4/5] items-center justify-center border-y border-border bg-muted/50 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        {asset.kind === 'video' ? 'Video' : 'Image'} loading
      </div>
    );
  }
  if (asset.kind === 'video') {
    return (
      <video
        src={url}
        muted
        playsInline
        controls
        className="max-h-[360px] w-full border-y border-border bg-black object-contain"
      />
    );
  }
  return (
    <img
      src={url}
      alt={asset.name}
      className="max-h-[360px] w-full border-y border-border object-contain"
    />
  );
}

export function PlatformPreview({
  channel,
  hook,
  caption,
  cta,
  hashtags,
  assets,
  linkUrl,
  handle,
}: {
  channel: MarketingChannel;
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
  assets: MarketingAsset[];
  linkUrl?: string;
  handle?: string;
}) {
  const meta = channelMeta(channel);
  const text = composeText({ hook, caption, cta, hashtags });
  const over = text.length - meta.maxChars;
  const isManual = meta.kind === 'manual';

  return (
    <div className="rounded-sm border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-2">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
          {isManual ? 'Task preview' : `${channel} preview`}
        </p>
        <p
          className={cn(
            'font-mono text-[10px] tabular-nums',
            over > 0 ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {text.length} / {meta.maxChars}
        </p>
      </div>

      <div className="px-3.5 py-3">
        <div className="flex items-start gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-primary font-mono text-[11px] font-semibold uppercase text-primary-foreground">
            nx
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium leading-tight">Nexora Books (demo)</p>
            <p className="font-mono text-[10px] text-muted-foreground">
              {handle ?? `@${meta.utmSource}.demo`} · {isManual ? 'manual task' : 'simulated account'}
            </p>
          </div>
        </div>

        <div className="mt-3 space-y-2.5">
          {hook.trim() ? (
            <p className="font-serif text-base leading-snug">{hook.trim()}</p>
          ) : null}
          {caption.trim() ? (
            <p className="whitespace-pre-line text-sm leading-relaxed text-foreground/90">
              {caption.trim()}
            </p>
          ) : null}
          {cta.trim() && cta !== 'None' ? (
            <p className="text-sm font-medium text-primary">{cta.trim()}</p>
          ) : null}
          {hashtags.length > 0 ? (
            <p className="text-xs text-primary">{hashtags.join(' ')}</p>
          ) : null}
          {!hook.trim() && !caption.trim() ? (
            <p className="text-sm italic text-muted-foreground">
              Start typing to preview the post.
            </p>
          ) : null}
        </div>
      </div>

      {assets.length > 0 ? (
        <div className="space-y-px">
          {assets.slice(0, 2).map((asset) => (
            <PreviewMedia key={asset.id} asset={asset} />
          ))}
          {assets.length > 2 ? (
            <p className="border-t border-border px-3.5 py-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
              +{assets.length - 2} more attached
            </p>
          ) : null}
        </div>
      ) : null}

      {linkUrl ? (
        <div className="border-t border-border px-3.5 py-2.5">
          <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
            Link card
          </p>
          <p className="mt-0.5 truncate text-xs text-primary">{linkUrl}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3.5 py-2">
        <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
          No likes, reach or engagement are invented
        </p>
        {over > 0 ? (
          <p className="text-[10px] text-destructive">{over} characters over the limit</p>
        ) : null}
      </div>
    </div>
  );
}
