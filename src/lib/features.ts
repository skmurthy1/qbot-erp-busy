function enabled(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true';
}

/** The Marketing Studio, docs and seed calendar are opt-in and off in normal builds. */
export const MARKETING_STUDIO_ENABLED = enabled(import.meta.env.VITE_MARKETING_STUDIO);
