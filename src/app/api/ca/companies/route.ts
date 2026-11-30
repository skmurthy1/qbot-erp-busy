// GET /api/ca/companies — the Switch To picker (blueprint UI-012).
//
// The company list is needed the moment a CA presses Ctrl+G, on any screen, and
// nowhere else. Loading it in a layout would run the practice query on every page
// view; loading it here means the overlay opens instantly on the second press and
// the first press costs one small request. Tenancy is the same rule the console
// uses: a CA-side user only ever sees their own CA firm's clients.
import { getSession } from '@/lib/server/session';
import { listPracticeCompanies } from '@/lib/server/firmService';

export async function GET() {
  const session = await getSession();
  if (!session) return Response.json({ error: 'Sign in first' }, { status: 401 });
  if (session.role !== 'ca_admin' && session.role !== 'ca_staff') {
    // A client login has one company, so there is nothing to switch between and no
    // list to hand out. 403 rather than an empty array: the shell should not render
    // a picker that can never have an option in it.
    return Response.json({ error: 'Your login belongs to one company' }, { status: 403 });
  }
  const companies = await listPracticeCompanies(session.caFirmId, session.userId);
  return Response.json({ companies });
}
