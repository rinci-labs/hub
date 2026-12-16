import { describe, expect, it } from "bun:test";

import {
  dashboardGroups,
  dashboardPageFromPath,
  dashboardPages,
  dashboardPagePath as routesPagePath,
} from "@/dashboard/routes";
import {
  dashboardPageIds,
  dashboardPagePath,
  docsPath,
  invitePathPrefix,
  inviteIdFromHash,
  resetPasswordPath,
  signInPath,
} from "@/paths";

describe("paths", () => {
  it("exposes the fixed hash routes", () => {
    expect(signInPath).toBe("#/sign-in");
    expect(resetPasswordPath).toBe("#/reset-password");
    expect(invitePathPrefix).toBe("#/invite/");
    expect(docsPath).toBe("#/docs");
  });

  describe("inviteIdFromHash", () => {
    it("reads the id after #/invite/", () => {
      expect(inviteIdFromHash("#/invite/inv_123")).toBe("inv_123");
    });

    it("stops at a query string or a further path segment", () => {
      expect(inviteIdFromHash("#/invite/inv_123?error=expired")).toBe("inv_123");
      expect(inviteIdFromHash("#/invite/inv_123/accept")).toBe("inv_123");
    });

    it("decodes a percent-encoded id", () => {
      expect(inviteIdFromHash("#/invite/a%20b%2Bc")).toBe("a b+c");
    });

    it.each(["#/invite/", "#/invite/?x=1", "#/invite//x"])("is null without an id (%p)", (hash) => {
      expect(inviteIdFromHash(hash)).toBeNull();
    });

    it.each(["", "#/", "#/overview", "#/sign-in", "#/docs/services", "/invite/abc", "#invite/abc", "#/INVITE/abc"])(
      "is null for other routes (%p)",
      (hash) => {
        expect(inviteIdFromHash(hash)).toBeNull();
      },
    );
  });

  it("lists the dashboard page ids, services included, without duplicates", () => {
    expect(dashboardPageIds).toContain("services");
    expect(new Set(dashboardPageIds).size).toBe(dashboardPageIds.length);
    expect([...dashboardPageIds]).toEqual([
      "overview",
      "analytics",
      "emails",
      "usage",
      "logs",
      "email",
      "templates",
      "ai",
      "services",
      "api-keys",
      "workflows",
      "tenant",
      "users",
      "settings",
      "cloudflare",
    ]);
  });

  it("dashboardPagePath builds #/<page>", () => {
    expect(dashboardPagePath("services")).toBe("#/services");
    for (const id of dashboardPageIds) expect(dashboardPagePath(id)).toBe(`#/${id}`);
  });

  it("routes re-exports the same dashboardPagePath", () => {
    expect(routesPagePath).toBe(dashboardPagePath);
  });
});

describe("dashboard routes", () => {
  it("has one route per page id, and no route for an unknown id", () => {
    expect(dashboardPages.map((page) => page.id).sort()).toEqual([...dashboardPageIds].sort());
  });

  it("gives every page a label, a description and an icon component", () => {
    for (const page of dashboardPages) {
      expect(page.label.trim()).not.toBe("");
      expect(page.description.trim()).not.toBe("");
      expect(page.icon).toBeTruthy();
      expect(["function", "object"]).toContain(typeof page.icon);
    }
  });

  it("puts every page in a known group and every group has pages", () => {
    expect(dashboardGroups).toEqual(["Overview", "Email", "AI & automation", "Developers", "Admin"]);
    for (const page of dashboardPages) expect(dashboardGroups).toContain(page.group);
    for (const group of dashboardGroups) {
      expect(dashboardPages.some((page) => page.group === group)).toBe(true);
    }
  });

  it("groups pages by what they are for", () => {
    const ids = (group: string) => dashboardPages.filter((page) => page.group === group).map((page) => page.id);
    expect(ids("Overview")).toEqual(["overview", "analytics"]);
    expect(ids("Email")).toEqual(["email", "templates", "emails"]);
    expect(ids("AI & automation")).toEqual(["ai", "workflows", "services"]);
    expect(ids("Developers")).toEqual(["api-keys", "usage", "logs"]);
    const services = dashboardPages.find((page) => page.id === "services");
    expect(services?.label).toBe("Services");
    expect(services?.managerOnly).toBeFalsy();
  });

  it("marks users and tenant as manager-only, and only those", () => {
    expect(dashboardPages.filter((page) => page.managerOnly).map((page) => page.id).sort()).toEqual(["tenant", "users"]);
  });

  it("marks Cloudflare as platform-admin only, last in Admin", () => {
    expect(dashboardPages.filter((page) => page.platformAdminOnly).map((page) => page.id)).toEqual(["cloudflare"]);
    const manage = dashboardPages.filter((page) => page.group === "Admin").map((page) => page.id);
    expect(manage).toEqual(["users", "tenant", "settings", "cloudflare"]);
  });

  it("gives the Email page the mail icon and Email events a different one", () => {
    const email = dashboardPages.find((page) => page.id === "email")!;
    const events = dashboardPages.find((page) => page.id === "emails")!;
    expect(email.label).toBe("Email");
    expect(email.icon).not.toBe(events.icon);
  });

  it("writes page descriptions as plain sentences without em-dashes", () => {
    for (const page of dashboardPages) {
      expect(page.description).not.toMatch(/[\u2013\u2014]/);
      expect(page.description.endsWith(".")).toBe(true);
    }
  });

  it("marks the pages that read request data as scoped (Mine / All)", () => {
    expect(dashboardPages.filter((page) => page.scoped).map((page) => page.id)).toEqual([
      "overview",
      "analytics",
      "emails",
      "usage",
      "logs",
    ]);
  });

  describe("dashboardPageFromPath", () => {
    it.each(dashboardPageIds.map((id) => [id]))("finds %p from its own path", (id) => {
      expect(dashboardPageFromPath(dashboardPagePath(id))).toBe(id);
    });

    it("accepts the hash with or without # and /", () => {
      expect(dashboardPageFromPath("#/services")).toBe("services");
      expect(dashboardPageFromPath("/services")).toBe("services");
      expect(dashboardPageFromPath("#services")).toBe("services");
      expect(dashboardPageFromPath("services")).toBe("services");
    });

    it("ignores trailing path segments", () => {
      expect(dashboardPageFromPath("#/workflows/run_1")).toBe("workflows");
      expect(dashboardPageFromPath("#/services/")).toBe("services");
    });

    it.each(["", "#", "#/", "#/nope", "#/Services", "#/sign-in", "#/docs/services", "#//services"])(
      "falls back to overview for %p",
      (path) => {
        expect(dashboardPageFromPath(path)).toBe("overview");
      },
    );
  });
});
