import { describe, expect, it } from 'vitest';
// @ts-expect-error -- the server module is plain ESM and has no type declarations
import { PERMISSIONS as SERVER_PERMISSIONS, ROLE_RIGHTS as SERVER_ROLE_RIGHTS } from '../../server/cloud/permissions.mjs';
import { PERMISSIONS, ROLE_RIGHTS, ROLES } from './security';
import type { OperatorRole } from '@/types/erp';

type ServerModule = {
  PERMISSIONS: string[];
  ROLE_RIGHTS: Record<OperatorRole, string[]>;
};

const server = { PERMISSIONS: SERVER_PERMISSIONS, ROLE_RIGHTS: SERVER_ROLE_RIGHTS } as ServerModule;

describe('server and client permission vocabularies', () => {
  it('name exactly the same permissions', () => {
    expect([...server.PERMISSIONS].sort()).toEqual(PERMISSIONS.map((row) => row.key).sort());
  });

  it('give every role the same default rights', () => {
    for (const role of ROLES.map((row) => row.key)) {
      expect([...server.ROLE_RIGHTS[role]].sort(), role).toEqual([...ROLE_RIGHTS[role]].sort());
    }
  });

  it('cover the same roles', () => {
    expect(Object.keys(server.ROLE_RIGHTS).sort()).toEqual(ROLES.map((row) => row.key).sort());
  });
});
