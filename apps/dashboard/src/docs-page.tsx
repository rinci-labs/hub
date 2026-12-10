import { useEffect, useMemo } from "react";
import { Marked } from "marked";
import aiHub from "../../../docs/ai-hub.md?raw";
import integration from "../../../docs/integration.md?raw";
import multiTenancy from "../../../docs/multi-tenancy.md?raw";
import selfHosting from "../../../docs/self-hosting.md?raw";
import services from "../../../docs/services.md?raw";
import { branding, isDefaultBrand } from "./branding";
import { BrandMark } from "./components/brand";
import { docsPath, signInPath } from "./paths";

/**
 * The documentation, rendered from the repository's own docs/ folder at build
 * time, so the site and the repository can never say different things.
 */
const docs = [
  { slug: "getting-started", label: "Getting started", file: "integration.md", source: integration },
  { slug: "tenants", label: "Tenants and sign-in", file: "multi-tenancy.md", source: multiTenancy },
  { slug: "ai-and-workflows", label: "AI gateway and workflows", file: "ai-hub.md", source: aiHub },
  { slug: "services", label: "Service gateway", file: "services.md", source: services },
  { slug: "self-hosting", label: "Self-hosting and branding", file: "self-hosting.md", source: selfHosting },
] as const;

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
          <ul className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
            {docs.map((item) => {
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
        </nav>
        <main className="min-w-0">
          <article className="docs-prose" dangerouslySetInnerHTML={{ __html: html }} />
        </main>
      </div>
    </div>
  );
}
