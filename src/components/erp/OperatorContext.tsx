import { can as hasRight, findOperator } from '@/lib/security';
import { nowISO } from '@/lib/date';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { TenantClient } from '@/types/admin';
import type { CompanyOperator, Permission } from '@/types/erp';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

/**
 * P-211 / UI-713 — which operator is working in this company right now. The
 * choice lives for the browser session only (the company password already
 * opened the books); the roster itself is saved with the company.
 */
const storageKey = (clientId: string) => `nexora.operator.${clientId}`;

export const OPERATOR_EVENT = 'nexora:operator-change';

type OperatorContextValue = {
  /** null means the session runs on the company login, which is unrestricted. */
  operator: CompanyOperator | null;
  operators: CompanyOperator[];
  signIn: (operatorId: string | null) => void;
  can: (permission: Permission) => boolean;
};

const NEUTRAL: OperatorContextValue = {
  operator: null,
  operators: [],
  signIn: () => {},
  can: () => true,
};

const OperatorContext = createContext<OperatorContextValue>(NEUTRAL);

export function OperatorProvider({
  client,
  children,
}: {
  client: TenantClient;
  children: ReactNode;
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const dataset = datasetFor(state, client.id);
  const roster = dataset.operators;
  const [operatorId, setOperatorId] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(storageKey(client.id));
    } catch {
      return null;
    }
  });

  // A company switched at F3 carries its own choice, and a roster that lost the
  // signed-in person falls back to the company login.
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.sessionStorage.getItem(storageKey(client.id));
    } catch {
      stored = null;
    }
    setOperatorId(stored && findOperator(roster, stored) ? stored : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id, roster.length]);

  const operator = useMemo(
    () => (operatorId ? roster.find((row) => row.id === operatorId) ?? null : null),
    [operatorId, roster],
  );

  const signIn = useCallback(
    (next: string | null) => {
      setOperatorId(next);
      try {
        if (next) window.sessionStorage.setItem(storageKey(client.id), next);
        else window.sessionStorage.removeItem(storageKey(client.id));
      } catch {
        /* private mode — the choice simply lives for this render */
      }
      if (next) {
        dispatch({ type: 'operator/seen', clientId: client.id, operatorId: next, at: nowISO() });
      }
      window.dispatchEvent(
        new CustomEvent(OPERATOR_EVENT, { detail: { clientId: client.id, operatorId: next } }),
      );
    },
    [client.id, dispatch],
  );

  const value = useMemo<OperatorContextValue>(
    () => ({
      operator,
      operators: roster,
      signIn,
      // No operator against the session means the company login itself, which
      // carries every right — the same reading security.ts gives an empty roster.
      can: (permission) => (operator ? hasRight(operator, permission) : true),
    }),
    [operator, roster, signIn],
  );

  return <OperatorContext.Provider value={value}>{children}</OperatorContext.Provider>;
}

export function useOperator(): OperatorContextValue {
  return useContext(OperatorContext);
}

/** The one-liner every gated button asks for. */
export function useCan() {
  return useOperator().can;
}
