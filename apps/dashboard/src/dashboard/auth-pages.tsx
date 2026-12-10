import React, { useEffect, useState } from "react";
import { AsciiField, PixelLogo } from "@rinci/brand/react";
import { useForm, type AnyFieldApi } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  KeyRoundIcon,
  LogOutIcon,
  MailIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import type { AuthSession } from "../api";
import {
  authClient,
  authErrorMessage,
  clearCallbackParams,
  dashboardUrl,
  readCallbackParam,
} from "../auth-client";
import { signInPath } from "../landing";
import { loadSession, rememberTenant, tokenKey } from "../session";
import { dashboardPagePath } from "./routes";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

export const resetPasswordPath = "#/reset-password";
export const invitePathPrefix = "#/invite/";
const minPasswordLength = 10;

/** Invitation id from `#/invite/<id>`, or null for other routes. */
export function inviteIdFromHash(hash: string): string | null {
  if (!hash.startsWith(invitePathPrefix)) return null;
  const id = hash.slice(invitePathPrefix.length).split(/[?/]/)[0];
  return id ? decodeURIComponent(id) : null;
}

function brandDelay(ms: number) {
  return { "--brand-delay": `${ms}ms` } as React.CSSProperties;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Better Auth error codes appended to callback URLs, in plain words. */
function callbackErrorText(code: string): string {
  switch (code) {
    case "INVALID_TOKEN":
      return "This link is invalid or was already used.";
    case "TOKEN_EXPIRED":
      return "This link has expired. Request a new one.";
    case "USER_NOT_FOUND":
      return "No account matches this link.";
    case "INVALID_USER":
      return "This link belongs to another account. Sign out and try again.";
    default:
      return `Sign-in failed (${code.toLowerCase().replace(/_/g, " ")}).`;
  }
}

/** Two-column brand shell shared by the sign-in, reset and invite pages. */
function AuthShell({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <main className="grid min-h-[100dvh] bg-ink lg:grid-cols-[minmax(0,1fr)_480px]">
      <section className="relative isolate hidden overflow-hidden border-r border-line p-10 lg:flex lg:flex-col lg:justify-between">
        <div className="ascii-backdrop absolute inset-0 -z-10">
          <AsciiField />
        </div>
        <a
          aria-label="Rinci Hub home"
          className="brand-in flex w-fit items-center gap-3"
          href="#/"
          style={brandDelay(60)}
        >
          <PixelLogo label="Rinci" width={82} />
          <span className="pixel-type text-[11px] text-signal">Hub</span>
        </a>
        <div className="brand-in max-w-xl" style={brandDelay(160)}>
          <p className="pixel-type mb-4 text-[11px] text-faint">
            Transactional email API
          </p>
          <h1 className="max-w-[18ch] text-[40px] leading-[1.08] font-medium tracking-tight text-balance">
            Sends, API usage and failed deliveries in one place.
          </h1>
        </div>
        <dl className="brand-in grid max-w-xl" style={brandDelay(260)}>
          {[
            ["Email API", "Queue requests and inspect delivery state"],
            ["Provider routing", "Manage SMTP, Zoho, and Resend failover"],
            ["Audit logs", "Track API errors and failed sends"],
          ].map(([label, value]) => (
            <div
              className="flex items-center justify-between gap-4 border-t border-line py-3"
              key={label}
            >
              <dt className="pixel-type text-[11px] text-paper">{label}</dt>
              <dd className="text-right text-sm text-dim">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="flex items-center justify-center px-4 py-10 sm:p-8">
        <div className="brand-in w-full max-w-sm" style={brandDelay(120)}>
          <a
            aria-label="Rinci Hub home"
            className="mb-10 flex w-fit items-center gap-3 lg:hidden"
            href="#/"
          >
            <PixelLogo label="Rinci" width={72} />
            <span className="pixel-type text-[11px] text-signal">Hub</span>
          </a>
          <p className="pixel-type text-[11px] text-faint">{eyebrow}</p>
          <h2 className="mt-3 text-[28px] leading-tight font-medium tracking-tight">
            {title}
          </h2>
          <div className="mt-2 text-sm text-dim">{description}</div>
          <div className="mt-8">{children}</div>
        </div>
      </section>
    </main>
  );
}

function TextField({
  field,
  label,
  type = "text",
  placeholder,
  autoComplete,
  mono,
}: {
  field: AnyFieldApi;
  label: string;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  mono?: boolean;
}) {
  const invalid = field.state.meta.errors.length > 0;
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <Input
        aria-invalid={invalid}
        autoComplete={autoComplete}
        className={mono ? "h-10 font-mono text-sm" : "h-10"}
        id={field.name}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        placeholder={placeholder}
        type={type}
        value={String(field.state.value ?? "")}
      />
      <FieldError errors={field.state.meta.errors} />
    </Field>
  );
}

function ErrorAlert({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <Alert>
      <MailIcon />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

const requireEmail = ({ value }: { value: string }) =>
  /^\S+@\S+\.\S+$/.test(value.trim()) ? undefined : "Enter a valid email.";
const requirePassword = ({ value }: { value: string }) =>
  value.length >= minPasswordLength
    ? undefined
    : `Use at least ${minPasswordLength} characters.`;

// ---------------------------------------------------------------- social

function SocialButtons({ returnHash }: { returnHash: string }) {
  const [pending, setPending] = useState<"google" | "github" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function start(provider: "google" | "github") {
    setPending(provider);
    setError(null);
    sessionStorage.removeItem(tokenKey);
    // On success the client redirects to the provider; the server handles
    // the callback and sends the browser back to `callbackURL`.
    const { error: authError } = await authClient.signIn.social({
      provider,
      callbackURL: dashboardUrl(returnHash),
      errorCallbackURL: dashboardUrl(signInPath),
    });
    if (authError) {
      setError(authErrorMessage(authError, `Could not start ${provider} sign-in`));
      setPending(null);
    }
  }

  return (
    <div className="grid gap-2">
      <Button
        className="h-10"
        disabled={pending !== null}
        onClick={() => void start("google")}
        type="button"
        variant="outline"
      >
        {pending === "google" ? "Redirecting..." : "Continue with Google"}
      </Button>
      <Button
        className="h-10"
        disabled={pending !== null}
        onClick={() => void start("github")}
        type="button"
        variant="outline"
      >
        {pending === "github" ? "Redirecting..." : "Continue with GitHub"}
      </Button>
      <ErrorAlert message={error} />
    </div>
  );
}

// ---------------------------------------------------------------- email forms

function EmailSignInForm({
  returnHash,
  onLogin,
  onForgot,
}: {
  returnHash: string;
  onLogin: (session: AuthSession) => void;
  onForgot: (email: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const form = useForm({
    defaultValues: { email: "", password: "" },
    onSubmit: async ({ value }) => {
      setError(null);
      setUnverified(null);
      setResent(false);
      const email = value.email.trim();
      const { error: authError } = await authClient.signIn.email({
        email,
        password: value.password,
        callbackURL: dashboardUrl(returnHash),
      });
      if (authError) {
        if (authError.status === 403) {
          setUnverified(email);
          return;
        }
        setError(authErrorMessage(authError, "Sign-in failed"));
        return;
      }
      try {
        sessionStorage.removeItem(tokenKey);
        const session = await loadSession(null);
        rememberTenant(session);
        onLogin(session);
      } catch (err) {
        setError(errorText(err, "Could not load your account"));
      }
    },
  });

  const resend = useMutation({
    mutationFn: async (email: string) => {
      const { error: authError } = await authClient.sendVerificationEmail({
        email,
        callbackURL: dashboardUrl(returnHash),
      });
      if (authError) throw new Error(authErrorMessage(authError, "Could not send the email"));
    },
    onSuccess: () => setResent(true),
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <FieldGroup>
        <form.Field name="email" validators={{ onChange: requireEmail }}>
          {(field) => (
            <TextField
              autoComplete="email"
              field={field}
              label="Email"
              placeholder="you@example.com"
              type="email"
            />
          )}
        </form.Field>
        <form.Field
          name="password"
          validators={{
            onChange: ({ value }) => (value ? undefined : "Enter your password."),
          }}
        >
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor={field.name}>Password</FieldLabel>
                <button
                  className="text-xs text-dim underline-offset-4 hover:text-paper hover:underline"
                  onClick={() => onForgot(form.state.values.email)}
                  type="button"
                >
                  Forgot password?
                </button>
              </div>
              <Input
                aria-invalid={field.state.meta.errors.length > 0}
                autoComplete="current-password"
                className="h-10"
                id={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                type="password"
                value={field.state.value}
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>
        <ErrorAlert message={error} />
        {unverified ? (
          <Alert>
            <MailIcon />
            <AlertDescription className="grid gap-2">
              <span>
                Verify your email first. We sent a link to {unverified} when you
                signed up.
              </span>
              {resent ? (
                <span>A new verification link is on its way.</span>
              ) : (
                <Button
                  className="w-fit"
                  disabled={resend.isPending}
                  onClick={() => resend.mutate(unverified)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {resend.isPending ? "Sending..." : "Resend verification email"}
                </Button>
              )}
              {resend.error ? <span>{resend.error.message}</span> : null}
            </AlertDescription>
          </Alert>
        ) : null}
        <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
          {([canSubmit, isSubmitting]) => (
            <Button
              className="pixel-type h-10 text-[12px]"
              disabled={!canSubmit || Boolean(isSubmitting)}
              type="submit"
            >
              <MailIcon data-icon="inline-start" />
              {isSubmitting ? "Signing in..." : "Sign in"}
            </Button>
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

function SignUpForm({ returnHash }: { returnHash: string }) {
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { name: "", email: "", password: "" },
    onSubmit: async ({ value }) => {
      setError(null);
      const email = value.email.trim();
      const { error: authError } = await authClient.signUp.email({
        name: value.name.trim(),
        email,
        password: value.password,
        // The verification link signs the user in and lands here.
        callbackURL: dashboardUrl(returnHash),
      });
      if (authError) {
        setError(authErrorMessage(authError, "Sign-up failed"));
        return;
      }
      setSentTo(email);
    },
  });

  if (sentTo) {
    return (
      <Notice>
        Check your email to verify your account. We sent a link to {sentTo};
        opening it signs you in.
      </Notice>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <FieldGroup>
        <form.Field
          name="name"
          validators={{
            onChange: ({ value }) => (value.trim() ? undefined : "Enter your name."),
          }}
        >
          {(field) => (
            <TextField autoComplete="name" field={field} label="Name" placeholder="Ada Lovelace" />
          )}
        </form.Field>
        <form.Field name="email" validators={{ onChange: requireEmail }}>
          {(field) => (
            <TextField
              autoComplete="email"
              field={field}
              label="Email"
              placeholder="you@example.com"
              type="email"
            />
          )}
        </form.Field>
        <form.Field name="password" validators={{ onChange: requirePassword }}>
          {(field) => (
            <TextField
              autoComplete="new-password"
              field={field}
              label="Password"
              placeholder={`At least ${minPasswordLength} characters`}
              type="password"
            />
          )}
        </form.Field>
        <ErrorAlert message={error} />
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting, state.values]}
        >
          {([canSubmit, isSubmitting, values]) => {
            const current = values as { name: string; email: string; password: string };
            const filled =
              current.name.trim() &&
              current.email.trim() &&
              current.password.length >= minPasswordLength;
            return (
              <Button
                className="pixel-type h-10 text-[12px]"
                disabled={!canSubmit || Boolean(isSubmitting) || !filled}
                type="submit"
              >
                <UserPlusIcon data-icon="inline-start" />
                {isSubmitting ? "Creating..." : "Create account"}
              </Button>
            );
          }}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

function ForgotPasswordForm({ initialEmail }: { initialEmail: string }) {
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { email: initialEmail },
    onSubmit: async ({ value }) => {
      setError(null);
      const email = value.email.trim();
      const { error: authError } = await authClient.requestPasswordReset({
        email,
        redirectTo: dashboardUrl(resetPasswordPath),
      });
      if (authError) {
        setError(authErrorMessage(authError, "Could not send the reset email"));
        return;
      }
      setSentTo(email);
    },
  });

  if (sentTo) {
    return (
      <Notice>
        If an account exists for {sentTo}, a password reset link is on its way.
      </Notice>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <FieldGroup>
        <form.Field name="email" validators={{ onChange: requireEmail }}>
          {(field) => (
            <TextField
              autoComplete="email"
              field={field}
              label="Email"
              placeholder="you@example.com"
              type="email"
            />
          )}
        </form.Field>
        <ErrorAlert message={error} />
        <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
          {([canSubmit, isSubmitting]) => (
            <Button
              className="pixel-type h-10 text-[12px]"
              disabled={!canSubmit || Boolean(isSubmitting)}
              type="submit"
            >
              <MailIcon data-icon="inline-start" />
              {isSubmitting ? "Sending..." : "Send reset link"}
            </Button>
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

function TokenSignInForm({ onLogin }: { onLogin: (session: AuthSession) => void }) {
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { token: "" },
    onSubmit: async ({ value }) => {
      const token = value.token.trim();
      setError(null);
      try {
        const session = await loadSession(token, null);
        sessionStorage.setItem(tokenKey, token);
        rememberTenant(session);
        onLogin(session);
      } catch (err) {
        setError(errorText(err, "Login failed"));
      }
    },
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <FieldGroup>
        <form.Field
          name="token"
          validators={{
            onChange: ({ value }) =>
              value.trim().length >= 16 ? undefined : "Enter a valid token.",
          }}
        >
          {(field) => (
            <TextField
              autoComplete="current-password"
              field={field}
              label="API token"
              mono
              placeholder="hub_... or service key"
              type="password"
            />
          )}
        </form.Field>
        <ErrorAlert message={error} />
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting, state.values.token]}
        >
          {([canSubmit, isSubmitting, token]) => (
            <Button
              className="pixel-type h-10 text-[12px]"
              disabled={!canSubmit || Boolean(isSubmitting) || String(token).trim().length < 16}
              type="submit"
              variant="secondary"
            >
              <KeyRoundIcon data-icon="inline-start" />
              {isSubmitting ? "Checking..." : "Open dashboard"}
            </Button>
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

// ---------------------------------------------------------------- sign-in page

type AuthMode = "sign-in" | "sign-up" | "forgot";

/**
 * Sign-in, sign-up and forgot-password forms, social buttons, and the
 * collapsed API-key sign-in. `returnHash` is where email verification and
 * social sign-in bring the browser back to.
 */
function AuthForms({
  onLogin,
  returnHash,
  mode,
  onModeChange,
}: {
  onLogin: (session: AuthSession) => void;
  returnHash: string;
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
}) {
  const [forgotEmail, setForgotEmail] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [callbackError] = useState(() => readCallbackParam("error"));

  useEffect(() => {
    clearCallbackParams();
  }, []);

  return (
    <div className="grid gap-6">
      {callbackError ? <ErrorAlert message={callbackErrorText(callbackError)} /> : null}
      {mode === "forgot" ? (
        <ForgotPasswordForm initialEmail={forgotEmail} />
      ) : (
        <>
          <SocialButtons returnHash={returnHash} />
          <FieldSeparator>
            or with email
          </FieldSeparator>
          {mode === "sign-in" ? (
            <EmailSignInForm
              onForgot={(email) => {
                setForgotEmail(email);
                onModeChange("forgot");
              }}
              onLogin={onLogin}
              returnHash={returnHash}
            />
          ) : (
            <SignUpForm returnHash={returnHash} />
          )}
        </>
      )}
      <p className="text-sm text-dim">
        {mode === "sign-in" ? (
          <>
            New to Rinci Hub?{" "}
            <button
              className="text-paper underline-offset-4 hover:text-signal hover:underline"
              onClick={() => onModeChange("sign-up")}
              type="button"
            >
              Create an account
            </button>
          </>
        ) : (
          <>
            {mode === "sign-up" ? "Already have an account? " : "Remembered it? "}
            <button
              className="text-paper underline-offset-4 hover:text-signal hover:underline"
              onClick={() => onModeChange("sign-in")}
              type="button"
            >
              Sign in
            </button>
          </>
        )}
      </p>
      {mode === "sign-in" ? (
        <div className="grid gap-4 border-t border-line pt-4">
          <Button
            aria-expanded={showToken}
            className="w-fit px-0 text-dim hover:bg-transparent hover:text-paper"
            onClick={() => setShowToken((open) => !open)}
            type="button"
            variant="ghost"
          >
            <KeyRoundIcon data-icon="inline-start" />
            Use an API key or service key
            {showToken ? (
              <ChevronUpIcon data-icon="inline-end" />
            ) : (
              <ChevronDownIcon data-icon="inline-end" />
            )}
          </Button>
          {showToken ? <TokenSignInForm onLogin={onLogin} /> : null}
        </div>
      ) : null}
    </div>
  );
}

const modeCopy: Record<AuthMode, { eyebrow: string; title: string; description: string }> = {
  "sign-in": {
    eyebrow: "Sign in",
    title: "Rinci Hub",
    description: "Sign in with your email, Google or GitHub.",
  },
  "sign-up": {
    eyebrow: "Create account",
    title: "Rinci Hub",
    description: "We'll email you a link to verify your address.",
  },
  forgot: {
    eyebrow: "Reset password",
    title: "Forgot your password?",
    description: "Enter your email and we'll send you a reset link.",
  },
};

export function SignInPage({
  onLogin,
  returnHash = dashboardPagePath("overview"),
  title,
  description,
}: {
  onLogin: (session: AuthSession) => void;
  returnHash?: string;
  title?: string;
  description?: React.ReactNode;
}) {
  const [mode, setMode] = useState<AuthMode>("sign-in");
  const copy = modeCopy[mode];
  return (
    <AuthShell
      description={mode === "forgot" ? copy.description : (description ?? copy.description)}
      eyebrow={copy.eyebrow}
      title={mode === "forgot" ? copy.title : (title ?? copy.title)}
    >
      <AuthForms mode={mode} onLogin={onLogin} onModeChange={setMode} returnHash={returnHash} />
    </AuthShell>
  );
}

// ---------------------------------------------------------------- reset password

export function ResetPasswordPage() {
  const [token] = useState(() => readCallbackParam("token"));
  const [linkError] = useState(() => readCallbackParam("error"));
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    clearCallbackParams();
  }, []);

  const form = useForm({
    defaultValues: { password: "", confirm: "" },
    onSubmit: async ({ value }) => {
      if (!token) return;
      setError(null);
      const { error: authError } = await authClient.resetPassword({
        newPassword: value.password,
        token,
      });
      if (authError) {
        setError(authErrorMessage(authError, "Could not reset the password"));
        return;
      }
      setDone(true);
    },
  });

  const signInLink = (
    <a
      className="text-paper underline-offset-4 hover:text-signal hover:underline"
      href={signInPath}
    >
      Back to sign in
    </a>
  );

  let body: React.ReactNode;
  if (done) {
    body = (
      <div className="grid gap-4">
        <Alert>
          <CheckIcon />
          <AlertDescription>Your password was updated. Sign in with the new one.</AlertDescription>
        </Alert>
        <Button asChild className="pixel-type h-10 text-[12px]">
          <a href={signInPath}>Sign in</a>
        </Button>
      </div>
    );
  } else if (!token) {
    body = (
      <div className="grid gap-4">
        <ErrorAlert
          message={
            linkError
              ? callbackErrorText(linkError)
              : "This page needs the link from the password reset email."
          }
        />
        <p className="text-sm text-dim">{signInLink}</p>
      </div>
    );
  } else {
    body = (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void form.handleSubmit();
        }}
      >
        <FieldGroup>
          <form.Field name="password" validators={{ onChange: requirePassword }}>
            {(field) => (
              <TextField
                autoComplete="new-password"
                field={field}
                label="New password"
                placeholder={`At least ${minPasswordLength} characters`}
                type="password"
              />
            )}
          </form.Field>
          <form.Field
            name="confirm"
            validators={{
              onChangeListenTo: ["password"],
              onChange: ({ value, fieldApi }) =>
                value === fieldApi.form.getFieldValue("password")
                  ? undefined
                  : "Passwords don't match.",
            }}
          >
            {(field) => (
              <TextField
                autoComplete="new-password"
                field={field}
                label="Confirm password"
                type="password"
              />
            )}
          </form.Field>
          <ErrorAlert message={error} />
          <form.Subscribe
            selector={(state) => [state.canSubmit, state.isSubmitting, state.values]}
          >
            {([canSubmit, isSubmitting, values]) => {
              const current = values as { password: string; confirm: string };
              const ready =
                current.password.length >= minPasswordLength &&
                current.password === current.confirm;
              return (
                <Button
                  className="pixel-type h-10 text-[12px]"
                  disabled={!canSubmit || Boolean(isSubmitting) || !ready}
                  type="submit"
                >
                  <KeyRoundIcon data-icon="inline-start" />
                  {isSubmitting ? "Saving..." : "Set new password"}
                </Button>
              );
            }}
          </form.Subscribe>
          <p className="text-sm text-dim">{signInLink}</p>
        </FieldGroup>
      </form>
    );
  }

  return (
    <AuthShell
      description="Choose a new password for your account."
      eyebrow="Reset password"
      title="Set a new password"
    >
      {body}
    </AuthShell>
  );
}

// ---------------------------------------------------------------- invitations

function formatDate(value: string | Date) {
  return new Date(value).toLocaleString();
}

/**
 * `#/invite/<id>`: sign in (or sign up) first, then accept or decline the
 * invitation and switch to its tenant.
 */
export function InvitePage({
  invitationId,
  session,
  onSession,
  onSignOut,
}: {
  invitationId: string;
  session: AuthSession | null;
  onSession: (session: AuthSession) => void;
  onSignOut: () => void;
}) {
  const returnHash = `${invitePathPrefix}${encodeURIComponent(invitationId)}`;

  if (!session) {
    return (
      <SignInPage
        description="Sign in or create an account with the email address the invitation was sent to."
        onLogin={onSession}
        returnHash={returnHash}
        title="Join a tenant"
      />
    );
  }

  if (session.method !== "session") {
    return (
      <AuthShell
        description="Invitations are accepted with an account, not an API key."
        eyebrow="Invitation"
        title="Join a tenant"
      >
        <div className="grid gap-4">
          <Alert>
            <AlertDescription>
              You are using an API key or service key. Sign out, then sign in with the
              email address the invitation was sent to.
            </AlertDescription>
          </Alert>
          <Button className="pixel-type h-10 text-[12px]" onClick={onSignOut} variant="outline">
            <LogOutIcon data-icon="inline-start" />
            Sign out
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <InvitationDetails
      invitationId={invitationId}
      onSession={onSession}
      onSignOut={onSignOut}
      session={session}
    />
  );
}

function InvitationDetails({
  invitationId,
  session,
  onSession,
  onSignOut,
}: {
  invitationId: string;
  session: AuthSession;
  onSession: (session: AuthSession) => void;
  onSignOut: () => void;
}) {
  const invitationQuery = useQuery({
    queryKey: ["invitation", session.user.id, invitationId],
    queryFn: async () => {
      const { data, error } = await authClient.organization.getInvitation({
        query: { id: invitationId },
      });
      if (error || !data) {
        throw new Error(authErrorMessage(error, "Invitation not found"));
      }
      return data;
    },
    retry: false,
  });

  const accept = useMutation({
    mutationFn: async () => {
      const { data, error } = await authClient.organization.acceptInvitation({
        invitationId,
      });
      if (error || !data) throw new Error(authErrorMessage(error, "Could not accept the invitation"));
      // Refresh Better Auth's cached session cookie (active tenant changed).
      await authClient.getSession({ query: { disableCookieCache: true } }).catch(() => undefined);
      const tenant = invitationQuery.data?.organizationSlug ?? data.invitation.organizationId;
      return loadSession(null, tenant);
    },
    onSuccess: (next) => {
      rememberTenant(next);
      window.history.replaceState(null, "", dashboardPagePath("overview"));
      onSession(next);
    },
  });

  const decline = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.organization.rejectInvitation({ invitationId });
      if (error) throw new Error(authErrorMessage(error, "Could not decline the invitation"));
    },
    onSuccess: () => {
      window.location.hash = dashboardPagePath("overview");
    },
  });

  const invitation = invitationQuery.data;
  const busy = accept.isPending || decline.isPending;
  const actionError = accept.error ?? decline.error;

  return (
    <AuthShell
      description={
        <>
          Signed in as <span className="text-paper">{session.user.email}</span>.
        </>
      }
      eyebrow="Invitation"
      title={invitation ? `Join ${invitation.organizationName}` : "Join a tenant"}
    >
      <div className="grid gap-4">
        {invitationQuery.isPending ? (
          <div className="grid gap-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : invitationQuery.error ? (
          <>
            <ErrorAlert message={invitationQuery.error.message} />
            <p className="text-sm text-dim">
              The invitation may have expired, been cancelled, or been sent to another
              email address.
            </p>
          </>
        ) : invitation ? (
          <>
            <dl className="grid">
              {[
                ["Tenant", invitation.organizationName],
                ["Role", <Badge key="role" variant="secondary">{invitation.role}</Badge>],
                ["Invited by", invitation.inviterEmail],
                ["For", invitation.email],
                ["Expires", formatDate(invitation.expiresAt)],
              ].map(([label, value]) => (
                <div
                  className="flex items-center justify-between gap-4 border-t border-line py-3"
                  key={String(label)}
                >
                  <dt className="pixel-type text-[11px] text-faint">{label}</dt>
                  <dd className="truncate text-right text-sm text-paper">{value}</dd>
                </div>
              ))}
            </dl>
            <ErrorAlert message={actionError ? actionError.message : null} />
            <div className="grid grid-cols-2 gap-2">
              <Button
                className="pixel-type h-10 text-[12px]"
                disabled={busy}
                onClick={() => accept.mutate()}
              >
                <CheckIcon data-icon="inline-start" />
                {accept.isPending ? "Joining..." : "Accept"}
              </Button>
              <Button
                className="pixel-type h-10 text-[12px]"
                disabled={busy}
                onClick={() => decline.mutate()}
                variant="outline"
              >
                <XIcon data-icon="inline-start" />
                {decline.isPending ? "Declining..." : "Decline"}
              </Button>
            </div>
          </>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-sm text-dim">
          <a
            className="underline-offset-4 hover:text-paper hover:underline"
            href={dashboardPagePath("overview")}
          >
            Go to dashboard
          </a>
          <button
            className="underline-offset-4 hover:text-paper hover:underline"
            onClick={onSignOut}
            type="button"
          >
            Use another account
          </button>
        </div>
      </div>
    </AuthShell>
  );
}

