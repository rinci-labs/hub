import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, PlusIcon, XIcon } from "lucide-react";

import type { ApiClient, AuthSettings, AuthSettingsView } from "@/api";
import { SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

type BooleanSetting = Exclude<keyof AuthSettings, "allowedEmailDomains">;
type Integration = keyof AuthSettingsView["integrations"];

/** Same rule as the API (`AuthSettingsSchema`): a lowercase domain with a dot. */
const domainPattern = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
const maxDomains = 50;

const integrationKeys: Record<Integration, string> = {
  google: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET",
  github: "GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET",
  turnstile: "TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY",
};

type Row = {
  key: BooleanSetting;
  label: string;
  hint: string;
  integration?: Integration;
};

const groups: Array<{ title: string; rows: Row[] }> = [
  {
    title: "Methods",
    rows: [
      { key: "emailPassword", label: "Email and password", hint: "Sign in with an email address and a password." },
      { key: "google", label: "Google", hint: "Sign in with a Google account.", integration: "google" },
      { key: "github", label: "GitHub", hint: "Sign in with a GitHub account.", integration: "github" },
      {
        key: "keySignIn",
        label: "Sign in with a key",
        hint: "Shows \"Use an API key or service key\" on the sign-in page. Off only hides it: keys keep working against the API.",
      },
    ],
  },
  {
    title: "New accounts",
    rows: [
      { key: "signUp", label: "Allow sign-up", hint: "Anyone may create an account. Invitations still work when this is off." },
      {
        key: "requireEmailVerification",
        label: "Require email verification",
        hint: "New email and password accounts confirm their address before they can sign in.",
      },
    ],
  },
  {
    title: "Protection",
    rows: [
      {
        key: "turnstile",
        label: "Cloudflare Turnstile",
        hint: "A bot check on sign-in, sign-up and password reset.",
        integration: "turnstile",
      },
      {
        key: "blockLeakedPasswords",
        label: "Block leaked passwords",
        hint: "Refuses passwords found in known breaches. Checks HaveIBeenPwned with a hash prefix only.",
      },
      {
        key: "twoFactor",
        label: "Allow two-factor sign-in",
        hint: "Users may add an authenticator app to their account.",
      },
    ],
  },
];

const labels: Record<keyof AuthSettings, string> = {
  emailPassword: "Email and password",
  signUp: "Allow sign-up",
  google: "Google",
  github: "GitHub",
  requireEmailVerification: "Require email verification",
  allowedEmailDomains: "Allowed email domains",
  blockLeakedPasswords: "Block leaked passwords",
  turnstile: "Cloudflare Turnstile",
  twoFactor: "Allow two-factor sign-in",
  keySignIn: "Sign in with a key",
};

function sameDomains(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((domain, index) => domain === b[index]);
}

/** The fields of `draft` that differ from `saved`, ready for PUT /settings/auth. */
export function changedAuthSettings(saved: AuthSettings, draft: AuthSettings): Partial<AuthSettings> {
  const patch: Partial<AuthSettings> = {};
  for (const key of Object.keys(draft) as Array<keyof AuthSettings>) {
    if (key === "allowedEmailDomains") {
      if (!sameDomains(saved.allowedEmailDomains, draft.allowedEmailDomains)) {
        patch.allowedEmailDomains = draft.allowedEmailDomains;
      }
    } else if (saved[key] !== draft[key]) {
      patch[key] = draft[key];
    }
  }
  return patch;
}

/**
 * Split typed or pasted text (commas, spaces or new lines) into domains and
 * check each against the API's rule. Returns the new domains or an error.
 */
export function parseDomains(
  text: string,
  existing: string[],
): { domains: string[]; error: null } | { domains: null; error: string } {
  const parts = text
    .split(/[\s,;]+/)
    .map((part) => part.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  if (parts.length === 0) return { domains: null, error: "Enter a domain, for example example.com." };
  const invalid = parts.find((part) => !domainPattern.test(part));
  if (invalid) return { domains: null, error: `${invalid} is not a domain name.` };
  const fresh = [...new Set(parts)].filter((part) => !existing.includes(part));
  if (fresh.length === 0) return { domains: null, error: "Already in the list." };
  if (existing.length + fresh.length > maxDomains) {
    return { domains: null, error: `Up to ${maxDomains} domains.` };
  }
  return { domains: fresh, error: null };
}

function onOff(value: boolean) {
  return value ? "on" : "off";
}

function SettingRow({
  id,
  label,
  hint,
  checked,
  disabled,
  notConfigured,
  defaultValue,
  onChange,
}: {
  id: string;
  label: string;
  hint: ReactNode;
  checked: boolean;
  disabled: boolean;
  notConfigured: boolean;
  defaultValue: boolean;
  onChange: (value: boolean) => void;
}) {
  const changedFromDefault = !notConfigured && checked !== defaultValue;
  return (
    <li className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="grid min-w-0 gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-sm font-medium" id={`${id}-label`}>
            {label}
          </span>
          {notConfigured ? <Badge variant="outline">Not configured</Badge> : null}
          {changedFromDefault ? (
            <span className="text-xs text-faint">Default: {onOff(defaultValue)}</span>
          ) : null}
        </div>
        <p className="text-xs text-dim" id={`${id}-hint`}>
          {hint}
        </p>
      </div>
      <Switch
        aria-describedby={`${id}-hint`}
        aria-labelledby={`${id}-label`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 gap-3 border-t pt-4 first:border-t-0 first:pt-0">
      <legend className="float-left mb-3 w-full text-xs font-medium tracking-wide text-faint uppercase">
        {title}
      </legend>
      {children}
    </fieldset>
  );
}

function DomainList({
  id,
  domains,
  defaults,
  disabled,
  onChange,
}: {
  id: string;
  domains: string[];
  defaults: string[];
  disabled: boolean;
  onChange: (domains: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  function add() {
    const result = parseDomains(text, domains);
    if (result.error !== null) {
      setError(result.error);
      return;
    }
    onChange([...domains, ...result.domains]);
    setText("");
    setError(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    }
  }

  const changedFromDefault = !sameDomains([...domains].sort(), [...defaults].sort());

  return (
    <div className="grid min-w-0 gap-2 border-t pt-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="text-sm font-medium" htmlFor={`${id}-input`}>
          Allowed email domains
        </label>
        {changedFromDefault ? (
          <span className="text-xs text-faint">
            Default: {defaults.length === 0 ? "any domain" : defaults.join(", ")}
          </span>
        ) : null}
      </div>
      <p className="text-xs text-dim" id={`${id}-hint`}>
        Only these domains, and their subdomains, may create accounts. Leave empty to allow any domain.
      </p>
      {domains.length > 0 ? (
        <ul aria-label="Allowed email domains" className="flex flex-wrap gap-1.5">
          {domains.map((domain) => (
            <li
              className="flex max-w-full items-center gap-1 rounded-md border bg-muted/40 py-0.5 pr-0.5 pl-2 font-mono text-xs"
              key={domain}
            >
              <span className="min-w-0 truncate">{domain}</span>
              <Button
                aria-label={`Remove ${domain}`}
                disabled={disabled}
                onClick={() => onChange(domains.filter((item) => item !== domain))}
                size="icon-sm"
                variant="ghost"
                className="size-6"
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-faint">Any domain may sign up.</p>
      )}
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <Input
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          className="min-w-0 flex-1"
          disabled={disabled}
          id={`${id}-input`}
          onChange={(event) => {
            setText(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
          placeholder="example.com, example.org"
          value={text}
        />
        <Button
          className="shrink-0"
          disabled={disabled || text.trim() === ""}
          onClick={add}
          size="sm"
          variant="outline"
        >
          <PlusIcon data-icon="inline-start" />
          Add domain
        </Button>
      </div>
      {error ? (
        <p className="text-xs text-destructive" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Install-wide sign-in settings, for platform admins: which methods are on,
 * who may create accounts, and sign-in protection. Changes are kept as a
 * draft and saved together; only changed fields are sent.
 */
export function SignInSettings({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const id = useId();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const queryKey = ["dashboard", cacheKey, "auth-settings"];
  const query = useQuery({ queryKey, queryFn: () => client.authSettings() });
  const view = query.data ?? null;
  const [draft, setDraft] = useState<AuthSettings | null>(null);
  const [saved, setSaved] = useState(false);

  // Start from the stored settings, and again whenever they are reloaded.
  useEffect(() => {
    if (view) setDraft(view.settings);
  }, [view]);

  const save = useMutation({
    mutationFn: (patch: Partial<AuthSettings>) => client.updateAuthSettings(patch),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setSaved(true);
    },
  });

  if (query.isLoading || (view && !draft)) {
    return (
      <SectionCard description="How people sign in to this install" title="Sign-in">
        <div aria-busy="true" className="grid gap-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      </SectionCard>
    );
  }

  if (!view || !draft) {
    return (
      <SectionCard description="How people sign in to this install" title="Sign-in">
        <Alert variant="destructive">
          <AlertDescription>
            {query.error instanceof Error ? query.error.message : "Could not load the sign-in settings."}
          </AlertDescription>
        </Alert>
      </SectionCard>
    );
  }

  const patch = changedAuthSettings(view.settings, draft);
  const changed = Object.keys(patch) as Array<keyof AuthSettings>;
  const pending = save.isPending;

  function set<K extends keyof AuthSettings>(key: K, value: AuthSettings[K]) {
    setSaved(false);
    save.reset();
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  }

  async function submit() {
    if (!view || changed.length === 0) return;
    const turnedOff = (["emailPassword", "google", "github"] as const).filter(
      (key) => patch[key] === false && view.effective[key],
    );
    const closingSignUp = patch.signUp === false;
    if (turnedOff.length > 0 || closingSignUp) {
      const parts: string[] = [];
      if (turnedOff.length > 0) {
        parts.push(
          `${turnedOff.map((key) => labels[key]).join(", ")} sign-in will stop working for everyone, including accounts that use it now.`,
        );
      }
      if (closingSignUp) parts.push("Nobody can create an account without an invitation.");
      const ok = await confirm({
        title: turnedOff.length > 0 ? "Turn off a sign-in method?" : "Close sign-up?",
        description: parts.join(" "),
        confirmLabel: turnedOff.length > 0 ? "Turn off and save" : "Close sign-up",
        destructive: true,
      });
      if (!ok) return;
    }
    save.mutate(patch);
  }

  function discard() {
    if (!view) return;
    setDraft(view.settings);
    save.reset();
    setSaved(false);
  }

  function row(item: Row) {
    const configured = item.integration ? view!.integrations[item.integration] : true;
    const hint = configured
      ? item.hint
      : `Set ${integrationKeys[item.integration!]} on the API server to use this.`;
    return (
      <SettingRow
        checked={configured && draft![item.key]}
        defaultValue={view!.defaults[item.key]}
        disabled={pending || !configured}
        hint={hint}
        id={`${id}-${item.key}`}
        key={item.key}
        label={item.label}
        notConfigured={!configured}
        onChange={(value) => set(item.key, value)}
      />
    );
  }

  return (
    <SectionCard
      description="How people sign in to this install. Applies to every tenant."
      title="Sign-in"
    >
      {groups.map((group) => (
        <Group key={group.title} title={group.title}>
          <ul className="grid divide-y">{group.rows.map(row)}</ul>
          {group.title === "New accounts" ? (
            <DomainList
              defaults={view.defaults.allowedEmailDomains}
              disabled={pending}
              domains={draft.allowedEmailDomains}
              id={`${id}-domains`}
              onChange={(domains) => set("allowedEmailDomains", domains)}
            />
          ) : null}
        </Group>
      ))}

      {save.error ? (
        <Alert variant="destructive">
          <AlertDescription>{save.error instanceof Error ? save.error.message : "Could not save."}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-end">
        <p
          aria-live="polite"
          className={cn("text-xs sm:mr-auto", saved && changed.length === 0 ? "text-dim" : "text-faint")}
          role="status"
        >
          {changed.length > 0 ? (
            `${changed.length} unsaved ${changed.length === 1 ? "change" : "changes"}`
          ) : saved ? (
            <span className="inline-flex items-center gap-1">
              <CheckIcon aria-hidden="true" className="size-3.5 text-signal" />
              Sign-in settings saved.
            </span>
          ) : null}
        </p>
        <Button disabled={pending || changed.length === 0} onClick={discard} size="sm" variant="outline">
          Discard
        </Button>
        <Button
          disabled={changed.length === 0}
          loading={pending}
          onClick={() => void submit()}
          size="sm"
        >
          {pending ? "Saving..." : "Save changes"}
        </Button>
      </div>
    </SectionCard>
  );
}
