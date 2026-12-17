import { useEffect, useState } from 'react';

/**
 * Vite raises `vite:preloadError` when a lazily imported chunk cannot be fetched —
 * the usual cause is a release deployed while this tab stayed open, since the
 * server now serves different hashed names. Nothing in the old tab can recover
 * the missing chunk, but a reload of the current release can.
 */
export function UpdateBanner() {
  const [stale, setStale] = useState(false);

  useEffect(() => {
    // The event is left uncancelled: cancelling it makes Vite resolve the failed
    // import as an empty module, which hides the real error from the caller.
    const onPreloadError = () => setStale(true);
    window.addEventListener('vite:preloadError', onPreloadError);
    return () => window.removeEventListener('vite:preloadError', onPreloadError);
  }, []);

  if (!stale) return null;

  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-[80] flex flex-wrap items-center justify-center gap-3 border-b border-border bg-card px-4 py-2 text-sm shadow-lg"
    >
      <span>A new version of CloudBills is live. Reload to continue.</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-sm bg-primary px-3 py-1 text-primary-foreground hover:bg-primary/90"
      >
        Reload
      </button>
    </div>
  );
}
