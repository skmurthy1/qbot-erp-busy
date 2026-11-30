// GET /api/firms/[code]/backup — download the company backup bundle
// (blueprint ch42). Authenticated via session cookie; CA-side users may
// download any of their firms' bundles, client users only their own firm.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { clientFirms } from '@/db/schema';
import { getSession } from '@/lib/server/session';
import { exportBundle, BackupError } from '@/lib/server/backupService';
import { todayLocal } from '@/lib/domain/date';

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const session = await getSession();
  if (!session) {
    return Response.json({ error: 'Sign in first' }, { status: 401 });
  }

  const [firm] = await db
    .select({ id: clientFirms.id, caFirmId: clientFirms.caFirmId })
    .from(clientFirms)
    .where(eq(clientFirms.code, code));
  if (!firm) return Response.json({ error: 'Unknown firm' }, { status: 404 });

  const caSide = session.role === 'ca_admin' || session.role === 'ca_staff';
  const allowed = caSide ? firm.caFirmId === session.caFirmId : session.defaultClientFirmId === firm.id;
  if (!allowed) return Response.json({ error: 'Not allowed' }, { status: 403 });

  try {
    const bundle = await exportBundle(firm.id);
    return new Response(bundle, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="nexora-backup-${code}-${todayLocal()}.json"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof BackupError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
