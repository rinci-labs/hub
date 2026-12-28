import React, { useEffect, useState } from "react";
import { branding } from "@/branding";
import { BrandAscii, BrandWordmark } from "@/components/brand";
import { useTurnstile } from "@/components/turnstile";
import { useForm, type AnyFieldApi } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  KeyRoundIcon,
  LogOutIcon,
  MailIcon,
  ShieldCheckIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import type { AuthSession } from "../api";
import { authConfigQueryKey, useAuthConfig, type AuthConfig } from "../auth-config";
import {
  authClient,
  authErrorMessage,
  clearCallbackParams,
  dashboardUrl,
  readCallbackParam,
} from "../auth-client";
import { invitePathPrefix, resetPasswordPath, signInPath } from "../paths";
import { loadSession, rememberTenant } from "../session";
import { tokenKey } from "../session-probe";
import { dashboardPagePath } from "./routes";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GitHubLogo, GoogleLogo } from "@/components/provider-logos";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

const minPasswordLength = 10;
const totpLength = 6;
const signUpClosedText = "Sign-up is closed. Ask an admin for an invitation.";

function brandDelay(ms: number) {
  return { "--brand-delay": `${ms}ms` } as React.CSSProperties;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** "a", "a or b", "a, b or c". */
function orList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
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
    // Refusals of assertAccountMayBeCreated (apps/api/src/libs/auth.ts).
    case "SIGN_UP_CLOSED":
      return "No account here uses this email address. Ask an admin for an invitation.";
    case "EMAIL_DOMAIN_NOT_ALLOWED":
      return "Accounts for this email domain are not allowed here.";
    case "PROVIDER_EMAIL_NOT_VERIFIED":
      return "Verify your email address with Google or GitHub first, then try again.";
    case "EMAIL_RESERVED":
      return "This email address is reserved.";
    case "SIGN_UP_UNAVAILABLE":
      return "Sign-in is not ready yet. Try again shortly.";
    default:
      return `Sign-in failed (${code.toLowerCase().replace(/_/g, " ")}).`;
  }
}

/** Load the cookie session Better Auth just created and hand it to the app. */
async function finishCookieSignIn(onLogin: (session: AuthSession) => void): Promise<void> {
  sessionStorage.removeItem(tokenKey);
  const session = await loadSession(null);
  rememberTenant(session);
  onLogin(session);
}

/** Centered card shared by the sign-in, setup, reset and invite pages. */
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
    <main className="relative isolate flex min-h-[100dvh] flex-col items-center justify-center overflow-hidden bg-ink px-4 py-10">
      {/* The brand mark, faint, behind the form. Decoration only. */}
      <div aria-hidden="true" className="ascii-backdrop absolute inset-0 -z-10 hidden sm:block">
        <BrandAscii />
      </div>
      <a
        aria-label={`${branding.name} home`}
        className="brand-in mb-8 flex items-center gap-3"
        href="#/"
        style={brandDelay(60)}
      >
        <BrandWordmark height={26} />
      </a>
      <section
        aria-label={eyebrow}
        className="brand-in w-full max-w-[420px] rounded-2xl border border-line bg-ink-2/95 p-6 sm:p-8"
        style={brandDelay(140)}
      >
        <h1 className="text-[24px] leading-tight font-medium tracking-tight">{title}</h1>
        <div className="mt-2 text-sm text-dim">{description}</div>
        <div className="mt-7">{children}</div>
      </section>
    </main>
  );
}

/** Placeholder card while the install's sign-in options load. */
function AuthLoading() {
  return (
    <AuthShell description={<Skeleton className="h-4 w-3/4" />} eyebrow="Sign in" title={branding.name}>
      <div aria-busy="true" className="grid gap-3">
        <span className="sr-only" role="status">
          Loading sign-in options
        </span>
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    </AuthShell>
  );
}

