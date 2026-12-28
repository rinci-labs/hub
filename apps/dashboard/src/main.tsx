import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AuthSession } from "./api";
import { ApiUnreachableError } from "./api-error";
import { applyBranding, branding, cachedBranding, dashboardHref, loadBranding, type Branding } from "./branding";
import { BrandMark } from "./components/brand";
import { defaultApiBase } from "./config";
import { dashboardPagePath, dashboardPageIds } from "./paths";
import { Landing } from "./landing";
import { docsPath, inviteIdFromHash, resetPasswordPath, signInPath } from "./paths";
import { hasSession } from "./session-probe";
import "./styles.css";

// Visitors only download the landing page. The dashboard, the sign-in pages,
// the auth client and the data libraries are separate chunks, fetched when
// they are first needed.
const sessionModule = () => import("./session");
const providersModule = () => import("./providers");
const Providers = lazy(providersModule);
const dashboardModule = () => import("./dashboard-app");
const authPagesModule = () => import("./dashboard/auth-pages");
const Dashboard = lazy(() => dashboardModule().then((module) => ({ default: module.Dashboard })));
const DocsPage = lazy(() => import("./docs-page"));
// First-run setup while the install has no account, the sign-in card after.
const SignedOutPage = lazy(() => authPagesModule().then((module) => ({ default: module.SignedOutPage })));
const ResetPasswordPage = lazy(() => authPagesModule().then((module) => ({ default: module.ResetPasswordPage })));
const InvitePage = lazy(() => authPagesModule().then((module) => ({ default: module.InvitePage })));
const ApiUnreachable = lazy(() =>
  import("./dashboard/api-unreachable").then((module) => ({ default: module.ApiUnreachable })),
);

// Starts a download early, next to a request the page has to wait for anyway.
// A failure is left to the lazy component that needs the module.
function preload(...modules: Array<() => Promise<unknown>>) {
  for (const load of modules) load().catch(() => undefined);
}

