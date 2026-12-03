type FlushHandler = () => Promise<boolean>;

let handler: FlushHandler | null = null;

/** CloudSync installs the writer while a signed-in workspace is open. */
export function setCloudFlush(next: FlushHandler | null) {
  handler = next;
}

/**
 * Wait until the document as it stands now is on the server. Resolves true when there is
 * no cloud writer (offline demo, signed out) so callers can always await it.
 */
export function flushCloud(): Promise<boolean> {
  return handler ? handler() : Promise.resolve(true);
}

/** A confirmation may wait a moment for the row, but never the full transport timeout. */
export function flushCloudWithin(ms = 8_000): Promise<boolean> {
  return Promise.race([
    flushCloud(),
    new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), ms)),
  ]);
}
