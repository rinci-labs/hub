import { Elysia } from "elysia";
import { ErrorModel } from "../../libs/errors";
import { authHub } from "../../middleware";
import { CloudflareModel } from "./schema";
import { CloudflareSetupService } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  409: ErrorModel.conflict,
  500: ErrorModel.internal,
  502: ErrorModel.serviceUnavailable,
  503: ErrorModel.serviceUnavailable,
};

const tags = ["Setup"];

/**
 * Cloudflare setup wizard for a self-hosted install: connect an API token,
 * then create a tunnel, a DNS record and a Turnstile widget for the install's
 * hostname. Signed-in platform admins and the service key only, never an API key.
 */
export const cloudflareSetupController = new Elysia({ prefix: "/setup/cloudflare" })
  .use(authHub)
  .get("/", ({ auth }) => CloudflareSetupService.status(auth), {
    auth: true,
    response: { 200: CloudflareModel.status, ...errors },
    detail: {
      tags,
      summary: "Cloudflare setup state",
      description:
        "What is connected and created so far, whether PUBLIC_URL already matches the hostname, and the " +
        "`.env` lines and Compose command still to apply. Never returns the token or secrets.",
    },
  })
  .post("/token", ({ auth, body }) => CloudflareSetupService.connect(auth, body.apiToken), {
    auth: true,
    body: CloudflareModel.tokenBody,
    response: { 200: CloudflareModel.tokenResponse, ...errors },
    detail: {
      tags,
      summary: "Connect a Cloudflare API token",
      description: "Verifies the token, stores it encrypted and lists the accounts and zones it can reach.",
    },
  })
  .delete("/token", ({ auth }) => CloudflareSetupService.disconnect(auth), {
    auth: true,
    response: { 200: CloudflareModel.status, ...errors },
    detail: {
      tags,
      summary: "Forget the Cloudflare API token",
      description: "The tunnel, DNS record and Turnstile widget stay in Cloudflare and keep working.",
    },
  })
  .post("/target", ({ auth, body }) => CloudflareSetupService.setTarget(auth, body), {
    auth: true,
    body: CloudflareModel.targetBody,
    response: { 200: CloudflareModel.status, ...errors },
    detail: {
      tags,
      summary: "Choose the account, zone and hostname",
      description: "The hostname must be the zone apex or a name under it.",
    },
  })
  .post("/tunnel", ({ auth }) => CloudflareSetupService.setupTunnel(auth), {
    auth: true,
    response: { 200: CloudflareModel.status, ...errors },
    detail: {
      tags,
      summary: "Create or reuse a Cloudflare Tunnel",
      description:
        "Tunnel `rinci-hub-<hostname>` routes the hostname to http://web:8080, a proxied CNAME points the " +
        "hostname at it, and its token is written to CLOUDFLARE_TUNNEL_TOKEN_FILE. 409 if A or AAAA records " +
        "exist for the hostname.",
    },
  })
  .post("/dns", ({ auth, body }) => CloudflareSetupService.setupDns(auth, body), {
    auth: true,
    body: CloudflareModel.dnsBody,
    response: { 200: CloudflareModel.status, ...errors },
    detail: {
      tags,
      summary: "Point the hostname at this server",
      description:
        "Creates or updates an A (IPv4) or AAAA (IPv6) record. Without `ip`, the server's public address " +
        "is detected. `proxied` defaults to true. 409 if the hostname has a CNAME record.",
    },
  })
  .post("/turnstile", ({ auth }) => CloudflareSetupService.setupTurnstile(auth), {
    auth: true,
    response: { 200: CloudflareModel.status, ...errors },
    detail: {
      tags,
      summary: "Create or reuse a Turnstile widget",
      description:
        "Stores the widget's keys (secret encrypted) and switches the Turnstile sign-in check on. Keys in " +
        "TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY take precedence.",
    },
  });
