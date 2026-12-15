import React, { Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AuthSession } from "./api";
import { applyBranding, branding, loadBranding } from "./branding";
import { BrandMark } from "./components/brand";
import { defaultApiBase } from "./config";
import { dashboardPagePath, dashboardPageIds } from "./paths";
import { Landing } from "./landing";
import { docsPath, inviteIdFromHash, resetPasswordPath, signInPath } from "./paths";
import "./styles.css";

// Visitors only download the landing page. The dashboard, the sign-in pages,
// the auth client and the data libraries are separate chunks, fetched when
// they are first needed.
const sessionModule = () => import("./session");
const providersModule = () => import("./providers");
const Providers = lazy(providersModule);
const Dashboard = lazy(() =>
  import("./dashboard-app").then((module) => ({ default: module.Dashboard })),
);
const DocsPage = lazy(() => import("./docs-page"));
// First-run setup while the install has no account, the sign-in card after.
const SignedOutPage = lazy(() =>
  import("./dashboard/auth-pages").then((module) => ({ default: module.SignedOutPage })),
);
const ResetPasswordPage = lazy(() =>
  import("./dashboard/auth-pages").then((module) => ({ default: module.ResetPasswordPage })),
);
const InvitePage = lazy(() =>
  import("./dashboard/auth-pages").then((module) => ({ default: module.InvitePage })),
);

async function clearQueries() {
  (await providersModule()).queryClient.clear();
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

function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [booting, setBooting] = useState(true);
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
  useEffect(() => {
    let cancelled = false;
    sessionModule()
      .then((module) => module.restoreSession())
      .then((restored) => {
        if (!cancelled && restored) setSession(restored);
      })
      // A failed restore (offline, chunk error) means signed out, not stuck.
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setBooting(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function logout() {
    await signOutEverywhere();
    window.history.replaceState(null, "", signInPath);
    setHash(signInPath);
    setSession(null);
  }

  // The docs are public and the same for everyone, signed in or not.
  if (onDocs) {
    return <DocsPage hash={hash} signedIn={Boolean(session)} />;
  }

  const invitationId = inviteIdFromHash(hash);
  const resetting = hash.startsWith(resetPasswordPath);
  // An install can turn the landing page off (the self-hosted image does by
  // default); visitors then land on sign-in, or on setup on a fresh install.
  const publicRoute =
    branding.landing.enabled && !wantsSignIn(hash) && !resetting && !invitationId;

  // The landing page needs no session: show it at once instead of a loader.
  if (booting) {
    return publicRoute ? <Landing /> : <LoadingScreen label="Loading your session" />;
  }
  if (!session && publicRoute) return <Landing />;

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

// Branding (name, logo, colours) is read once, before the first paint, so the
// page never flashes the default look: branding.json and what an admin set in
// Settings > Branding, fetched together.
void loadBranding(1500, defaultApiBase)
  .then(applyBranding)
  .finally(() => {
    createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <Suspense fallback={<LoadingScreen label="Loading" />}>
          <App />
        </Suspense>
      </React.StrictMode>,
    );
  });
