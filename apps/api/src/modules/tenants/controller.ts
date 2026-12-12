import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { AuthManager } from "../auth/service";
import { requireScopeOrTenantAdmin } from "./policy";
import { TenantModel } from "./schema";
import { TenantService } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  404: ErrorModel.notFound,
  409: ErrorModel.conflict,
  429: ErrorModel.badRequest,
  500: ErrorModel.internal,
  503: ErrorModel.serviceUnavailable,
};

const tags = ["Tenants"];

/**
 * Tenant administration. "current" is the tenant the request acts on: the
 * API key's tenant, or the one named by the x-tenant-id header.
 */
export const tenantController = new Elysia({ prefix: "/tenants" })
  .use(authHub)
  .get(
    "/",
    async ({ auth, query }) => {
      AuthManager.requireScope(auth, "user");
      return { tenants: await TenantService.list(auth, query.all ?? false) };
    },
    {
      auth: true,
      query: TenantModel.listQuery,
      response: { 200: TenantModel.listResponse, ...errors },
      detail: {
        tags,
        summary: "List tenants",
        description: "Tenants the caller belongs to. Platform admins may pass ?all=true for every tenant.",
      },
    },
  )
  .post(
    "/",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.create(auth, body);
    },
    {
      auth: true,
      body: TenantModel.createBody,
      response: { 200: TenantModel.tenant, ...errors },
      detail: { tags, summary: "Create a tenant (the caller becomes its owner)" },
    },
  )
  .get(
    "/current",
    ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.current(auth);
    },
    {
      auth: true,
      response: { 200: TenantModel.tenant, ...errors },
      detail: { tags, summary: "The tenant this request acts on" },
    },
  )
  .patch(
    "/current",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.update(auth, body);
    },
    {
      auth: true,
      body: TenantModel.updateBody,
      response: { 200: TenantModel.tenant, ...errors },
      detail: {
        tags,
        summary: "Update the current tenant",
        description:
          "Tenant admins may rename the tenant and set enforceVerifiedDomains. Status, limits, platform-provider fallback and ad-hoc SMTP are platform-admin only.",
      },
    },
  )
  // ------------------------------------------------------------- members
  .get(
    "/current/members",
    async ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return { members: await TenantService.listMembers(auth) };
    },
    {
      auth: true,
      response: { 200: TenantModel.membersResponse, ...errors },
      detail: { tags, summary: "List members of the current tenant" },
    },
  )
  .post(
    "/current/members",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.addMember(auth, body);
    },
    {
      auth: true,
      body: TenantModel.addMemberBody,
      response: { 200: TenantModel.member, ...errors },
      detail: { tags, summary: "Add (or re-role) a member by email" },
    },
  )
  .patch(
    "/current/members/:userId",
    ({ auth, params, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.updateMember(auth, params.userId, body.role);
    },
    {
      auth: true,
      params: TenantModel.userParams,
      body: TenantModel.updateMemberBody,
      detail: { tags, summary: "Change a member's role" },
    },
  )
  .delete(
    "/current/members/:userId",
    async ({ auth, params }) => {
      AuthManager.requireScope(auth, "user");
      await TenantService.removeMember(auth, params.userId);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: TenantModel.userParams,
      response: { 200: TenantModel.deletedResponse, ...errors },
      detail: { tags, summary: "Remove a member (their keys for this tenant are revoked)" },
    },
  )
  // ------------------------------------------------------------- domains
  .get(
    "/current/domains",
    async ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return { domains: await TenantService.listDomains(auth) };
    },
    {
      auth: true,
      response: { 200: TenantModel.domainsResponse, ...errors },
      detail: { tags, summary: "List sender domains" },
    },
  )
  .post(
    "/current/domains",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.addDomain(auth, body.domain);
    },
    {
      auth: true,
      body: TenantModel.addDomainBody,
      response: { 200: TenantModel.domain, ...errors },
      detail: {
        tags,
        summary: "Claim a sender domain",
        description: "Returns the DNS TXT record to publish, then call the verify endpoint.",
      },
    },
  )
  .post(
    "/current/domains/:id/verify",
    ({ auth, params }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.verifyDomain(auth, params.id);
    },
    {
      auth: true,
      params: TenantModel.idParams,
      response: { 200: TenantModel.domain, ...errors },
      detail: { tags, summary: "Verify a domain via its DNS TXT record" },
    },
  )
  .delete(
    "/current/domains/:id",
    async ({ auth, params }) => {
      AuthManager.requireScope(auth, "user");
      await TenantService.removeDomain(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: TenantModel.idParams,
      response: { 200: TenantModel.deletedResponse, ...errors },
      detail: { tags, summary: "Remove a sender domain" },
    },
  )
  // --------------------------------------------------------- invitations
  .get(
    "/current/invitations",
    async ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return { invitations: await TenantService.listInvitations(auth) };
    },
    {
      auth: true,
      response: { 200: TenantModel.invitationsResponse, ...errors },
      detail: { tags, summary: "Pending invitations" },
    },
  )
  .post(
    "/current/invitations",
    ({ auth, body, request }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.invite(auth, request, body);
    },
    {
      auth: true,
      body: TenantModel.inviteBody,
      response: { 200: TenantModel.invitation, ...errors },
      detail: {
        tags,
        summary: "Invite someone by email",
        description: "Sends an accept link. Needs a signed-in tenant admin (dashboard session).",
      },
    },
  )
  .delete(
    "/current/invitations/:id",
    async ({ auth, params, request }) => {
      AuthManager.requireScope(auth, "user");
      await TenantService.cancelInvitation(auth, request, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: TenantModel.idParams,
      response: { 200: TenantModel.deletedResponse, ...errors },
      detail: { tags, summary: "Cancel an invitation" },
    },
  )
  // ----------------------------------------------------- email providers
  .get(
    "/current/email-providers",
    async ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return { providers: await TenantService.listProviders(auth) };
    },
    {
      auth: true,
      response: { 200: TenantModel.providersResponse, ...errors },
      detail: { tags, summary: "List the tenant's own email providers (secrets are never returned)" },
    },
  )
  .post(
    "/current/email-providers",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.createProvider(auth, body);
    },
    {
      auth: true,
      body: TenantModel.createProviderBody,
      response: { 200: TenantModel.provider, ...errors },
      detail: {
        tags,
        summary: "Add an email provider",
        description:
          "SMTP (or Zoho SMTP) with host/port/user and the password as `secret`, or Resend with the API key as `secret`. Lower priority is tried first.",
      },
    },
  )
  .patch(
    "/current/email-providers/:id",
    ({ auth, params, body }) => {
      AuthManager.requireScope(auth, "user");
      return TenantService.updateProvider(auth, params.id, body);
    },
    {
      auth: true,
      params: TenantModel.idParams,
      body: TenantModel.updateProviderBody,
      response: { 200: TenantModel.provider, ...errors },
      detail: { tags, summary: "Update an email provider" },
    },
  )
  .post(
    "/current/email-providers/:id/test",
    ({ auth, params, body, request }) => {
      // Sessions must be tenant admins; API keys need emails:send and an admin owner.
      requireScopeOrTenantAdmin(auth, "emails:send");
      return TenantService.testProvider(auth, params.id, body, AuthManager.getRequestId(request));
    },
    {
      auth: true,
      params: TenantModel.idParams,
      body: TenantModel.testProviderBody,
      response: { 200: TenantModel.testProviderResult, ...errors },
      detail: {
        tags,
        summary: "Send a test email through one provider",
        description:
          "Sends right away through this provider only (no queue, no fallback), even when it is disabled. The sender is the provider default sender. A refusal by the provider answers 200 with ok: false.",
      },
    },
  )
  .delete(
    "/current/email-providers/:id",
    async ({ auth, params }) => {
      AuthManager.requireScope(auth, "user");
      await TenantService.removeProvider(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: TenantModel.idParams,
      response: { 200: TenantModel.deletedResponse, ...errors },
      detail: { tags, summary: "Delete an email provider" },
    },
  );
