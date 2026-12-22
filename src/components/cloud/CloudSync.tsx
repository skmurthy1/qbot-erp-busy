/**
 * Cloud workspace surface (P-300).
 *
 * Mounts once, above the whole application. On a deployed host it signs the operator
 * in against the Function, loads that account's books from the database, and pushes
 * every later change back with the row version it was read at. On a development host
 * it renders nothing and issues no requests, so the offline demo is untouched.
 *
 * The gate is deliberately honest: a signed-out visitor is stopped everywhere except
 * the marketing page, a failed save never destroys the browser copy, and a version
 * conflict asks a human which set of books wins.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Cloud, CloudOff, LoaderCircle, LogOut, TriangleAlert } from 'lucide-react';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { consoleFirmForEmail, restoreForAccount } from '@/lib/cafirm';
import { cloudActive, cloudMessage, decideBootSync, docBytes, gateForRoute, idleCloud, mayPush, pickSignInClient, rollConsolePin, sameAccount, sameDocument, shouldRefusePush, SAVE_DEBOUNCE_MS, stageLabel, cloudReducer, type CloudSnapshot } from '@/lib/cloud';
import {
  cloudForgotPassword, cloudLogin, cloudLogout, cloudMe, cloudPush, cloudResendVerification,
  cloudResetPassword, cloudVerifyEmail, cloudWorkspace,
} from '@/services/cloud';
import { clearPendingLocal, loadPendingLocal, savePendingLocal } from '@/services/storage';
import { sealConsolePin } from '@/lib/credentials';
import { setCloudFlush } from '@/lib/cloudFlush';
import {
  BUILD_CHECK_MS,
  canReloadNow,
  fetchLatestBuild,
  isStaleBuild,
  recordReloadAttempt,
  runningBuildEntry,
  shouldAttemptReload,
} from '@/lib/buildWatch';
import { navigate } from '@/lib/route';
import { isAdminSessionLive } from '@/lib/session';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { useHashRoute } from '@/state/useHashRoute';
import type { PersistedState } from '@/types/state';
import { cn } from '@/lib/cn';

const RETRY_MS = 30_000;

export function CloudSync({ children }: { children: ReactNode }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const route = useHashRoute();
  const [cloud, setCloud] = useState<CloudSnapshot>(idleCloud);
  const [initialReset] = useState(() => {
    if (typeof window === 'undefined') return null;
    const token = new URLSearchParams(window.location.search).get('reset');
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  });
  const [initialVerify] = useState(() => {
    if (typeof window === 'undefined') return null;
    const token = new URLSearchParams(window.location.search).get('verify');
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  });
  const [mode, setMode] = useState<'signin' | 'forgot' | 'reset' | 'verify'>(
    initialReset ? 'reset' : initialVerify ? 'verify' : 'signin',
  );
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canResendVerification, setCanResendVerification] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issuedPin, setIssuedPin] = useState<string | null>(null);
  // Set by the signup form once the account and its first workspace are stored. It is
  // a confirmation card on the dashboard, never an overlay on the sign-in screen.
  const [welcome, setWelcome] = useState<string | null>(null);
  // The chip's "Sign in" has to work on the marketing page too, where no area gate
  // exists, so opening the panel is also an explicit user action. A reset link in the
  // URL opens the panel by itself.
  const [panelOpen, setPanelOpen] = useState(() => Boolean(initialReset || initialVerify));
  // Escape dismisses an automatic gate; navigating to another area raises it again.
  const [gateDismissed, setGateDismissed] = useState(false);
  // The status badge stays a small, out-of-the-way button; details open on demand.
  const [statusOpen, setStatusOpen] = useState(false);
  const gateRef = useRef<HTMLDivElement>(null);

  const closeGate = useCallback(() => {
    setPanelOpen(false);
    setGateDismissed(true);
  }, []);

  const routeKey = `${route.area}/${route.erpScreen}`;
  useEffect(() => {
    setGateDismissed(false);
  }, [routeKey]);

  const active = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return cloudActive(window.location.hostname, new URLSearchParams(window.location.search).get('cloud'));
  }, []);

  const stateRef = useRef<PersistedState>(state);
  const snapshotRef = useRef<CloudSnapshot>(cloud);
  const suppressRef = useRef(false);
  const pendingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const inflightRef = useRef<Promise<boolean> | null>(null);
  // True while the operator sits on a sign-in surface: the login/signup route or the
  // cloud gate. There a stale bundle must give way even mid-typing, because it is the
  // bundle that would pick the destination after sign-in.
  const signInSurfaceRef = useRef(false);
  stateRef.current = state;
  snapshotRef.current = cloud;

  const push = useCallback(async (baseVersion: number, doc: PersistedState, keepalive = false): Promise<boolean> => {
    const bytes = docBytes(doc);
    if (shouldRefusePush(bytes)) {
      pendingRef.current = false;
      const account = snapshotRef.current.account;
      if (account) savePendingLocal({ account, baseVersion, at: new Date().toISOString() });
      setCloud((current) => cloudReducer(current, { type: 'refused', notice: 'payload_too_large' }));
      return false;
    }
    const result = await cloudPush(baseVersion, doc, keepalive);
    if (result.ok && result.data) {
      pendingRef.current = false;
      const { version, updatedAt } = result.data;
      // Reflect the confirmed version before React re-renders, so a write that follows
      // an awaited one in the same async step uses the new base version, not a stale one.
      snapshotRef.current = {
        ...snapshotRef.current,
        stage: 'live',
        version,
        savedAt: updatedAt,
        queued: false,
        notice: null,
      };
      const account = snapshotRef.current.account;
      if (account) {
        // Only a confirmed write that carries the current state clears the pending marker;
        // a newer edit that arrived mid-flight stays marked on top of the version just issued.
        if (stateRef.current === doc) clearPendingLocal();
        else savePendingLocal({ account, baseVersion: version, at: new Date().toISOString() });
      }
      setCloud((current) => cloudReducer(current, { type: 'saved', version, at: updatedAt }));
      return true;
    }
    pendingRef.current = true;
    const notice = result.error ?? 'unknown';
    const account = snapshotRef.current.account;
    if (account) {
      savePendingLocal({
        account,
        baseVersion: notice === 'write_conflict' ? (result.serverVersion ?? baseVersion) : baseVersion,
        at: new Date().toISOString(),
        blocked: notice === 'write_conflict',
      });
    }
    setCloud((current) =>
      cloudReducer(current, {
        type: 'refused',
        notice,
        version: result.serverVersion ?? undefined,
      }),
    );
    return false;
  }, []);

  /** Keeps one write in flight at a time, so a company switch can wait for it and take the
   *  version the server just issued instead of racing it with the same base version. */
  const pushTracked = useCallback(
    (baseVersion: number, doc: PersistedState, keepalive = false): Promise<boolean> => {
      const promise = push(baseVersion, doc, keepalive);
      inflightRef.current = promise;
      void promise.finally(() => {
        if (inflightRef.current === promise) inflightRef.current = null;
      });
      return promise;
    },
    [push],
  );

  /** Write the document as it stands now, skipping the debounce. A confirmation that the
   *  operator can reload against must wait for this: the unload keepalive is capped at
   *  64 KiB and a real workspace is larger, so it cannot carry the copy. */
  const flushNow = useCallback(async (): Promise<boolean> => {
    // The caller dispatches the change first; wait for the provider to commit it.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    if (!mayPush(snapshotRef.current)) {
      // No account at all is the offline demo, where the browser copy is the only copy.
      return snapshotRef.current.account === null;
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inflightRef.current) await inflightRef.current.catch(() => false);
    if (!mayPush(snapshotRef.current)) {
      return snapshotRef.current.account === null;
    }
    return pushTracked(snapshotRef.current.version, stateRef.current);
  }, [pushTracked]);

  useEffect(() => {
    if (!active) {
      setCloudFlush(null);
      return;
    }
    setCloudFlush(flushNow);
    return () => setCloudFlush(null);
  }, [active, flushNow]);

  // A debounced write only starts 2.5 s after the last keystroke. The posting paths await
  // `flushNow` before they confirm, so that copy is safe; this listener is the best effort
  // for every other edit. It stays deliberate: a keepalive body is capped by the browser,
  // so a large workspace may not fit, and the local copy remains the fallback.
  useEffect(() => {
    if (!active) return;
    const flush = () => {
      if (timerRef.current === null || !mayPush(snapshotRef.current)) return;
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      void pushTracked(snapshotRef.current.version, stateRef.current, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, pushTracked]);

  /**
   * One sign-out for both layers. The ERP's own button used to leave the cloud session
   * alive, so the next screen was the client login with a "Saved … Sign out" chip and a
   * console PIN still floating over it. Flushing first keeps the last edit.
   */
  const handleCloudSignOut = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (snapshotRef.current.account && mayPush(snapshotRef.current)) {
      // The caller's logout dispatch has not re-rendered yet, so the stored copy is trimmed
      // here: neither a day-book session nor a console session may survive a sign-out.
      const before = stateRef.current;
      const fromFirm = before.impersonation?.source === 'cafirm';
      const saved = await pushTracked(snapshotRef.current.version, {
        ...before,
        erpSession: null,
        caFirmSession: null,
        impersonation: fromFirm ? null : before.impersonation,
      });
      if (saved) clearPendingLocal();
    }
    await cloudLogout();
    setIssuedPin(null);
    setWelcome(null);
    setPanelOpen(false);
    setCloud((current) => cloudReducer(current, { type: 'signed-out' }));
  }, [pushTracked]);

  useEffect(() => {
    if (!active) return;

    // The email/password form logs in through the same `/api/login` endpoint but lives
    // outside this component. It reports the confirmed row version so the status chip and
    // the debounced writer start from the truth instead of "signed out".
    const onSession = (event: Event) => {
      const detail = (event as CustomEvent<{
        account?: string;
        version?: number;
        savedAt?: string;
        welcome?: boolean;
        resume?: boolean;
        conflict?: boolean;
      }>).detail ?? {};
      if (!detail.account) return;
      const at = detail.savedAt ?? new Date().toISOString();
      if (detail.conflict) {
        // The sign-in form kept a local copy the cloud has moved past; show the choice.
        setCloud((current) =>
          cloudReducer(
            { ...current, account: detail.account ?? current.account },
            { type: 'refused', notice: 'write_conflict', version: detail.version },
          ),
        );
      } else {
        setCloud((current) => ({
          ...current,
          stage: 'live',
          account: detail.account ?? current.account,
          version: detail.version ?? current.version,
          savedAt: at,
          queued: false,
          notice: null,
        }));
        // The sign-in form kept a pending local copy built on this version; finish its write.
        if (detail.resume) void pushTracked(detail.version ?? 0, stateRef.current);
      }
      setPanelOpen(false);
      if (detail.welcome) setWelcome(detail.account);
    };

    const onSignOut = () => {
      void handleCloudSignOut();
    };

    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: string; account?: string }>).detail ?? {};
      if (detail.account !== undefined) setAccount(detail.account);
      setMode(detail.mode === 'forgot' ? 'forgot' : 'signin');
      setFormError(null);
      setNotice(null);
      setPanelOpen(true);
    };

    // A company switch changes which client is open inside the same document, so the
    // previous company would come back on any reload that beat the 2.5 s debounce. Write
    // the switched session now, wait for the row version, then let the shell move.
    const onSwitchCompany = (event: Event) => {
      const detail = (event as CustomEvent<{ clientId?: string; done?: (saved: boolean) => void }>)
        .detail;
      if (!detail?.clientId || !detail.done) return;
      const done = detail.done;
      void (async () => {
        if (!mayPush(snapshotRef.current)) {
          done(false);
          return;
        }
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (inflightRef.current) await inflightRef.current.catch(() => false);
        if (!mayPush(snapshotRef.current)) {
          done(false);
          return;
        }
        const saved = await pushTracked(snapshotRef.current.version, {
          ...stateRef.current,
          erpSession: { clientId: detail.clientId!, impersonatedByAdmin: false },
        });
        // The shell dispatches erp/login next; that document is already stored.
        if (saved) {
          suppressRef.current = true;
          clearPendingLocal();
        }
        done(saved);
      })();
    };

    window.addEventListener('nexora:cloud-session', onSession);
    window.addEventListener('nexora:cloud-signout', onSignOut);
    window.addEventListener('nexora:cloud-open', onOpen);
    window.addEventListener('nexora:cloud-switch', onSwitchCompany);
    return () => {
      window.removeEventListener('nexora:cloud-session', onSession);
      window.removeEventListener('nexora:cloud-signout', onSignOut);
      window.removeEventListener('nexora:cloud-open', onOpen);
      window.removeEventListener('nexora:cloud-switch', onSwitchCompany);
    };
  }, [active, handleCloudSignOut, pushTracked]);

  const adoptLocalState = useCallback(async (): Promise<PersistedState> => {
    // A first sign-in keeps the books already typed on this device, and gets a console
    // PIN of its own instead of the built-in default.
    const pin = rollConsolePin();
    // J-3 — the PIN is printed once, in the panel below, and only its digest goes into state.
    // This line used to write `adminPin: pin`, which `CloudSync` then pushed to the workspace
    // document — the plainest readable copy of the console key anywhere in the product.
    const adopted: PersistedState = {
      ...stateRef.current,
      settings: { ...stateRef.current.settings, ...sealConsolePin(pin) },
    };
    suppressRef.current = true;
    dispatch({ type: 'state/replace', state: adopted });
    setIssuedPin(pin);
    setCloud((current) => cloudReducer(current, { type: 'empty' }));
    await push(0, adopted);
    return adopted;
  }, [dispatch, push]);

  const loadRemote = useCallback(
    async (signInAccount: string): Promise<PersistedState | null> => {
      setCloud((current) => cloudReducer({ ...current, account: signInAccount }, { type: 'loading' }));
      const remote = await cloudWorkspace();
      if (remote.status === 404 && remote.error === 'no_workspace') {
        clearPendingLocal();
        return adoptLocalState();
      }
      if (!remote.ok || !remote.data) {
        setCloud((current) => cloudReducer(current, { type: 'unavailable', notice: remote.error ?? 'unknown' }));
        return null;
      }
      // Restoring a workspace is a routing decision too. A practice whose address sits on a firm
      // record is a console account, so the day-book session its document was saved with is dropped
      // and the console is opened in its place.
      const { firm, doc } = restoreForAccount(remote.data, signInAccount);
      const pending = loadPendingLocal();
      const local = stateRef.current;
      const decision =
        pending && sameAccount(pending.account, signInAccount)
          ? decideBootSync(pending, signInAccount, remote.version, sameDocument(local, doc))
          : 'use-remote';
      if (decision === 'resume-local') {
        // The browser copy holds edits the server never confirmed and the row is still the
        // version they were built on: keep them and finish the write instead of dropping them.
        setCloud((current) => cloudReducer(current, { type: 'remote', version: remote.version }));
        await pushTracked(remote.version, local);
        return local;
      }
      if (decision === 'conflict') {
        // Another device saved since these local edits were made. Keep the local copy and let
        // the operator choose; nothing is overwritten until they do.
        setCloud((current) =>
          cloudReducer(
            { ...current, account: signInAccount },
            { type: 'refused', notice: 'write_conflict', version: remote.version },
          ),
        );
        return local;
      }
      clearPendingLocal();
      suppressRef.current = true;
      dispatch({ type: 'state/replace', state: doc });
      if (firm) {
        const open = doc.caFirmSession;
        if (!open || open.caFirmId !== firm.id || !isAdminSessionLive(open, Date.now())) {
          dispatch({ type: 'cafirm/login', caFirmId: firm.id, now: Date.now() });
        }
      }
      setCloud((current) => cloudReducer(current, { type: 'remote', version: remote.version }));
      return doc;
    },
    [adoptLocalState, dispatch, pushTracked],
  );

  // The console outranks the books for a practice, and not only on a reload: the public menu reaches
  // the sign-in door with a hash change, which never re-runs the restore above. Anything inside the
  // ERP area that is not a deliberate act-as visit belongs to the console, and a signup screen stays
  // a signup screen.
  useEffect(() => {
    if (!active || !cloud.account) return;
    const firm = consoleFirmForEmail(state.caFirms, cloud.account);
    if (!firm || route.area !== 'erp' || route.erpScreen === 'signup') return;
    if (state.erpSession?.impersonatedByAdmin) return;
    if (state.erpSession) dispatch({ type: 'erp/logout' });
    const open = state.caFirmSession;
    if (!open || open.caFirmId !== firm.id || !isAdminSessionLive(open, Date.now())) {
      dispatch({ type: 'cafirm/login', caFirmId: firm.id, now: Date.now() });
    }
    navigate({ area: 'firm', firmTab: 'overview' });
  }, [
    active,
    cloud.account,
    dispatch,
    route.area,
    route.erpScreen,
    state.caFirmSession,
    state.caFirms,
    state.erpSession,
  ]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void (async () => {
      setCloud((current) => cloudReducer(current, { type: 'boot' }));
      const me = await cloudMe();
      if (cancelled) return;
      if (me.status === 401) {
        setCloud((current) => cloudReducer(current, { type: 'signed-out' }));
        return;
      }
      if (!me.ok || !me.data) {
        setCloud((current) => cloudReducer(current, { type: 'unavailable', notice: me.error ?? 'unknown' }));
        return;
      }
      await loadRemote(me.data.user.account);
    })();
    return () => {
      cancelled = true;
    };
  }, [active, loadRemote]);

  // Every local change queues one debounced cloud write.
  useEffect(() => {
    if (!active) return;
    if (suppressRef.current) {
      suppressRef.current = false;
      return;
    }
    if (snapshotRef.current.stage === 'off') return;
    const snapshot = snapshotRef.current;
    if (snapshot.account && (snapshot.stage === 'live' || snapshot.stage === 'unavailable' || snapshot.stage === 'conflict')) {
      // Mark the change before anything can reload the page. Only a confirmed write clears
      // or moves this marker, so a reload that beats the write keeps the local copy.
      savePendingLocal({
        account: snapshot.account,
        baseVersion: snapshot.version,
        at: new Date().toISOString(),
        blocked: snapshot.stage === 'conflict',
      });
    }
    if (!mayPush(snapshot)) {
      if (snapshot.account) pendingRef.current = true;
      return;
    }
    const bytes = docBytes(stateRef.current);
    setCloud((current) => cloudReducer(current, { type: 'queued', bytes }));
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!mayPush(snapshotRef.current)) return;
      void pushTracked(snapshotRef.current.version, stateRef.current);
    }, SAVE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [state, active, pushTracked]);

  // A write that failed on the network is retried without the operator touching anything.
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      if (!pendingRef.current || !mayPush(snapshotRef.current)) return;
      void pushTracked(snapshotRef.current.version, stateRef.current);
    }, RETRY_MS);
    return () => window.clearInterval(id);
  }, [active, pushTracked]);

  // A tab left open across a release keeps running the bundle it loaded, and a changed
  // hash never reloads the page — so an old sign-in flow can still be deciding where the
  // operator lands. Ask the server which entry bundle it serves now; when it is newer,
  // save the workspace and reload onto it, but never out from under an edit or a dialog.
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let checking = false;
    const check = () => {
      if (disposed || checking || document.visibilityState === 'hidden') return;
      checking = true;
      void (async () => {
        try {
          const entry = runningBuildEntry(
            Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')).map(
              (script) => script.src,
            ),
          );
          if (!entry) return;
          const latest = await fetchLatestBuild();
          if (disposed || !latest || !isStaleBuild(entry, latest)) return;
          const canReload = () =>
            document.visibilityState === 'visible' &&
            (signInSurfaceRef.current ||
              canReloadNow(
                document.activeElement,
                Boolean(
                  document.querySelector(
                    '[role="dialog"][aria-modal="true"]:not([data-cloud-gate])',
                  ),
                ),
              ));
          if (!canReload()) return;
          if (!shouldAttemptReload(window.sessionStorage, entry, latest, Date.now())) return;
          const saved = await flushNow().catch(() => false);
          if (disposed || !saved || snapshotRef.current.stage === 'conflict') return;
          if (!canReload()) return;
          recordReloadAttempt(window.sessionStorage, entry, latest, Date.now());
          window.location.reload();
        } catch {
          // Offline, or a host without the route: try again on the next tick.
        } finally {
          checking = false;
        }
      })();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };
    void Promise.resolve().then(check);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('hashchange', check);
    window.addEventListener('focus', check);
    const id = window.setInterval(check, BUILD_CHECK_MS);
    return () => {
      disposed = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('hashchange', check);
      window.removeEventListener('focus', check);
    };
  }, [active, flushNow]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setNotice(null);
    setCanResendVerification(false);

    if (mode === 'forgot') {
      setBusy(true);
      const result = await cloudForgotPassword(account);
      setBusy(false);
      if (!result.ok) {
        // 503 when the deployment has no mail transport; the same answer for every
        // account, so it still does not say whether this one exists.
        setFormError(cloudMessage(result.error ?? 'unknown'));
        return;
      }
      // The server answers the same way for every account, so the panel must not imply
      // that the address was found.
      setNotice('If that account has an email on file, a reset link is on its way. It expires in one hour.');
      return;
    }

    if (mode === 'verify') {
      setBusy(true);
      const result = await cloudVerifyEmail(initialVerify ?? '');
      setBusy(false);
      if (!result.ok) {
        setFormError(cloudMessage(result.error ?? 'unknown'));
        return;
      }
      setMode('signin');
      setNotice('Email verified. Sign in with your password.');
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
      return;
    }

    if (mode === 'reset') {
      if (password !== confirm) {
        setFormError('The two passwords do not match.');
        return;
      }
      setBusy(true);
      const reset = await cloudResetPassword(initialReset ?? '', password);
      setBusy(false);
      if (!reset.ok || !reset.data) {
        setFormError(cloudMessage(reset.error ?? 'unknown'));
        return;
      }
      setPassword('');
      setConfirm('');
      setMode('signin');
      setPanelOpen(false);
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
      // The reset endpoint revokes every old session and issues exactly one new one.
      await loadRemote(reset.data.user.account);
      return;
    }

    setBusy(true);
    const result = await cloudLogin(account, password);
    setBusy(false);
    if (!result.ok || !result.data) {
      setFormError(cloudMessage(result.error ?? 'unknown'));
      setCanResendVerification(result.error === 'email_unverified');
      return;
    }
    const signedIn = result.data.user.account;
    setAccount('');
    setPassword('');
    setPanelOpen(false);
    const workspace = await loadRemote(signedIn);
    // The gate opens on signed-out ERP routes, including the portal page itself. There
    // "sign in" promises the books, so open them exactly as the sign-in card does; the
    // marketing page keeps its place. The address on a firm record promises the console.
    if (workspace) {
      const firm = consoleFirmForEmail(workspace.caFirms, signedIn);
      if (firm) {
        dispatch({ type: 'cafirm/login', caFirmId: firm.id, now: Date.now() });
        navigate({ area: 'firm', firmTab: 'overview' });
        return;
      }
      if (route.area === 'erp') {
        const client = pickSignInClient(
          workspace.clients,
          signedIn,
          workspace.erpSession?.clientId,
        );
        if (client) {
          dispatch({ type: 'erp/login', clientId: client.id, impersonatedByAdmin: false });
          navigate({ area: 'erp', erpScreen: 'dashboard' });
        }
      }
    }
  };

  const resendVerification = async () => {
    setFormError(null);
    setNotice(null);
    setBusy(true);
    const result = await cloudResendVerification(account);
    setBusy(false);
    if (!result.ok) {
      setFormError(cloudMessage(result.error ?? 'unknown'));
      return;
    }
    setNotice('If that account still needs verification, a new link is on its way.');
  };

  const signOut = async () => {
    await handleCloudSignOut();
    window.location.reload();
  };

  const takeCloudCopy = async () => {
    const remote = await cloudWorkspace();
    if (!remote.ok || !remote.data) {
      setCloud((current) => cloudReducer(current, { type: 'unavailable', notice: remote.error ?? 'unknown' }));
      return;
    }
    suppressRef.current = true;
    dispatch({ type: 'state/replace', state: remote.data });
    pendingRef.current = false;
    clearPendingLocal();
    setCloud((current) => cloudReducer(current, { type: 'remote', version: remote.version }));
  };

  const keepMine = () => {
    void push(snapshotRef.current.version, stateRef.current);
  };

  const authRoute =
    route.area === 'erp' && (route.erpScreen === 'login' || route.erpScreen === 'signup');
  // The marketing pages are a public shopfront; the cloud badge is workspace chrome and
  // must not sit over their calls to action.
  const showCloudBadge = !authRoute && route.area !== 'landing';
  const gated =
    panelOpen ||
    (cloud.stage === 'signed-out' &&
      gateForRoute(route.area, route.erpScreen) &&
      !gateDismissed);
  signInSurfaceRef.current = gated || authRoute;

  useEffect(() => {
    if (!gated) return;
    const panel = gateRef.current;
    if (!panel) return;

    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusable = () =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true');

    const preferred = panel.querySelector<HTMLElement>('[data-autofocus]');
    (preferred ?? focusable()[0] ?? panel).focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeGate();
        return;
      }
      if (event.key !== 'Tab') return;

      const items = focusable();
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const currentIndex = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey) {
        if (currentIndex <= 0) {
          event.preventDefault();
          items[items.length - 1].focus();
        }
      } else if (currentIndex === -1 || currentIndex === items.length - 1) {
        event.preventDefault();
        items[0].focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousActive?.focus();
    };
  }, [gated, closeGate]);

  if (!active) return <>{children}</>;

  const tone =
    cloud.stage === 'conflict' || cloud.stage === 'unavailable'
      ? 'border-brand-amber/50 bg-highlight/70 text-brand-amber'
      : cloud.stage === 'signed-out'
        ? 'border-border bg-card text-muted-foreground'
        : 'border-primary/30 bg-card text-foreground';

  return (
    <>
      {children}

      {showCloudBadge ? (
      <div className="pointer-events-none fixed bottom-4 right-4 z-[70] flex flex-col items-end gap-2">
        {welcome ? (
          <div className="pointer-events-auto w-[min(92vw,26rem)] rounded-sm border border-primary/40 bg-card px-4 py-3 text-sm shadow-lg">
            <p className="font-mono text-[11px] uppercase tracking-widest text-primary">
              Workspace ready
            </p>
            <p className="mt-1 text-muted-foreground">
              Sign in anytime with <span className="font-medium text-foreground">{welcome}</span>{' '}
              and the password you chose.
            </p>
            <button
              type="button"
              onClick={() => setWelcome(null)}
              className="mt-2 text-xs text-muted-foreground underline-offset-4 hover:underline"
            >
              Got it
            </button>
          </div>
        ) : null}

        {issuedPin ? (
          <div className="pointer-events-auto w-[min(92vw,26rem)] rounded-sm border border-primary/40 bg-card px-4 py-3 text-sm shadow-lg">
            <p className="font-mono text-[11px] uppercase tracking-widest text-primary">Your console PIN</p>
            <p className="mt-1 font-mono text-2xl tracking-[0.35em]">{issuedPin}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              This account does not use the shared default. Change it from the admin
              console header once you have noted it.
            </p>
            <button
              type="button"
              onClick={() => setIssuedPin(null)}
              className="mt-2 text-xs text-muted-foreground underline-offset-4 hover:underline"
            >
              I have noted it
            </button>
          </div>
        ) : null}

        {cloud.stage === 'conflict' ? (
          <div className="pointer-events-auto w-[min(92vw,26rem)] rounded-sm border border-brand-amber/50 bg-card px-4 py-3 text-sm shadow-lg">
            <p className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-brand-amber">
              <TriangleAlert className="size-3.5" aria-hidden />
              Cloud conflict
            </p>
            <p className="mt-1 text-muted-foreground">
              Another device saved version {cloud.version}. Choose which books to keep — nothing is overwritten until you do.
            </p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={takeCloudCopy}>
                Load the cloud copy
              </Button>
              <Button size="sm" variant="secondary" onClick={keepMine}>
                Keep mine
              </Button>
            </div>
          </div>
        ) : null}

        <div
          className={cn(
            'pointer-events-auto flex size-9 items-center justify-center rounded-sm border shadow-sm',
            tone,
          )}
        >
          <button
            type="button"
            aria-label={`Cloud status: ${stageLabel(cloud)}${
              cloud.account ? ` · ${cloud.account}` : ''
            }`}
            aria-expanded={statusOpen}
            title={`${stageLabel(cloud)}${cloud.account ? ` · ${cloud.account}` : ''}`}
            onClick={() => setStatusOpen((open) => !open)}
            className="flex size-full items-center justify-center"
          >
            {cloud.stage === 'checking' || cloud.stage === 'loading' ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
            ) : cloud.stage === 'live' && !cloud.queued ? (
              <Cloud className="size-3.5 text-primary" aria-hidden />
            ) : (
              <CloudOff className="size-3.5" aria-hidden />
            )}
          </button>
        </div>
        {statusOpen ? (
          <div className="pointer-events-auto w-[min(92vw,22rem)] rounded-sm border border-border bg-card px-3 py-2 text-sm shadow-lg">
            <p className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              Cloud workspace
            </p>
            <p className="mt-1 font-medium">
              {stageLabel(cloud)}
              {cloud.account ? (
                <span className="text-muted-foreground"> · {cloud.account}</span>
              ) : null}
            </p>
            {cloud.notice ? (
              <p className="mt-1 text-xs text-brand-amber">{cloudMessage(cloud.notice)}</p>
            ) : null}
            {cloud.account ? (
              <button
                type="button"
                onClick={signOut}
                className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                <LogOut className="size-3" aria-hidden />
                Sign out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setCloud((current) => cloudReducer(current, { type: 'signed-out' }));
                  setPanelOpen(true);
                  setStatusOpen(false);
                }}
                className="mt-2 text-xs text-primary underline-offset-4 hover:underline"
              >
                Sign in
              </button>
            )}
          </div>
        ) : null}
        {cloud.notice && cloud.stage !== 'conflict' ? (
          <p className="pointer-events-none max-w-[16rem] rounded-sm bg-card/90 px-2 py-1 text-right text-[11px] text-muted-foreground">
            {cloudMessage(cloud.notice)}
          </p>
        ) : null}
      </div>
      ) : null}

      {gated ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 px-4 py-10"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeGate();
          }}
        >
          <div
            ref={gateRef}
            role="dialog"
            aria-modal="true"
            data-cloud-gate="true"
            aria-labelledby="cloud-gate-title"
            aria-describedby="cloud-gate-description"
            tabIndex={-1}
            className="w-[min(94vw,26rem)] rounded-sm border border-border bg-card p-6 shadow-2xl outline-none"
          >
            <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted-foreground">CloudBills cloud</p>
            <h2 id="cloud-gate-title" className="mt-1 text-xl font-semibold">
              {mode === 'signin'
                ? route.area === 'firm'
                  ? 'Sign in to your CA console'
                  : 'Sign in to your books'
                : mode === 'forgot'
                  ? 'Reset your password'
                  : mode === 'verify'
                    ? 'Verify your email'
                    : 'Set a new password'}
            </h2>
            <p id="cloud-gate-description" className="mt-2 text-sm text-muted-foreground">
              {mode === 'signin'
                ? route.area === 'firm'
                  ? 'Use the email on your firm record. The console opens in place of the books.'
                  : 'Signing in loads this account’s cloud books and replaces what is open in this browser.'
                : mode === 'forgot'
                  ? 'Enter the account, or the email you registered with. A one-hour reset link goes to its mailbox.'
                  : mode === 'verify'
                    ? 'Confirm the address on this account. The link works once and expires on its own.'
                    : 'Choose a new password for this account. Every other signed-in device is signed out.'}
            </p>

            <form onSubmit={submit} className="mt-4 space-y-3">
              {mode !== 'reset' && mode !== 'verify' ? (
                <Field
                  label={mode === 'forgot' ? 'Account or email' : 'Account'}
                  htmlFor="cloud-account"
                >
                  <Input
                    id="cloud-account"
                    name="cloud-account"
                    autoComplete="username"
                    data-autofocus
                    value={account}
                    onChange={(event) => setAccount(event.target.value)}
                    placeholder="accounts@yourfirm.in"
                    required
                  />
                </Field>
              ) : null}

              {mode !== 'forgot' && mode !== 'verify' ? (
                <Field
                  label={mode === 'reset' ? 'New password' : 'Password'}
                  htmlFor="cloud-password"
                  hint={mode === 'signin' ? undefined : 'At least 12 characters, with a letter and a number.'}
                >
                  <Input
                    id="cloud-password"
                    name="cloud-password"
                    type="password"
                    autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                  />
                </Field>
              ) : null}

              {mode === 'reset' ? (
                <Field label="Repeat the new password" htmlFor="cloud-confirm">
                  <Input
                    id="cloud-confirm"
                    name="cloud-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    required
                  />
                </Field>
              ) : null}

              {formError ? (
                <p role="alert" className="text-xs text-destructive">
                  {formError}
                </p>
              ) : null}
              {canResendVerification && mode === 'signin' ? (
                <Button type="button" variant="secondary" size="sm" onClick={resendVerification} disabled={busy}>
                  Resend verification email
                </Button>
              ) : null}
              {notice ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {notice}
                </p>
              ) : null}

              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
                {mode === 'signin'
                  ? 'Sign in'
                  : mode === 'forgot'
                    ? 'Email me a reset link'
                    : mode === 'verify'
                      ? 'Verify my email'
                      : 'Save new password'}
              </Button>
            </form>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              {mode === 'signin' ? (
                <span className="flex flex-wrap items-center gap-3">
                  <a
                    href="#/erp/signup"
                    onClick={closeGate}
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    New here? Create a free workspace
                  </a>
                  <button
                    type="button"
                    className="text-primary underline-offset-4 hover:underline"
                    onClick={() => {
                      setMode('forgot');
                      setFormError(null);
                      setNotice(null);
                      setPassword('');
                    }}
                  >
                    Forgot password?
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="text-primary underline-offset-4 hover:underline"
                  onClick={() => {
                    setMode('signin');
                    setFormError(null);
                    setNotice(null);
                  }}
                >
                  Back to sign in
                </button>
              )}
              <a
                href="#/landing"
                onClick={closeGate}
                className={buttonClasses({ variant: 'ghost', size: 'sm' })}
              >
                Back to the site
              </a>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
