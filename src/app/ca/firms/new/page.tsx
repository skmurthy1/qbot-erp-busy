import { requireCaUser } from '@/lib/server/session';
import { INDIAN_STATES } from '@/lib/domain/states';
import { createFirmAction } from '../../actions';

export default async function NewFirmPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  await requireCaUser();
  const { error } = await searchParams;
  return (
    <main className="page">
      <h1>New client firm</h1>
      <p className="muted small">
        Masters (groups, system ledgers, units) are seeded automatically. The owner login you issue
        here sees only this firm.
      </p>
      {error ? <div className="error-box">{error}</div> : null}
      <form action={createFirmAction} className="stack">
        <label>
          Firm name *
          <input name="name" required placeholder="Sharma Electronics Pvt Ltd" autoFocus />
        </label>
        <div className="row-grid">
          <label>
            GSTIN
            <input name="gstin" placeholder="27ABCDE1234F1Z5" />
          </label>
          <label>
            PAN
            <input name="pan" placeholder="ABCDE1234F" />
          </label>
        </div>
        <div className="row-grid">
          <label>
            State (place of business) *
            <select name="stateCode" defaultValue="27">
              {INDIAN_STATES.map((state) => (
                <option key={state.code} value={state.code}>
                  {state.code} · {state.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Opening bank balance (₹)
            <input name="bankOpening" type="number" min="0" step="0.01" defaultValue="0" />
          </label>
        </div>
        <label>
          Address
          <input name="address" placeholder="Shop 12, Laxmi Market, Mumbai 400058" />
        </label>
        <div className="row-grid">
          <label>
            Email
            <input name="email" type="email" placeholder="accounts@sharma.test" />
          </label>
          <label>
            Phone
            <input name="phone" placeholder="98200…" />
          </label>
        </div>
        <h2>Owner login (optional)</h2>
        <div className="row-grid">
          <label>
            Owner email
            <input name="ownerEmail" type="email" placeholder="owner@sharma.test" />
          </label>
          <label>
            Owner display name
            <input name="ownerName" placeholder="Anil Sharma" />
          </label>
        </div>
        <p className="muted small">A generated password is shown once after creation.</p>
        <div>
          <button type="submit" className="primary">
            Create firm
          </button>{' '}
          <a className="button" href="/ca">
            Cancel
          </a>
        </div>
      </form>
    </main>
  );
}
