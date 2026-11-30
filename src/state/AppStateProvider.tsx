import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from 'react';
import type { PersistedState } from '@/types/state';
import { todayLocal, nowISO } from '@/lib/date';
import { loadState, saveState, STATE_KEY } from '@/services/storage';
import { createSeedState } from '@/services/seed';
import { reducer, type AppAction } from './reducer';

const StateContext = createContext<PersistedState | null>(null);
const DispatchContext = createContext<Dispatch<AppAction> | null>(null);

function initState(): PersistedState {
  return loadState() ?? createSeedState();
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, null, initState);
  const [storageIssue, setStorageIssue] = useState<string | null>(null);
  const automationRan = useRef(false);
  const skipSave = useRef(false);

  useEffect(() => {
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      const result = saveState(state);
      if (result === 'quota') {
        setStorageIssue('Browser storage is full. Export client data from the admin console.');
      } else if (result === 'error') {
        setStorageIssue('Could not save demo data to this browser.');
      } else {
        setStorageIssue(null);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STATE_KEY || event.newValue === null) return;
      const next = loadState();
      if (!next) return;
      skipSave.current = true;
      dispatch({ type: 'state/replace', state: next });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (automationRan.current) return;
    automationRan.current = true;
    const today = todayLocal();
    dispatch({ type: 'billing/processDue', today, now: nowISO() });
    dispatch({ type: 'automation/run', today });
  }, []);

  return (
    <StateContext.Provider value={state}>
      <DispatchContext.Provider value={dispatch}>
        {children}
        {storageIssue ? (
          <div
            role="status"
            className="fixed bottom-4 left-1/2 z-[60] w-[min(92vw,30rem)] -translate-x-1/2 rounded-sm border border-brand-red/40 bg-card px-4 py-3 text-sm shadow-lg"
          >
            <span className="font-mono text-[11px] uppercase tracking-widest text-brand-red">
              Storage
            </span>
            <p className="mt-1 text-muted-foreground">{storageIssue}</p>
          </div>
        ) : null}
      </DispatchContext.Provider>
    </StateContext.Provider>
  );
}

export function useAppState(): PersistedState {
  const value = useContext(StateContext);
  if (!value) throw new Error('useAppState must be used inside AppStateProvider');
  return value;
}

export function useAppDispatch(): Dispatch<AppAction> {
  const value = useContext(DispatchContext);
  if (!value) throw new Error('useAppDispatch must be used inside AppStateProvider');
  return value;
}
