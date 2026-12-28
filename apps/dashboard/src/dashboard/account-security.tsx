import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, DownloadIcon, KeyRoundIcon } from "lucide-react";

import type { ApiClient, AuthSession } from "@/api";
import { authClient, authErrorMessage } from "@/auth-client";
import { branding } from "@/branding";
import { FormField, FormModal, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

/** Base32 secret of an `otpauth://` URI, for typing into an app by hand. */
export function totpSecret(totpURI: string): string {
  const match = /[?&]secret=([^&#]+)/i.exec(totpURI);
  return match ? decodeURIComponent(match[1]!) : "";
}

/** The secret in groups of four, easier to read and type. */
function groupSecret(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

function fileName(): string {
  const slug = branding.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug || "account"}-backup-codes.txt`;
}

function CopyText({ value, label, children }: { value: string; label: string; children: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }
  return (
    <Button aria-label={label} className="shrink-0" onClick={() => void copy()} size="sm" variant="outline">
      {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
      {copied ? "Copied" : children}
    </Button>
  );
}

type Purpose = "enable" | "disable" | "codes";

const passwordCopy: Record<Purpose, { title: string; description: string; submit: string; pending: string }> = {
  enable: {
    title: "Turn on two-factor sign-in",
    description: "Enter your password to start. You will then scan a QR code with an authenticator app.",
    submit: "Continue",
    pending: "Checking...",
  },
  disable: {
    title: "Turn off two-factor sign-in",
    description: "Enter your password. Signing in will need only your password again.",
    submit: "Turn off",
    pending: "Turning off...",
  },
  codes: {
    title: "New backup codes",
    description: "Enter your password. Your current backup codes stop working.",
    submit: "Create codes",
    pending: "Creating...",
  },
};

type Setup = { totpURI: string; qr: string; secret: string; backupCodes: string[] };

/**
 * The signed-in user's two-factor sign-in (authenticator app, TOTP) through
 * Better Auth. Only for cookie sessions: an API key has no password to check.
 */
export function AccountSecurity({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  if (session.method !== "session") return null;
  return <AccountSecurityCard cacheKey={cacheKey} client={client} session={session} />;
}

function AccountSecurityCard({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  const id = useId();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const identityKey = ["dashboard", cacheKey, "identity-session"];
  const identity = useQuery({
    queryKey: identityKey,
    queryFn: async () => {
      const { data, error } = await authClient.getSession();
      if (error) throw new Error(authErrorMessage(error, "Could not read your account."));
      return { twoFactorEnabled: Boolean(data?.user.twoFactorEnabled) };
    },
  });
  const config = useQuery({
    queryKey: ["dashboard", cacheKey, "auth-config"],
    queryFn: () => client.authConfig(),
  });

  const [purpose, setPurpose] = useState<Purpose | null>(null);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<{ codes: string[]; fresh: "enabled" | "renewed" } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const enabled = identity.data?.twoFactorEnabled ?? false;
  const allowed = config.data?.twoFactor ?? false;

  function openPassword(next: Purpose) {
    setPassword("");
    setError(null);
    setNotice(null);
    setPurpose(next);
  }

  async function turnOff() {
    const ok = await confirm({
      title: "Turn off two-factor sign-in?",
      description: "Anyone with your password could sign in to your account.",
      confirmLabel: "Continue",
      destructive: true,
    });
    if (ok) openPassword("disable");
  }

  async function refreshIdentity() {
    await queryClient.invalidateQueries({ queryKey: identityKey });
  }

  async function submitPassword() {
    if (!purpose) return;
    setPending(true);
    setError(null);
    try {
      if (purpose === "enable") {
        const { data, error: failure } = await authClient.twoFactor.enable({ password, method: "totp" });
        if (failure || !data || !("totpURI" in data)) throw new Error(authErrorMessage(failure, "Could not start two-factor setup."));
        // Only people who turn two-factor on download the QR encoder.
        const { default: QRCode } = await import("qrcode");
        const qr = await QRCode.toDataURL(data.totpURI, { margin: 1, width: 224 });
        setSetup({ totpURI: data.totpURI, qr, secret: totpSecret(data.totpURI), backupCodes: data.backupCodes });
        setCode("");
      } else if (purpose === "disable") {
        const { error: failure } = await authClient.twoFactor.disable({ password });
        if (failure) throw new Error(authErrorMessage(failure, "Could not turn off two-factor sign-in."));
        setNotice("Two-factor sign-in is off.");
        await refreshIdentity();
      } else {
        const { data, error: failure } = await authClient.twoFactor.generateBackupCodes({ password });
        if (failure || !data) throw new Error(authErrorMessage(failure, "Could not create backup codes."));
        setAcknowledged(false);
        setCodes({ codes: data.backupCodes, fresh: "renewed" });
      }
      setPurpose(null);
      setPassword("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  }

  async function submitCode() {
    if (!setup) return;
    setPending(true);
    setError(null);
    try {
      const { error: failure } = await authClient.twoFactor.verifyTotp({ code: code.trim() });
      if (failure) throw new Error(authErrorMessage(failure, "That code did not work. Try the next one."));
      setAcknowledged(false);
      setCodes({ codes: setup.backupCodes, fresh: "enabled" });
      setSetup(null);
      await refreshIdentity();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  }

  function download() {
    if (!codes) return;
    const text = [
      `${branding.name} backup codes for ${session.user.email}`,
      "Each code works once, in place of a code from your authenticator app.",
      "",
      ...codes.codes,
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName();
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function closeCodes() {
    if (codes?.fresh === "enabled") setNotice("Two-factor sign-in is on.");
    else setNotice("New backup codes created. The old ones no longer work.");
    setCodes(null);
  }

  const loading = identity.isLoading || config.isLoading;
  const copy = purpose ? passwordCopy[purpose] : passwordCopy.enable;
  const codeValid = /^\d{6}$/.test(code.trim());

  return (
    <SectionCard
      action={
        loading ? null : enabled ? (
          <>
            <Button onClick={() => openPassword("codes")} size="sm" variant="outline">
              New backup codes
            </Button>
            <Button onClick={() => void turnOff()} size="sm" variant="destructive">
              Turn off
            </Button>
          </>
        ) : allowed ? (
          <Button onClick={() => openPassword("enable")} size="sm">
            Turn on
          </Button>
        ) : null
      }
      contentClassName="gap-3 text-sm"
      description="Your own sign-in to this dashboard"
      title="Account security"
    >
      {loading ? (
        <Skeleton className="h-10" />
      ) : identity.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {identity.error instanceof Error ? identity.error.message : "Could not read your account."}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="grid min-w-0 gap-0.5">
              <span className="font-medium">Two-factor sign-in</span>
              <span className="text-xs text-dim">
                {enabled
                  ? "Signing in asks for a code from your authenticator app."
                  : allowed
                    ? "Add a code from an authenticator app to your password."
                    : "Not available on this install."}
              </span>
            </div>
            <Badge variant={enabled ? "default" : "outline"}>{enabled ? "On" : "Off"}</Badge>
          </div>
          {notice ? (
            <p className="text-xs text-dim" role="status">
              {notice}
            </p>
          ) : null}
        </>
      )}

      <FormModal
        canSubmit={password !== ""}
        description={copy.description}
        destructive={purpose === "disable"}
        error={error}
        onOpenChange={(open) => {
          if (!open) setPurpose(null);
        }}
        onSubmit={() => void submitPassword()}
        open={purpose !== null}
        pending={pending}
        pendingLabel={copy.pending}
        size="sm"
        submitLabel={copy.submit}
        title={copy.title}
      >
        <FormField htmlFor={`${id}-password`} label="Password" required>
          <Input
            autoComplete="current-password"
            autoFocus
            id={`${id}-password`}
            onChange={(event) => setPassword(event.target.value)}
            type="password"
            value={password}
          />
        </FormField>
      </FormModal>

      <FormModal
        canSubmit={codeValid}
        description="Scan the QR code with an authenticator app, then enter the 6-digit code it shows."
        error={error}
        onOpenChange={(open) => {
          if (!open) setSetup(null);
        }}
        onSubmit={() => void submitCode()}
        open={setup !== null}
        pending={pending}
        pendingLabel="Checking..."
        submitLabel="Verify and turn on"
        title="Set up your authenticator app"
      >
        {setup ? (
          <>
            <div className="flex justify-center">
              <img
                alt="QR code for your authenticator app"
                className="size-48 rounded-lg bg-white p-2 sm:size-56"
                src={setup.qr}
              />
            </div>
            <div className="grid gap-1.5">
              <span className="text-xs text-dim" id={`${id}-secret-label`}>
                Cannot scan? Enter this key in the app instead.
              </span>
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                <code
                  aria-labelledby={`${id}-secret-label`}
                  className="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-xs break-all select-all"
                >
                  {groupSecret(setup.secret)}
                </code>
                <CopyText label="Copy setup key" value={setup.secret}>
                  Copy key
                </CopyText>
              </div>
            </div>
            <FormField htmlFor={`${id}-code`} label="Code from the app" required>
              <Input
                autoComplete="one-time-code"
                autoFocus
                id={`${id}-code`}
                inputMode="numeric"
                maxLength={6}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                pattern="[0-9]{6}"
                placeholder="123456"
                value={code}
              />
            </FormField>
          </>
        ) : null}
      </FormModal>

      <Dialog
        onOpenChange={(open) => {
          // The codes are shown once: close only after they are saved.
          if (!open && acknowledged) closeCodes();
        }}
        open={codes !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save your backup codes</DialogTitle>
            <DialogDescription>
              {codes?.fresh === "enabled"
                ? "Two-factor sign-in is on. If you lose your authenticator app, sign in with one of these codes."
                : "Your old backup codes no longer work. Use these instead."}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Alert>
              <KeyRoundIcon />
              <AlertDescription>
                This is the only time these codes are shown. Each one works once.
              </AlertDescription>
            </Alert>
            <ul
              aria-label="Backup codes"
              className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border bg-muted px-3 py-2.5 font-mono text-sm select-all"
            >
              {codes?.codes.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <div className="flex flex-col gap-2 sm:flex-row">
              <CopyText label="Copy backup codes" value={codes?.codes.join("\n") ?? ""}>
                Copy codes
              </CopyText>
              <Button className="shrink-0" onClick={download} size="sm" variant="outline">
                <DownloadIcon data-icon="inline-start" />
                Download .txt
              </Button>
            </div>
            <div className="flex items-start gap-2.5">
              <Checkbox
                aria-labelledby={`${id}-saved`}
                checked={acknowledged}
                onCheckedChange={setAcknowledged}
              />
              <span className="text-sm" id={`${id}-saved`}>
                I saved these codes somewhere safe.
              </span>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button disabled={!acknowledged} onClick={closeCodes}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
