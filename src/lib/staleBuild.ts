/**
 * A tab keeps the chunk names of the release that loaded it, but the server only
 * serves the current release. Any lazy import from an older tab fails this way;
 * the cure is a reload, so the app can say that instead of a generic error.
 */
const MODULE_LOAD_FAILURE =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|failed to load module script|unable to preload css|loading chunk \d+ failed/i;

export function isStaleBuildError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return MODULE_LOAD_FAILURE.test(message);
}
