import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';

/**
 * J-5 — acting as a client is recorded as surveillance from either door.
 *
 * The register row asks for three things: a reason code before the books open, a row in the
 * client's own audit trail for both the admin and the CA-firm source, and a banner that keeps
 * showing the code. The banner is pure presentation; the reducer below is what the row rests on.
 */
const state = createSeedState('2026-11-17');
const client = state.clients[0];

describe('act-as reason codes', () => {
  it('writes an admin visit into the client audit trail with the reason', () => {
    const next = reducer(state, {
      type: 'impersonate/start',
      clientId: client.id,
      startedAt: '2026-11-17T09:00:00.000Z',
      source: 'admin',
      reason: 'SUPPORT · Support ticket — troubleshooting a reported problem',
    });

    expect(next.impersonation?.source).toBe('admin');
    expect(next.impersonation?.reason).toContain('SUPPORT');
    expect(next.erpSession).toEqual({ clientId: client.id, impersonatedByAdmin: true });

    const entry = next.erpData[client.id].audit[0];
    expect(entry.actor).toBe('Console (admin)');
    expect(entry.action).toBe('Acted as owner');
    expect(entry.detail).toContain('SUPPORT');
    // The visit is longer than its banner: the row outlives the session.
    expect(next.erpData[client.id].audit).toHaveLength(state.erpData[client.id].audit.length + 1);
  });

  it('names the CA firm on a firm visit and keeps the firm link', () => {
    const firm = state.caFirms[0];
    const next = reducer(state, {
      type: 'impersonate/start',
      clientId: client.id,
      startedAt: '2026-11-17T10:00:00.000Z',
      source: 'cafirm',
      caFirmId: firm.id,
      actorName: firm.name,
      reason: 'AUDIT · Statutory check — audit, GST or MCA verification',
    });

    expect(next.impersonation?.source).toBe('cafirm');
    expect(next.impersonation?.caFirmId).toBe(firm.id);

    const entry = next.erpData[client.id].audit[0];
    expect(entry.actor).toBe(firm.name);
    expect(entry.detail).toContain('AUDIT');
  });

  it('records a visit even when no reason was supplied, so a gap is visible rather than silent', () => {
    const next = reducer(state, {
      type: 'impersonate/start',
      clientId: client.id,
      startedAt: '2026-11-17T11:00:00.000Z',
    });
    const entry = next.erpData[client.id].audit[0];
    expect(entry.detail).toContain('No reason code');
  });
});
