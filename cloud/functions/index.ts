// Nexora Books — the cloud edge of the deployed site.
//
// Accounts are owned by this application, not by the platform: registration,
// PBKDF2 password derivation, database-backed sessions and workspace ownership
// all live here. ctx.user is deliberately never read, so a public site can still
// hand each visitor their own account, and a browser-supplied user id can never
// impersonate anyone.
//
// forwardApplicationCredentials keeps this Function's own __Host- session cookie
// intact; the platform still strips its own cookies before the request arrives.
import { createSiteContext, createDatabaseClient, errorResponse } from './_qoder/backend.mjs';
import { createApplication } from './router.mjs';

const handle = createApplication({ db: createDatabaseClient() });

Deno.serve(async (request) => {
  let context;
  try {
    context = createSiteContext(request, { forwardApplicationCredentials: true });
    return await handle(context);
  } catch (error) {
    return errorResponse(error, context?.requestId);
  }
});
