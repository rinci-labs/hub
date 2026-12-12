import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { FormField, FormModal } from "@/components/kit";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import type { ApiClient, TenantProvider, TenantProviderTestResult } from "../api";
import { providerTypeLabel } from "@/lib/email-presets";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmailAddress(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

/** "SendGrid (SMTP)" or "backup (SMTP, disabled)", for selects. */
export function providerOptionLabel(provider: TenantProvider): string {
  const type = providerTypeLabel[provider.type] ?? provider.type;
  return `${provider.name} (${type}${provider.enabled ? "" : ", disabled"})`;
}

/** The answer of a provider test send, in plain words. */
export function ProviderTestResult({ result }: { result: TenantProviderTestResult }) {
  if (result.ok) {
    return (
      <Alert variant="success">
        <div className="grid gap-1">
          <AlertTitle>Sent through {result.provider.name}</AlertTitle>
          <AlertDescription>
            The provider accepted the email in {result.durationMs} ms. Message id:{" "}
            <code className="font-mono text-[12.5px] break-all">{result.messageId}</code>. Check the inbox, and the spam
            folder, of the recipient.
          </AlertDescription>
        </div>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <div className="grid gap-1">
        <AlertTitle>{result.provider.name} did not send the email</AlertTitle>
        <AlertDescription>
          <span className="break-words">{/[.!?]$/.test(result.error.trim()) ? result.error.trim() : `${result.error.trim()}.`}</span>{" "}
          {result.retryable
            ? "This can be temporary. Try again in a minute."
            : "Check the settings of this provider, then try again."}
        </AlertDescription>
      </div>
    </Alert>
  );
}

/** Refreshes the email lists after a test send, which records an email event. */
export function useRefreshEmailEvents(cacheKey: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["dashboard", cacheKey] });
}

/**
 * Sends one test email through a single provider and shows the answer in
 * the modal. The modal stays open so the result can be read.
 */
export function ProviderTestModal({
  client,
  cacheKey,
  provider,
  defaultTo,
  open,
  onOpenChange,
}: {
  client: ApiClient;
  cacheKey: string;
  provider: TenantProvider;
  defaultTo: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const [to, setTo] = useState(defaultTo);
  const [subject, setSubject] = useState("");
  const refresh = useRefreshEmailEvents(cacheKey);
  const send = useMutation({
    mutationFn: () =>
      client.testTenantProvider(provider.id, {
        to: to.trim(),
        ...(subject.trim() ? { subject: subject.trim() } : {}),
      }),
    onSuccess: () => refresh(),
  });

  return (
    <FormModal
      canSubmit={isEmailAddress(to)}
      description={
        provider.enabled
          ? "Sends one email right away through this provider only. Other providers are not tried."
          : "Sends one email right away through this provider only. It works while the provider is disabled, so you can check it before turning it on."
      }
      error={send.error instanceof Error ? send.error.message : null}
      onOpenChange={onOpenChange}
      onSubmit={() => send.mutate()}
      open={open}
      pending={send.isPending}
      pendingLabel="Sending..."
      submitLabel={send.data ? "Send again" : "Send test"}
      title={`Send a test through ${provider.name}`}
    >
      <FormField htmlFor={`${id}-to`} label="Recipient" required>
        <Input
          autoFocus
          id={`${id}-to`}
          onChange={(event) => setTo(event.target.value)}
          placeholder="name@example.com"
          type="email"
          value={to}
        />
      </FormField>
      <FormField hint="Optional. A short default is used when empty." htmlFor={`${id}-subject`} label="Subject">
        <Input
          id={`${id}-subject`}
          maxLength={200}
          onChange={(event) => setSubject(event.target.value)}
          placeholder={`Test email through ${provider.name}`}
          value={subject}
        />
      </FormField>
      <p className="text-xs text-dim">
        The From address is the default sender of this provider. It must be on a verified sender domain when this
        tenant enforces them.
      </p>
      {send.data ? <ProviderTestResult result={send.data} /> : null}
    </FormModal>
  );
}