// A tab left open over a release asks for files that no longer exist. Reload
// once to get the new ones; a second failure within a minute is shown.
const reloadedKey = "rinci-hub-reloaded";
window.addEventListener("vite:preloadError", (event) => {
  if (Date.now() - Number(sessionStorage.getItem(reloadedKey)) < 60_000) return;
  sessionStorage.setItem(reloadedKey, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

async function clearQueries() {
  (await providersModule()).queryClient.clear();
}

/** The session to start with, or null. Signed-out visitors stop at the light check. */
async function restore(): Promise<AuthSession | null> {
  if (window.location.hash === signInPath) preload(authPagesModule, providersModule);
  if (!(await hasSession())) return null;
  preload(dashboardModule, providersModule);
  return (await sessionModule()).restoreSession();
}

async function signOutEverywhere() {
  await (await sessionModule()).signOut();
  await clearQueries();
}

function isDashboardPage(hash: string) {
  return dashboardPageIds.some((id) => hash === dashboardPagePath(id));
}

// Signed out, the sign-in path and dashboard links show the sign-in form;
// anything else (the root, in-page anchors) shows the landing page.
function wantsSignIn(hash: string) {
  return hash === signInPath || isDashboardPage(hash);
}

function LoadingScreen({ label }: { label: string }) {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-5 bg-ink p-6">
      <BrandMark size={36} />
      <p className="text-[13px] text-dim" role="status">
        {label}
      </p>
    </main>
  );
}

/** A dashboard link opened on the public site: go to the same page of the dashboard. */
function DashboardElsewhere({ hash }: { hash: string }) {
  useEffect(() => {
    window.location.replace(dashboardHref(hash));
  }, [hash]);
  return <LoadingScreen label="Opening the dashboard" />;
}

function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [boot, setBoot] = useState<"loading" | "unreachable" | "ready">("loading");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const [hash, setHash] = useState(() => window.location.hash);

  useEffect(() => {
    function syncHash() {
      setHash(window.location.hash);
    }

    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  // The dashboard titles each page; signed out, go back to the plain name.
  // The docs pages set their own title.
  const onDocs = hash === docsPath || hash.startsWith(`${docsPath}/`);
  useEffect(() => {
    if (!session && !onDocs) document.title = branding.name;
  }, [session, onDocs]);

  // A stored API/service key wins; otherwise use the Better Auth session cookie.
  const { dashboardUrl } = branding;
  useEffect(() => {
    if (dashboardUrl) return;
    let cancelled = false;
    restore().then(
      (restored) => {
        if (cancelled) return;
        if (restored) setSession(restored);
        setBoot("ready");
      },
      (error: unknown) => {
        // Any other failure means signed out, not stuck.
        if (!cancelled) setBoot(error instanceof ApiUnreachableError ? "unreachable" : "ready");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, dashboardUrl]);

  async function logout() {
    await signOutEverywhere();
    window.history.replaceState(null, "", signInPath);
    setHash(signInPath);
    setSession(null);
  }

  // The docs are public and the same for everyone, signed in or not.
  if (onDocs) {
    return <DocsPage hash={hash} signedIn={!dashboardUrl && Boolean(session)} />;
  }

  const invitationId = inviteIdFromHash(hash);
  const resetting = hash.startsWith(resetPasswordPath);
  if (dashboardUrl) {
    return wantsSignIn(hash) || resetting || invitationId ? <DashboardElsewhere hash={hash} /> : <Landing />;
  }
  // An install can turn the landing page off (the self-hosted image does by
  // default); visitors then land on sign-in, or on setup on a fresh install.
  const publicRoute =
    branding.landing.enabled && !wantsSignIn(hash) && !resetting && !invitationId;

  // The landing page needs neither a session nor the API: show it at once.
  if (!session && publicRoute) return <Landing />;
  if (boot === "loading") return <LoadingScreen label="Loading your session" />;
  if (boot === "unreachable") return <ApiUnreachable onRetry={retry} />;

  let page: React.ReactNode;
  if (resetting) {
    page = <ResetPasswordPage />;
  } else if (invitationId) {
    page = (
      <InvitePage
        invitationId={invitationId}
        onSession={(nextSession) => {
          setHash(window.location.hash);
          setSession(nextSession);
        }}
        onSignOut={() => {
          void signOutEverywhere().then(() => setSession(null));
        }}
        session={session}
      />
    );
  } else if (!session) {
    page = (
      <SignedOutPage
        onLogin={(nextSession) => {
          // Stay on a dashboard link the visitor opened; anything else
          // (#/sign-in, the root with the landing page off) opens the overview.
          if (!isDashboardPage(window.location.hash)) {
            window.history.replaceState(null, "", dashboardPagePath("overview"));
            setHash(dashboardPagePath("overview"));
          }
          setSession(nextSession);
        }}
      />
    );
  } else {
    page = (
      <Dashboard
        onLogout={() => void logout()}
        onSessionChange={setSession}
        session={session}
      />
    );
  }

  return <Providers>{page}</Providers>;
}

const root = createRoot(document.getElementById("root")!);

function renderApp() {
  root.render(
    <React.StrictMode>
      <Suspense fallback={<LoadingScreen label="Loading" />}>
        <App />
      </Suspense>
    </React.StrictMode>,
  );
}

/** Longest a first visit waits for the branding before it paints the default look. */
const firstPaintWaitMs = 600;

// Branding (name, logo, colours) comes from branding.json and what an admin
// set in Settings > Branding, fetched together. The look of the last visit
// paints at once; a first visit waits briefly, so it rarely starts with the
// default look. A different answer that arrives later is applied in place.
async function start() {
  const fresh = loadBranding(8000, defaultApiBase);
  const first = cachedBranding() ?? (await Promise.race([fresh, wait(firstPaintWaitMs)]));
  if (first) applyBranding(first);
  renderApp();

  const next: Branding = await fresh;
  if (JSON.stringify(next) === JSON.stringify(branding)) return;
  const title = document.title.replace(branding.name, next.name);
  applyBranding(next);
  document.title = title;
  renderApp();
}

function wait(ms: number): Promise<null> {
  const { promise, resolve } = Promise.withResolvers<null>();
  setTimeout(resolve, ms, null);
  return promise;
}

void start();
