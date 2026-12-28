import { afterEach, describe, expect, it } from "bun:test";
import { render, screen, within } from "@testing-library/react";

import { applyBranding, defaultBranding, parseBranding } from "@/branding";
import DocsPage, { docSlugFromHash } from "@/docs-page";
import { docsPath, signInPath } from "@/paths";

const docs = [
  { slug: "getting-started", label: "Getting started", heading: "Getting started" },
  { slug: "authentication", label: "Sign-in and API keys", heading: "Authentication" },
  { slug: "tenants", label: "Tenants and members", heading: "Tenants" },
  { slug: "email", label: "Email", heading: "Email" },
  { slug: "email-templates", label: "Email templates", heading: "Email templates" },
  { slug: "ai-gateway", label: "AI gateway", heading: "AI gateway" },
  { slug: "services", label: "Service gateway", heading: "Service gateway" },
  { slug: "workflows", label: "Workflows", heading: "Workflows" },
  { slug: "usage-and-limits", label: "Usage and limits", heading: "Usage and limits" },
  { slug: "api-reference", label: "API reference", heading: "API reference" },
  { slug: "self-hosting", label: "Self-hosting", heading: "Self-hosting Rinci Hub" },
  { slug: "configuration", label: "Configuration", heading: "Configuration reference" },
  { slug: "branding", label: "Branding", heading: "Branding" },
  { slug: "coolify", label: "Pages and Coolify", heading: "Dashboard on Cloudflare Pages, API with Coolify" },
  { slug: "kubernetes", label: "Kubernetes", heading: "Kubernetes deployment" },
  { slug: "architecture", label: "Architecture", heading: "Architecture" },
  { slug: "development", label: "Development", heading: "Development" },
] as const;
const slugs: string[] = docs.map((doc) => doc.slug);

const savedTitle = document.title;
afterEach(() => {
  applyBranding(defaultBranding, document.createElement("div"));
  document.title = savedTitle;
});

/** Each doc is its own module: wait until it is on the page. */
async function renderDocs(hash: string, signedIn = false) {
  const view = render(<DocsPage hash={hash} signedIn={signedIn} />);
  return { ...view, article: await within(view.container).findByRole("article") };
}

function articleLinks(article: Element): Array<{ text: string; href: string }> {
  return [...article.querySelectorAll("a")].map((a) => ({ text: a.textContent ?? "", href: a.getAttribute("href") ?? "" }));
}

describe("docSlugFromHash", () => {
  it.each(slugs.map((slug) => [slug]))("reads %p", (slug) => {
    expect(docSlugFromHash(`${docsPath}/${slug}`)).toBe(slug);
  });

  it("ignores a query string or a further segment", () => {
    expect(docSlugFromHash("#/docs/services?x=1")).toBe("services");
    expect(docSlugFromHash("#/docs/services/accounts")).toBe("services");
  });

  it.each(["#/docs", "#/docs/", "#/docs/nope", "#/docs/SERVICES", "#/docs/services.md"])(
    "falls back to the first doc for %p",
    (hash) => {
      expect(docSlugFromHash(hash)).toBe("getting-started");
    },
  );
});

describe("DocsPage", () => {
  it.each(docs.map((doc) => [doc.slug, doc] as const))("renders %s with its heading, nav state and title", async (_slug, doc) => {
    const { article } = await renderDocs(`${docsPath}/${doc.slug}`);
    expect(within(article as HTMLElement).getByRole("heading", { level: 1 }).textContent).toBe(doc.heading);

    const nav = screen.getByRole("navigation", { name: "Documentation" });
    const current = within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.textContent)).toEqual([doc.label]);
    expect(current[0]!.getAttribute("href")).toBe(`#/docs/${doc.slug}`);

    expect(document.title).toBe(`${doc.label} | ${defaultBranding.name} docs`);
  });

  it("lists every doc in the navigation", async () => {
    await renderDocs("#/docs");
    const nav = screen.getByRole("navigation", { name: "Documentation" });
    expect(within(nav).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual(
      docs.map((doc) => [doc.label, `#/docs/${doc.slug}`]),
    );
  });

  it.each(["#/docs", "#/docs/unknown", "#/docs/services.md"])("falls back to the first doc for %p", async (hash) => {
    const { article } = await renderDocs(hash);
    expect(within(article as HTMLElement).getByRole("heading", { level: 1 }).textContent).toBe(docs[0].heading);
    expect(document.title).toBe(`${docs[0].label} | ${defaultBranding.name} docs`);
  });

  it("uses the install's name in the title", async () => {
    applyBranding(parseBranding({ name: "Acme Hub" }), document.createElement("div"));
    await renderDocs("#/docs/services");
    expect(document.title).toBe("Service gateway | Acme Hub docs");
  });

  it("links to sign-in when signed out and to the dashboard when signed in", async () => {
    const { unmount } = await renderDocs("#/docs", false);
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe(signInPath);
    unmount();
    await renderDocs("#/docs", true);
    expect(screen.getByRole("link", { name: "Dashboard" }).getAttribute("href")).toBe("#/overview");
  });

  describe("links inside a doc", () => {
    it("turns links to other docs (x.md, x.md#anchor) into #/docs/<slug>", async () => {
      const { article } = await renderDocs("#/docs/self-hosting");
      const hrefs = articleLinks(article).map((link) => link.href);
      // self-hosting.md links to branding.md, configuration.md#logging and deployment-kubernetes.md.
      expect(hrefs).toContain("#/docs/branding");
      expect(hrefs).toContain("#/docs/configuration");
      expect(hrefs).toContain("#/docs/kubernetes");
      expect(hrefs.some((href) => /\.md(#|$)/.test(href))).toBe(false);
    });

    it("keeps in-page #anchor links on the current doc's route", async () => {
      // tenants.md links to its own #settings section.
      const { article } = await renderDocs("#/docs/tenants");
      const hrefs = articleLinks(article).map((link) => link.href);
      expect(hrefs).toContain("#/docs/tenants");
      expect(hrefs.some((href) => href.startsWith("#") && !href.startsWith("#/docs/"))).toBe(false);
    });

    it("leaves external links untouched", async () => {
      const { article } = await renderDocs("#/docs/authentication");
      expect(articleLinks(article).map((link) => link.href)).toContain("https://www.better-auth.com");
      const { article: development } = await renderDocs("#/docs/development");
      expect(articleLinks(development).map((link) => link.href)).toContain("https://bun.sh");
    });

    it.each(slugs.map((slug) => [slug]))("every link in %s is a doc route, a known slug, or external", async (slug) => {
      const { article } = await renderDocs(`${docsPath}/${slug}`);
      for (const { href } of articleLinks(article)) {
        const docRoute = /^#\/docs\/([a-z-]+)$/.exec(href);
        if (docRoute) expect(slugs).toContain(docRoute[1]!);
        else expect(href).toMatch(/^(https?:|mailto:)/i);
      }
    });

    it("produces no javascript: or relative file links", async () => {
      for (const slug of slugs) {
        const { article, unmount } = await renderDocs(`${docsPath}/${slug}`);
        for (const { href } of articleLinks(article)) {
          expect(href).not.toMatch(/^javascript:/i);
          expect(href).not.toMatch(/^\.\.?\//);
        }
        unmount();
      }
    });
  });
});
