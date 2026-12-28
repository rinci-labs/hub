import { useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { sessionCacheId, type ApiClient, type AuthSession } from "../api";
import { FormField, FormModal } from "@/components/kit";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

const NEW_TENANT = "__new__";

/**
 * Header control to switch the tenant the dashboard acts on, or create one.
 * API-key sessions are bound to a single tenant, so they only see its name.
 */
export function TenantSwitcher({
  client,
  session,
  onSwitch,
  className,
}: {
  client: ApiClient;
  session: AuthSession;
  onSwitch: (tenant: string) => Promise<void>;
  /** Width of the dropdown; the header default is 180px from sm up. */
  className?: string;
}) {
  const fixed = session.method === "api_key";
  const nameId = useId();
  const tenantsQuery = useQuery({
    queryKey: ["tenants", sessionCacheId(session), session.platformAdmin],
    queryFn: () => client.tenants(session.platformAdmin),
    enabled: !fixed,
  });
  const create = useMutation({
    mutationFn: (name: string) => client.createTenant({ name }),
    onSuccess: async (tenant) => {
      setNaming(false);
      setNewName("");
      await tenantsQuery.refetch();
      await onSwitch(tenant.slug);
    },
  });
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");

  if (fixed) {
    return session.tenant ? (
      <Badge className="max-w-full truncate" variant="secondary">
        {session.tenant.name}
      </Badge>
    ) : null;
  }

  const tenants = tenantsQuery.data?.tenants ?? [];
  const current = session.tenant?.slug ?? "";
  const options = tenants.some((tenant) => tenant.slug === current) || !session.tenant
    ? tenants
    : [...tenants, { ...session.tenant, status: "active" as const }];

  return (
    <>
      <Select
        aria-label="Tenant"
        className={className ?? "w-full sm:w-[180px]"}
        disabled={create.isPending}
        onValueChange={(value) => {
          if (value === NEW_TENANT) {
            create.reset();
            setNewName("");
            setNaming(true);
            return;
          }
          if (value !== current) void onSwitch(value);
        }}
        options={[
          ...options.map((tenant) => ({ value: tenant.slug, label: tenant.name })),
          { value: NEW_TENANT, label: "+ New tenant" },
        ]}
        placeholder="No tenant"
        value={current}
      />
      <FormModal
        canSubmit={newName.trim().length > 0}
        description="A separate workspace with its own domains, providers, members and keys."
        error={create.error?.message ?? null}
        onOpenChange={setNaming}
        onSubmit={() => create.mutate(newName.trim())}
        open={naming}
        pending={create.isPending}
        pendingLabel="Creating..."
        size="sm"
        submitLabel="Create tenant"
        title="New tenant"
      >
        <FormField htmlFor={nameId} label="Tenant name" required>
          <Input
            autoFocus
            id={nameId}
            maxLength={80}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="Acme Inc."
            value={newName}
          />
        </FormField>
      </FormModal>
    </>
  );
}
