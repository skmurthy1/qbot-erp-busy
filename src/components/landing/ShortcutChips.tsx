import { SHORTCUTS } from '@/lib/constants';

export function ShortcutChips() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {SHORTCUTS.map((shortcut, index) => (
        <span key={shortcut.key} className="inline-flex items-center gap-2">
          <kbd className="rounded-sm border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-foreground shadow-sm">
            {shortcut.key}
          </kbd>
          <span className="text-[11px] text-muted-foreground">{shortcut.label}</span>
          {index < SHORTCUTS.length - 1 ? (
            <span aria-hidden className="text-xs text-muted-foreground/40">
              ·
            </span>
          ) : null}
        </span>
      ))}
    </div>
  );
}
