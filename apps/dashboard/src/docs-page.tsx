import { useEffect, useMemo } from "react";
import { Marked } from "marked";
import aiGateway from "../../../docs/ai-gateway.md?raw";
import apiReference from "../../../docs/api-reference.md?raw";
import architecture from "../../../docs/architecture.md?raw";
import authentication from "../../../docs/authentication.md?raw";
import brandingDoc from "../../../docs/branding.md?raw";
import configuration from "../../../docs/configuration.md?raw";
import deploymentKubernetes from "../../../docs/deployment-kubernetes.md?raw";
import development from "../../../docs/development.md?raw";
import email from "../../../docs/email.md?raw";
import emailTemplates from "../../../docs/email-templates.md?raw";
import gettingStarted from "../../../docs/getting-started.md?raw";
import selfHosting from "../../../docs/self-hosting.md?raw";
import services from "../../../docs/services.md?raw";
import tenants from "../../../docs/tenants.md?raw";
import usageAndLimits from "../../../docs/usage-and-limits.md?raw";
import workflows from "../../../docs/workflows.md?raw";
import { branding, isDefaultBrand } from "./branding";
import { BrandMark } from "./components/brand";
import { docsPath, signInPath } from "./paths";

/**
 * The documentation, rendered from the repository's own docs/ folder at build
 * time, so the site and the repository can never say different things.
 */
const docs = [
  { group: "Start", slug: "getting-started", label: "Getting started", file: "getting-started.md", source: gettingStarted },
  { group: "Start", slug: "authentication", label: "Sign-in and API keys", file: "authentication.md", source: authentication },
  { group: "Start", slug: "tenants", label: "Tenants and members", file: "tenants.md", source: tenants },
  { group: "Use the API", slug: "email", label: "Email", file: "email.md", source: email },
  { group: "Use the API", slug: "email-templates", label: "Email templates", file: "email-templates.md", source: emailTemplates },
  { group: "Use the API", slug: "ai-gateway", label: "AI gateway", file: "ai-gateway.md", source: aiGateway },
  { group: "Use the API", slug: "services", label: "Service gateway", file: "services.md", source: services },
  { group: "Use the API", slug: "workflows", label: "Workflows", file: "workflows.md", source: workflows },
  { group: "Use the API", slug: "usage-and-limits", label: "Usage and limits", file: "usage-and-limits.md", source: usageAndLimits },
  { group: "Use the API", slug: "api-reference", label: "API reference", file: "api-reference.md", source: apiReference },
  { group: "Run it yourself", slug: "self-hosting", label: "Self-hosting", file: "self-hosting.md", source: selfHosting },
  { group: "Run it yourself", slug: "configuration", label: "Configuration", file: "configuration.md", source: configuration },
  { group: "Run it yourself", slug: "branding", label: "Branding", file: "branding.md", source: brandingDoc },
  { group: "Run it yourself", slug: "kubernetes", label: "Kubernetes", file: "deployment-kubernetes.md", source: deploymentKubernetes },
  { group: "Build on it", slug: "architecture", label: "Architecture", file: "architecture.md", source: architecture },
  { group: "Build on it", slug: "development", label: "Development", file: "development.md", source: development },
] as const;

const docGroups = [...new Set(docs.map((doc) => doc.group))];

const fileToSlug: Map<string, string> = new Map(docs.map((doc) => [doc.file, doc.slug]));

/** Point Markdown links at the right place for a hash-routed site. */
function resolveLink(href: string, currentSlug: string): string {
  if (/^(https?:|mailto:)/i.test(href)) return href;
  // In-page anchors can't be used: the hash is the route.
  if (href.startsWith("#")) return `${docsPath}/${currentSlug}`;
  const file = href.split("#")[0]?.split("/").pop() ?? "";
  const slug = fileToSlug.get(file);
  if (slug) return `${docsPath}/${slug}`;
  // Anything else is a file in the repository (compose.yaml, a source file...).
  const path = href.replace(/^(\.\.?\/)+/, "");
  return branding.footer.sourceUrl
    ? `${branding.footer.sourceUrl.replace(/\/$/, "")}/blob/main/${path}`
    : `${docsPath}/${currentSlug}`;
}

function renderDoc(source: string, slug: string): string {
  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === "link") token.href = resolveLink(token.href, slug);
    },
  });
  // The Markdown comes from this repository at build time, not from users.
  return marked.parse(source, { async: false });
}

export function docSlugFromHash(hash: string): string {
  const slug = hash.slice(docsPath.length).replace(/^\//, "").split(/[?/]/)[0];
  return docs.some((doc) => doc.slug === slug) ? (slug as string) : docs[0].slug;
}

export default function DocsPage({ hash, signedIn }: { hash: string; signedIn: boolean }) {
  const slug = docSlugFromHash(hash);
  const doc = docs.find((item) => item.slug === slug) ?? docs[0];
  const html = useMemo(() => renderDoc(doc.source, doc.slug), [doc]);

  useEffect(() => {
    document.title = `${doc.label} | ${branding.name} docs`;
    window.scrollTo(0, 0);
  }, [doc]);

  return (
    <div className="min-h-[100dvh] bg-ink text-paper">
      <header className="sticky top-0 z-40 border-b border-line bg-ink/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-6 px-5 sm:px-8">
          <a className="flex items-center gap-3" href="#/" aria-label={`${branding.name} home`}>
            <BrandMark size={isDefaultBrand() ? 16 : 22} />
            <span className="text-[14px] font-medium text-paper">
              {isDefaultBrand() ? "Hub" : branding.name}
              <span className="ml-2 text-dim">Docs</span>
            </span>
          </a>
          <a className="text-[13px] text-paper transition-colors hover:text-signal" href={signedIn ? "#/overview" : signInPath}>
            {signedIn ? "Dashboard" : "Sign in"}
          </a>
        </div>
      </header>

      <div className="mx-auto grid w-full max-w-6xl gap-8 px-5 py-8 sm:px-8 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-12 lg:py-12">
        <nav aria-label="Documentation" className="lg:sticky lg:top-24 lg:self-start">
          {/* Phones: one scrolling row of links. Wide screens: a grouped list. */}
          <div className="flex gap-1 overflow-x-auto pb-1 lg:grid lg:gap-5 lg:overflow-visible lg:pb-0">
            {docGroups.map((group) => (
              <div className="contents lg:block" key={group}>
                <p className="hidden px-3 pb-1.5 text-[11.5px] font-medium text-faint lg:block">{group}</p>
                <ul className="contents lg:grid lg:gap-0.5">
                  {docs
                    .filter((item) => item.group === group)
                    .map((item) => {
                      const active = item.slug === doc.slug;
                      return (
                        <li key={item.slug}>
                          <a
                            aria-current={active ? "page" : undefined}
                            className={`block rounded-lg px-3 py-2 text-[14px] whitespace-nowrap transition-colors ${
                              active ? "bg-ink-2 font-medium text-paper" : "text-dim hover:text-paper"
                            }`}
                            href={`${docsPath}/${item.slug}`}
                          >
                            {item.label}
                          </a>
                        </li>
                      );
                    })}
                </ul>
              </div>
            ))}
          </div>
        </nav>
        <main className="min-w-0">
          <article className="docs-prose" dangerouslySetInnerHTML={{ __html: html }} />
        </main>
      </div>
    </div>
  );
}
