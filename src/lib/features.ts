function enabled(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true';
}

/** The Marketing Studio, docs and seed calendar are opt-in and off in normal builds. */
export const MARKETING_STUDIO_ENABLED = enabled(import.meta.env.VITE_MARKETING_STUDIO);

/**
 * Google's OAuth web client id for Drive backups. A client id is public — it identifies the site to
 * Google and grants nothing by itself — so it belongs in the build, never in the server's secret store.
 * Without it the Drive panels say the feature is not set up instead of offering a button that cannot work.
 */
export const DRIVE_CLIENT_ID: string = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