function TextField({
  field,
  label,
  type = "text",
  placeholder,
  autoComplete,
  mono,
  description,
}: {
  field: AnyFieldApi;
  label: string;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  mono?: boolean;
  description?: React.ReactNode;
}) {
  const invalid = field.state.meta.errors.length > 0;
  const descriptionId = description ? `${field.name}-description` : undefined;
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <Input
        aria-describedby={descriptionId}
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
      {description ? (
        <FieldDescription className="text-xs text-dim" id={descriptionId}>
          {description}
        </FieldDescription>
      ) : null}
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

function SubmitButton({
  disabled,
  icon,
  busy,
  label,
  busyLabel,
  variant,
}: {
  disabled: boolean;
  icon: React.ReactNode;
  busy: boolean;
  label: string;
  busyLabel: string;
  variant?: "secondary";
}) {
  return (
    <Button
      className="pixel-type h-10 text-[12px]"
      disabled={disabled || busy}
      type="submit"
      {...(variant ? { variant } : {})}
    >
      {icon}
      {busy ? busyLabel : label}
    </Button>
  );
}

const requireEmail = ({ value }: { value: string }) =>
  /^\S+@\S+\.\S+$/.test(value.trim()) ? undefined : "Enter a valid email.";
const requirePassword = ({ value }: { value: string }) =>
  value.length >= minPasswordLength
    ? undefined
    : `Use at least ${minPasswordLength} characters.`;

/** Submit handler for the forms below: no native submit, no bubbling. */
function submitWith(handleSubmit: () => Promise<unknown>) {
  return (event: React.FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void handleSubmit();
  };
}

// ---------------------------------------------------------------- social

function SocialButtons({
  returnHash,
  google,
  github,
}: {
  returnHash: string;
  google: boolean;
  github: boolean;
}) {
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

  if (!google && !github) return null;
  return (
    <div className="grid gap-2">
      {google ? (
        <Button
          className="h-10"
          disabled={pending !== null}
          onClick={() => void start("google")}
          type="button"
          variant="outline"
        >
          <GoogleLogo />
          {pending === "google" ? "Redirecting..." : "Continue with Google"}
        </Button>
      ) : null}
      {github ? (
        <Button
          className="h-10"
          disabled={pending !== null}
          onClick={() => void start("github")}
          type="button"
          variant="outline"
        >
          <GitHubLogo />
          {pending === "github" ? "Redirecting..." : "Continue with GitHub"}
        </Button>
      ) : null}
      <ErrorAlert message={error} />
    </div>
  );
}

// ---------------------------------------------------------------- email forms

function EmailSignInForm({
  returnHash,
  turnstileSiteKey,
  onLogin,
  onForgot,
  onTwoFactor,
}: {
  returnHash: string;
  turnstileSiteKey: string | null;
  onLogin: (session: AuthSession) => void;
  onForgot: (email: string) => void;
  onTwoFactor: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const captcha = useTurnstile(turnstileSiteKey);
  const form = useForm({
    defaultValues: { email: "", password: "" },
    onSubmit: async ({ value }) => {
      setError(null);
      setUnverified(null);
      setResent(false);
      const email = value.email.trim();
      const { data, error: authError } = await authClient.signIn.email({
        email,
        password: value.password,
        callbackURL: dashboardUrl(returnHash),
        fetchOptions: { headers: captcha.headers() },
      });
      captcha.reset();
      if (authError) {
        // 403 also answers a failed captcha (VERIFICATION_FAILED); only an
        // unverified address gets the resend prompt.
        if (authError.status === 403 && (!authError.code || authError.code === "EMAIL_NOT_VERIFIED")) {
          setUnverified(email);
          return;
        }
        setError(authErrorMessage(authError, "Sign-in failed"));
        return;
      }
      if ((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
        onTwoFactor();
        return;
      }
      try {
        await finishCookieSignIn(onLogin);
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
    <form onSubmit={submitWith(form.handleSubmit)}>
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
                <Button
 variant="link"
                  className="text-xs text-dim underline-offset-4 data-[hovered]:text-paper data-[hovered]:underline h-auto p-0 font-normal"
                  onPress={() => onForgot(form.state.values.email)}
                  type="button"
                >
                  Forgot password?
                </Button>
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
        {captcha.widget}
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
            <SubmitButton
              busy={Boolean(isSubmitting)}
              busyLabel="Signing in..."
              disabled={!canSubmit || !captcha.ready}
              icon={<MailIcon data-icon="inline-start" />}
              label="Sign in"
            />
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

function allowedDomainsHint(domains: string[]): string | null {
  if (domains.length === 0) return null;
  return `Use an email address at ${orList(domains)}.`;
}

/**
 * Name, email and password. With email verification on, ends on a "check
 * your email" notice; otherwise the new account is signed in at once.
 */
function SignUpForm({
  returnHash,
  config,
  onLogin,
  onCreated,
  afterNotice,
}: {
  returnHash: string;
  config: AuthConfig;
  onLogin: (session: AuthSession) => void;
  onCreated?: () => void;
  afterNotice?: React.ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [adminCreated, setAdminCreated] = useState(false);
  const captcha = useTurnstile(config.turnstileSiteKey);
  const domainsHint = allowedDomainsHint(config.allowedEmailDomains);
  const form = useForm({
    defaultValues: { name: "", email: "", password: "" },
    onSubmit: async ({ value }) => {
      setError(null);
      const email = value.email.trim();
      const { data, error: authError } = await authClient.signUp.email({
        name: value.name.trim(),
        email,
        password: value.password,
        // The verification link signs the user in and lands here.
        callbackURL: dashboardUrl(returnHash),
        fetchOptions: { headers: captcha.headers() },
      });
      captcha.reset();
      if (authError) {
        setError(authErrorMessage(authError, "Sign-up failed"));
        return;
      }
      onCreated?.();
      // Without verification Better Auth signs the new account in (it returns a token).
      if (!config.requireEmailVerification && data?.token) {
        try {
          await finishCookieSignIn(onLogin);
        } catch (err) {
          setError(errorText(err, "Your account was created, but loading it failed. Sign in to continue."));
        }
        return;
      }
      // The first admin's address counts as verified (the API marks it so):
      // sign straight in instead of waiting for an email that isn't needed.
      if (config.needsSetup && config.firstUserBecomesAdmin) {
        const signIn = await authClient.signIn.email({ email, password: value.password });
        if (!signIn.error) {
          try {
            await finishCookieSignIn(onLogin);
            return;
          } catch {
            // Fall through to the sign-in prompt below.
          }
        }
        setAdminCreated(true);
        return;
      }
      setSentTo(email);
    },
  });

  if (adminCreated) {
    return (
      <div className="grid gap-4">
        <Notice>Your admin account is ready. Sign in with the email and password you just chose.</Notice>
        {afterNotice}
      </div>
    );
  }

  if (sentTo) {
    return (
      <div className="grid gap-4">
        <Notice>
          Check your email to verify your account. We sent a link to {sentTo};
          opening it signs you in.
        </Notice>
        {afterNotice}
      </div>
    );
  }

  return (
    <form onSubmit={submitWith(form.handleSubmit)}>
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
              description={domainsHint}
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
        {captcha.widget}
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
              <SubmitButton
                busy={Boolean(isSubmitting)}
                busyLabel="Creating..."
                disabled={!canSubmit || !filled || !captcha.ready}
                icon={<UserPlusIcon data-icon="inline-start" />}
                label="Create account"
              />
            );
          }}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

function ForgotPasswordForm({
  initialEmail,
  turnstileSiteKey,
}: {
  initialEmail: string;
  turnstileSiteKey: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const captcha = useTurnstile(turnstileSiteKey);
  const form = useForm({
    defaultValues: { email: initialEmail },
    onSubmit: async ({ value }) => {
      setError(null);
      const email = value.email.trim();
      const { error: authError } = await authClient.requestPasswordReset({
        email,
        redirectTo: dashboardUrl(resetPasswordPath),
        fetchOptions: { headers: captcha.headers() },
      });
      captcha.reset();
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
    <form onSubmit={submitWith(form.handleSubmit)}>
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
        {captcha.widget}
        <ErrorAlert message={error} />
        <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
          {([canSubmit, isSubmitting]) => (
            <SubmitButton
              busy={Boolean(isSubmitting)}
              busyLabel="Sending..."
              disabled={!canSubmit || !captcha.ready}
              icon={<MailIcon data-icon="inline-start" />}
              label="Send reset link"
            />
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

/**
 * Second step for accounts with two-factor sign-in: a code from the
 * authenticator app, or one of the backup codes. Better Auth keeps the
 * pending sign-in in a short-lived cookie between the two steps.
 */
function TwoFactorForm({
  onLogin,
  onCancel,
}: {
  onLogin: (session: AuthSession) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { code: "", backup: false, trustDevice: false },
    onSubmit: async ({ value }) => {
      setError(null);
      const code = value.code.trim();
      const { error: authError } = value.backup
        ? await authClient.twoFactor.verifyBackupCode({ code, trustDevice: value.trustDevice })
        : await authClient.twoFactor.verifyTotp({ code, trustDevice: value.trustDevice });
      if (authError) {
        setError(authErrorMessage(authError, "That code did not work. Try again."));
        return;
      }
      try {
        await finishCookieSignIn(onLogin);
      } catch (err) {
        setError(errorText(err, "Could not load your account"));
      }
    },
  });

  return (
    <form onSubmit={submitWith(form.handleSubmit)}>
      <FieldGroup>
        <form.Subscribe selector={(state) => state.values.backup}>
          {(backup) => (
            <form.Field name="code">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor="two-factor-code">
                    {backup ? "Backup code" : "Authentication code"}
                  </FieldLabel>
                  <Input
                    autoComplete={backup ? "off" : "one-time-code"}
                    className="h-10 font-mono text-sm tracking-widest"
                    id="two-factor-code"
                    inputMode={backup ? "text" : "numeric"}
                    maxLength={backup ? 64 : totpLength}
                    onBlur={field.handleBlur}
                    onChange={(event) =>
                      field.handleChange(
                        backup
                          ? event.target.value
                          : event.target.value.replace(/\D/g, "").slice(0, totpLength),
                      )
                    }
                    placeholder={backup ? "xxxxx-xxxxx" : "123456"}
                    value={field.state.value}
                  />
                  <FieldDescription className="text-xs text-dim">
                    {backup
                      ? "Each backup code works once."
                      : `Enter the ${totpLength}-digit code from your authenticator app.`}
                  </FieldDescription>
                </Field>
              )}
            </form.Field>
          )}
        </form.Subscribe>
        <form.Field name="trustDevice">
          {(field) => (
            <div className="flex items-center gap-2.5">
              <Checkbox
                aria-labelledby="two-factor-trust"
                checked={field.state.value}
                onCheckedChange={(checked) => field.handleChange(checked)}
              />
              <span className="text-sm" id="two-factor-trust">
                Trust this device for 30 days
              </span>
            </div>
          )}
        </form.Field>
        <ErrorAlert message={error} />
        <form.Subscribe
          selector={(state) => [state.isSubmitting, state.values.code, state.values.backup] as const}
        >
          {([isSubmitting, code, backup]) => (
            <SubmitButton
              busy={isSubmitting}
              busyLabel="Verifying..."
              disabled={backup ? !code.trim() : code.length !== totpLength}
              icon={<ShieldCheckIcon data-icon="inline-start" />}
              label="Verify"
            />
          )}
        </form.Subscribe>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-dim">
          <form.Subscribe selector={(state) => state.values.backup}>
            {(backup) => (
              <Button
 variant="link"
                className="underline-offset-4 data-[hovered]:text-paper data-[hovered]:underline h-auto p-0 font-normal"
                onPress={() => {
                  setError(null);
                  form.setFieldValue("code", "");
                  form.setFieldValue("backup", !backup);
                }}
                type="button"
              >
                {backup ? "Use your authenticator app" : "Use a backup code"}
              </Button>
            )}
          </form.Subscribe>
          <Button
 variant="link"
            className="underline-offset-4 data-[hovered]:text-paper data-[hovered]:underline h-auto p-0 font-normal"
            onPress={onCancel}
            type="button"
          >
            Back to sign in
          </Button>
        </div>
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
    <form onSubmit={submitWith(form.handleSubmit)}>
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
            <SubmitButton
              busy={Boolean(isSubmitting)}
              busyLabel="Checking..."
              disabled={!canSubmit || String(token).trim().length < 16}
              icon={<KeyRoundIcon data-icon="inline-start" />}
              label="Open dashboard"
              variant="secondary"
            />
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}

// ---------------------------------------------------------------- sign-in page

type AuthMode = "sign-in" | "sign-up" | "forgot" | "two-factor";

const linkClass = "text-paper underline-offset-4 data-[hovered]:text-signal data-[hovered]:underline";

/**
 * Sign-in, sign-up and forgot-password forms, social buttons, the two-factor
 * step and the collapsed API-key sign-in, each shown only when the install
 * allows it. `returnHash` is where email verification and social sign-in
 * bring the browser back to.
 */
function AuthForms({
  config,
  onLogin,
  returnHash,
  mode,
  onModeChange,
  signUpAllowed,
}: {
  config: AuthConfig;
  onLogin: (session: AuthSession) => void;
  returnHash: string;
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
  signUpAllowed: boolean;
}) {
  const [forgotEmail, setForgotEmail] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [callbackError] = useState(() => readCallbackParam("error"));
  const { methods } = config;
  const social = methods.google || methods.github;

  useEffect(() => {
    clearCallbackParams();
  }, []);

  if (mode === "two-factor") {
    return <TwoFactorForm onCancel={() => onModeChange("sign-in")} onLogin={onLogin} />;
  }

  return (
    <div className="grid gap-6">
      {callbackError ? <ErrorAlert message={callbackErrorText(callbackError)} /> : null}
      {mode === "forgot" ? (
        <ForgotPasswordForm initialEmail={forgotEmail} turnstileSiteKey={config.turnstileSiteKey} />
      ) : (
        <>
          <SocialButtons github={methods.github} google={methods.google} returnHash={returnHash} />
          {social && methods.emailPassword ? <FieldSeparator>or with email</FieldSeparator> : null}
          {!methods.emailPassword ? null : mode === "sign-in" ? (
            <EmailSignInForm
              onForgot={(email) => {
                setForgotEmail(email);
                onModeChange("forgot");
              }}
              onLogin={onLogin}
              onTwoFactor={() => onModeChange("two-factor")}
              returnHash={returnHash}
              turnstileSiteKey={config.turnstileSiteKey}
            />
          ) : (
            <SignUpForm config={config} onLogin={onLogin} returnHash={returnHash} />
          )}
        </>
      )}
      <p className="text-sm text-dim">
        {mode === "sign-in" ? (
          signUpAllowed ? (
            <>
              New to {branding.name}?{" "}
              <Button
 variant="link" className={cn(linkClass, "h-auto p-0 font-normal")} onPress={() => onModeChange("sign-up")} type="button">
                Create an account
              </Button>
            </>
          ) : (
            signUpClosedText
          )
        ) : (
          <>
            {mode === "sign-up" ? "Already have an account? " : "Remembered it? "}
            <Button
 variant="link" className={cn(linkClass, "h-auto p-0 font-normal")} onPress={() => onModeChange("sign-in")} type="button">
              Sign in
            </Button>
          </>
        )}
      </p>
      {mode === "sign-in" && config.keySignIn ? (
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

function methodNames(methods: AuthConfig["methods"]): string[] {
  return [
    ...(methods.emailPassword ? ["your email"] : []),
    ...(methods.google ? ["Google"] : []),
    ...(methods.github ? ["GitHub"] : []),
  ];
}

/** "Sign in with your email, Google or GitHub.", for the methods that are on. */
function signInDescription(methods: AuthConfig["methods"]): string {
  const names = methodNames(methods);
  return names.length > 0 ? `Sign in with ${orList(names)}.` : "Sign in with an API key or service key.";
}

function signUpDescription(config: AuthConfig): string {
  if (!config.methods.emailPassword) return `Create an account with ${orList(methodNames(config.methods))}.`;
  return config.requireEmailVerification
    ? "We'll email you a link to verify your address."
    : "Choose a name, email and password.";
}

function modeCopy(mode: AuthMode, config: AuthConfig): { eyebrow: string; title: string; description: string } {
  switch (mode) {
    case "sign-up":
      return {
        eyebrow: "Create account",
        title: branding.name,
        description: signUpDescription(config),
      };
    case "forgot":
      return {
        eyebrow: "Reset password",
        title: "Forgot your password?",
        description: "Enter your email and we'll send you a reset link.",
      };
    case "two-factor":
      return {
        eyebrow: "Two-factor sign-in",
        title: "Enter your code",
        description: "Your account uses two-factor sign-in.",
      };
    default:
      return { eyebrow: "Sign in", title: branding.name, description: signInDescription(config.methods) };
  }
}

/**
 * The sign-in card. Pass `config` when it is already loaded; otherwise the
 * page reads it from `GET /api/auth/config`. `invited` keeps sign-up open on
 * invitation links, which the API accepts even when sign-up is closed.
 */
export function SignInPage({
  onLogin,
  returnHash = dashboardPagePath("overview"),
  title,
  description,
  config: givenConfig,
  invited = false,
}: {
  onLogin: (session: AuthSession) => void;
  returnHash?: string;
  title?: string;
  description?: React.ReactNode;
  config?: AuthConfig;
  invited?: boolean;
}) {
  const [mode, setMode] = useState<AuthMode>("sign-in");
  const loaded = useAuthConfig({ enabled: !givenConfig });
  const config = givenConfig ?? loaded.config;
  if (!config) return <AuthLoading />;

  const copy = modeCopy(mode, config);
  const custom = mode === "sign-in" || mode === "sign-up";
  return (
    <AuthShell
      description={custom ? (description ?? copy.description) : copy.description}
      eyebrow={copy.eyebrow}
      title={custom ? (title ?? copy.title) : copy.title}
    >
      <AuthForms
        config={config}
        mode={mode}
        onLogin={onLogin}
        onModeChange={setMode}
        returnHash={returnHash}
        signUpAllowed={(config.signUp || invited) && methodNames(config.methods).length > 0}
      />
    </AuthShell>
  );
}

// ---------------------------------------------------------------- first run

/**
 * Fresh install: no account exists yet. The first account is created here
 * (the API makes it platform admin when AUTH_FIRST_USER_ADMIN is on).
 */
export function SetupPage({
  config,
  onLogin,
  onCreated,
  onSignIn,
}: {
  config: AuthConfig;
  onLogin: (session: AuthSession) => void;
  onCreated?: () => void;
  onSignIn: () => void;
}) {
  return (
    <AuthShell
      description={
        config.firstUserBecomesAdmin
          ? "No accounts exist yet. This first account becomes the admin and manages this install."
          : "No accounts exist yet. This first account has no admin access until an operator grants it on the server."
      }
      eyebrow="Set up"
      title={config.firstUserBecomesAdmin ? "Create the admin account" : "Create the first account"}
    >
      <SignUpForm
        afterNotice={
          <Button className="pixel-type h-10 text-[12px]" onClick={onSignIn} type="button" variant="outline">
            Go to sign in
          </Button>
        }
        config={config}
        onCreated={onCreated}
        onLogin={onLogin}
        returnHash={dashboardPagePath("overview")}
      />
    </AuthShell>
  );
}

/**
 * What a signed-out visitor sees on a sign-in route: first-run setup while
 * the install has no account, the sign-in card afterwards.
 */
export function SignedOutPage({ onLogin }: { onLogin: (session: AuthSession) => void }) {
  const queryClient = useQueryClient();
  const { config } = useAuthConfig();
  // "created" keeps the setup card (and its "check your email" notice) up
  // even if the config is refetched meanwhile; "done" moves on to sign-in.
  const [setup, setSetup] = useState<"auto" | "created" | "done">("auto");

  if (!config) return <AuthLoading />;

  const signedIn = (session: AuthSession) => {
    void queryClient.invalidateQueries({ queryKey: authConfigQueryKey });
    onLogin(session);
  };

  if (setup === "created" || (setup === "auto" && config.needsSetup)) {
    return (
      <SetupPage
        config={config}
        onCreated={() => setSetup("created")}
        onLogin={signedIn}
        onSignIn={() => {
          setSetup("done");
          void queryClient.invalidateQueries({ queryKey: authConfigQueryKey });
        }}
      />
    );
  }
  return (
    <SignInPage
      config={setup === "done" ? { ...config, needsSetup: false } : config}
      onLogin={signedIn}
    />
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
        <Button className="pixel-type h-10 text-[12px]" href={signInPath}>
          Sign in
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
        invited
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
          <Button
 variant="link"
            className="underline-offset-4 data-[hovered]:text-paper data-[hovered]:underline h-auto p-0 font-normal"
            onPress={onSignOut}
            type="button"
          >
            Use another account
          </Button>
        </div>
      </div>
    </AuthShell>
  );
}

