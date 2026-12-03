// The cloud workspace: one JSON document per account, protected by an integer row
// version. A save only lands when the version the client last read is still the
// version in the table, so a second device never silently overwrites the first.
import { AppError, rows } from './http.mjs';

export async function loadWorkspace(db, userId) {
  const found = rows(await db.from('workspaces')
    .select('doc,version,updated_at').eq('user_id', userId).limit(1));
  if (found.length !== 1) return null;
  const row = found[0];
  if (typeof row.doc !== 'string' || !Number.isSafeInteger(row.version)) {
    throw new AppError('document_unreadable', 503);
  }
  let doc;
  try {
    doc = JSON.parse(row.doc);
  } catch {
    throw new AppError('document_unreadable', 503);
  }
  return { doc, version: row.version, updatedAt: row.updated_at };
}

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const number = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.abs(parsed) : 0;
};
const optionalNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.abs(parsed) : null;
};
const flag = (value) => (value === true || value === 1 ? 1 : 0);

/**
 * The workspace document remains the book of record; `account_masters` is a flat,
 * queryable projection of its ledger masters. It is rebuilt from the saved document
 * on every write, so the table can never drift from the accounts the vouchers use.
 */
export function accountRowsFromDoc(doc, userId) {
  const erpData = doc?.erpData && typeof doc.erpData === 'object' ? doc.erpData : {};
  const out = [];
  for (const [clientId, dataset] of Object.entries(erpData)) {
    const accounts = Array.isArray(dataset?.accounts) ? dataset.accounts : [];
    for (const account of accounts) {
      if (!account || typeof account.name !== 'string' || !account.name.trim()) continue;
      if (typeof account.group !== 'string' || !account.group) continue;
      const profile = account.profile && typeof account.profile === 'object' ? account.profile : {};
      const bank = account.bank && typeof account.bank === 'object' ? account.bank : {};
      out.push({
        user_id: userId,
        client_id: String(clientId),
        id: String(account.id ?? `${clientId}:${account.name}`),
        name: account.name.trim(),
        ledger_group: account.group,
        alias: text(account.alias),
        print_name: text(profile.printName),
        opening_balance: number(account.openingBalance),
        opening_type: account.openingType === 'cr' ? 'cr' : 'dr',
        previous_year_balance: optionalNumber(profile.previousYearBalance),
        previous_year_type:
          profile.previousYearType === 'cr' ? 'cr' : profile.previousYearType === 'dr' ? 'dr' : null,
        address1: text(profile.address1),
        address2: text(profile.address2),
        address3: text(profile.address3),
        address4: text(profile.address4),
        country: text(profile.country),
        state: text(profile.state),
        state_code: text(account.stateCode),
        dealer_type: text(profile.dealerType),
        gstin: text(account.gstin),
        aadhaar_no: text(profile.aadhaar),
        tin: text(profile.tin),
        ward: text(profile.ward),
        it_pan: text(profile.pan),
        email: text(profile.email),
        mobile: text(profile.mobile ?? account.phone),
        whatsapp: text(profile.whatsapp),
        tel: text(profile.tel),
        fax: text(profile.fax),
        contact_person: text(profile.contactPerson),
        transport: text(profile.transport),
        station: text(profile.station),
        pin_code: text(profile.pinCode),
        distance_km: optionalNumber(profile.distanceKm),
        cst_no: text(profile.cstNo),
        lst_no: text(profile.lstNo),
        lbt_no: text(profile.lbtNo),
        ie_code: text(profile.ieCode),
        bank_name: text(bank.bankName),
        bank_account_no: text(bank.accountNo),
        swift_code: text(profile.swiftCode),
        ifsc_code: text(bank.ifsc),
        enable_email_query: flag(profile.enableEmailQuery),
        enable_sms_query: flag(profile.enableSmsQuery),
        notes: text(profile.notes),
        extra_json: Array.isArray(profile.extraFields) && profile.extraFields.length
          ? JSON.stringify(profile.extraFields)
          : null,
      });
    }
  }
  return out;
}

export async function syncAccountMasters(db, userId, doc, now = Date.now()) {
  const stamp = new Date(now).toISOString();
  const current = rows(await db.from('account_masters')
    .select('client_id,id,created_at').eq('user_id', userId));
  const createdAt = new Map(
    (Array.isArray(current) ? current : []).map((row) => [`${row.client_id}\u0000${row.id}`, row.created_at]),
  );
  const next = accountRowsFromDoc(doc, userId);
  await db.from('account_masters').delete().eq('user_id', userId);
  for (const row of next) {
    await db.from('account_masters').insertIfAbsent(
      {
        ...row,
        created_at: createdAt.get(`${row.client_id}\u0000${row.id}`) ?? stamp,
        updated_at: stamp,
      },
      { onConflict: 'user_id,client_id,id' },
    );
  }
  return next.length;
}

/**
 * baseVersion 0 means "create only if this account has no cloud copy yet". Any other
 * value is the version the client believes it edited.
 */
export async function saveWorkspace(db, userId, baseVersion, doc, now = Date.now()) {
  const stamp = new Date(now).toISOString();
  const payload = JSON.stringify(doc);
  let outcome;

  if (baseVersion === 0) {
    const inserted = rows(await db.from('workspaces').insertIfAbsent({
      user_id: userId, doc: payload, version: 1, updated_at: stamp,
    }, { onConflict: 'user_id' }).select('version'));
    if (inserted.length === 1) outcome = { version: 1, created: true };
    // Another tab or device created it first: fall through to the conditional update
    // so the caller gets an honest conflict with the real version instead of a lie.
  }

  if (!outcome) {
    const updated = rows(await db.from('workspaces')
      .update({ doc: payload, version: baseVersion + 1, updated_at: stamp })
      .eq('user_id', userId).eq('version', baseVersion).select('version'));
    if (updated.length === 1) outcome = { version: baseVersion + 1, created: false };
  }

  if (!outcome) {
    const current = rows(await db.from('workspaces').select('version').eq('user_id', userId).limit(1));
    if (current.length !== 1 || !Number.isSafeInteger(current[0].version)) {
      // The write did not take and its outcome cannot be confirmed: report that rather
      // than guessing, and let the client re-read before sending anything else.
      throw new AppError('write_unconfirmed', 503);
    }
    throw new AppError('write_conflict', 409, { currentVersion: current[0].version });
  }

  // The projection is a convenience for queries and operations, never the source of
  // truth: if it cannot be rebuilt the books themselves have still been saved.
  try {
    await syncAccountMasters(db, userId, doc, now);
  } catch (error) {
    console.error('[accounts] projection not refreshed:', error?.message ?? error);
  }

  return outcome;
}
