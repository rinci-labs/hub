import React, { Suspense, lazy } from "react";
import { ScrambleText } from "@rinci/brand/react";
import { branding, dashboardHref, isDefaultBrand } from "./branding";
import { BrandAscii, BrandMark } from "./components/brand";
import { defaultApiBase } from "./config";
import { docsPath, signInPath } from "./paths";
import { ApiExample, apiExamples } from "./landing-examples";

const API_DOCS_URL = `${defaultApiBase.replace(/\/$/, "")}/openapi`;

// The tabs bring the component library with them, about as much code as the
// rest of this page. The first example is on screen without them.
const ApiExampleTabs = lazy(() => import("./landing-tabs"));

const steps = [
  {
    label: "Queued",
    body: "Email and workflow requests return once the job is on the queue. A worker does the work, so a slow provider never holds up your app.",
  },
  {
    label: "Routed",
    body: "The worker tries the tenant's own providers in priority order, then the platform's when allowed, until one accepts.",
  },
  {
    label: "Recorded",
    body: "Every send, AI call and workflow step is stored with its request id. Failed emails can be resent from the dashboard.",
  },
];

function brandDelay(ms: number) {
  return { "--brand-delay": `${ms}ms` } as React.CSSProperties;
}

function PrimaryLink({ children }: { children: string }) {
  return (
    <a
      className="pixel-type inline-flex items-center justify-center rounded-lg bg-paper px-6 py-3.5 text-[12px] whitespace-nowrap text-ink transition-colors duration-150 hover:bg-signal active:translate-y-px"
      href={dashboardHref(signInPath)}
    >
      <ScrambleText text={children} />
    </a>
  );
}

function SecondaryLink({ children, href }: { children: string; href: string }) {
  return (
    <a
      className="pixel-type inline-flex items-center justify-center rounded-lg border border-line px-6 py-3.5 text-[12px] whitespace-nowrap text-paper transition-colors duration-150 hover:border-signal hover:text-signal active:translate-y-px"
      href={href}
    >
      {children}
    </a>
  );
}

/** What the tabs look like before they load: same box, same height, first example open. */
function FirstApiExample() {
  const [first] = apiExamples;
  return (
    <>
      <div className="flex items-center border-b border-line">
        {apiExamples.map((example) => (
          <span
            className={`border-b-2 px-5 py-3.5 text-[14px] font-medium ${
              example === first ? "border-signal text-paper" : "border-transparent text-faint"
            }`}
            key={example.id}
          >
            {example.label}
          </span>
        ))}
      </div>
      <div className="mt-3">{first ? <ApiExample example={first} /> : null}</div>
    </>
  );
}

function ApiExamples() {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-ink/95 shadow-[0_24px_80px_-32px_var(--hub-panel-shadow)]">
      <Suspense fallback={<FirstApiExample />}>
        <ApiExampleTabs />
      </Suspense>
    </div>
  );
}

export function Landing() {
  return (
    <div className="min-h-[100dvh] bg-ink text-paper">
      <header className="sticky top-0 z-40 border-b border-line bg-ink/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-6 px-5 sm:px-8">
          <a className="group flex items-center gap-3" href="#/" aria-label={`${branding.name} home`}>
            <BrandMark size={isDefaultBrand() ? 16 : 22} />
            {isDefaultBrand() ? (
              <span className="pixel-type text-[12px] text-paper transition-colors group-hover:text-signal">
                Hub
              </span>
            ) : (
              <span className="text-[14px] font-medium text-paper">{branding.name}</span>
            )}
          </a>
          <nav aria-label="Main">
            <ul className="flex items-center gap-5 text-[13px] sm:gap-7">
              <li className="hidden sm:block">
                <a className="text-dim transition-colors hover:text-paper" href="#how-it-works">
                  How it works
                </a>
              </li>
              <li>
                <a className="text-dim transition-colors hover:text-paper" href={docsPath}>
                  Docs
                </a>
              </li>
              <li>
                <a className="text-paper transition-colors hover:text-signal" href={dashboardHref(signInPath)}>
                  Sign in
                </a>
              </li>
            </ul>
          </nav>
        </div>
      </header>

      <main id="content">
        <section className="relative isolate overflow-hidden border-b border-line">
          {/* The RINCI mark, drawn live in ASCII by the brand package. */}
          <div aria-hidden="true" className="ascii-hero absolute inset-0 -z-10 hidden lg:block">
            <BrandAscii />
          </div>
          <div className="mx-auto grid w-full max-w-6xl items-center gap-12 px-5 pt-14 pb-16 sm:px-8 md:pt-20 md:pb-24 lg:grid-cols-[1.1fr_1fr] lg:gap-12">
            <div>
              <h1
                className="brand-in max-w-[21ch] text-[38px] leading-[1.05] font-medium tracking-tight text-balance sm:text-[46px] lg:text-[44px] xl:text-[50px]"
                style={brandDelay(120)}
              >
                {branding.landing.headline}
                {branding.landing.headlineAccent ? (
                  <>
                    {" "}
                    <span className="text-signal">{branding.landing.headlineAccent}</span>
                  </>
                ) : null}
              </h1>
              <p
                className="brand-in mt-6 max-w-[44ch] text-[17px] leading-relaxed text-dim"
                style={brandDelay(240)}
              >
                {branding.landing.subtext}
              </p>
              <div
                className="brand-in mt-9 flex flex-col gap-3 sm:flex-row"
                style={brandDelay(360)}
              >
                <PrimaryLink>Get started</PrimaryLink>
                <SecondaryLink href="#how-it-works">How it works</SecondaryLink>
              </div>
            </div>
            <div className="brand-in min-w-0" style={brandDelay(300)}>
              <ApiExamples />
            </div>
          </div>
        </section>

        <section className="scroll-mt-14 border-b border-line" id="how-it-works">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8 md:py-24">
            <h2 className="reveal max-w-[20ch] text-[28px] leading-tight font-medium tracking-tight md:text-[36px]">
              What happens after the request.
            </h2>
            <dl className="mt-12 border-t border-line">
              {steps.map((step) => (
                <div
                  className="reveal grid gap-2 border-b border-line py-7 md:grid-cols-[14rem_1fr] md:gap-10"
                  key={step.label}
                >
                  <dt className="text-[17px] font-medium text-paper">{step.label}</dt>
                  <dd className="max-w-[62ch] text-[15px] leading-relaxed text-dim">{step.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="border-b border-line bg-ink-2">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8 md:py-24">
            <h2 className="reveal max-w-[20ch] text-[28px] leading-tight font-medium tracking-tight md:text-[36px]">
              Built to host more than one team.
            </h2>
            <div className="mt-12 grid gap-4 md:grid-cols-6">
              <article className="reveal relative overflow-hidden rounded-xl border border-line bg-ink p-7 md:col-span-4 md:p-9">
                <div
                  aria-hidden="true"
                  className="pixel-grid absolute inset-0 opacity-60 [mask-image:linear-gradient(to_left,#000,transparent_70%)]"
                />
                <div className="relative">
                  <h3 className="text-[19px] font-medium text-paper">A tenant for every team</h3>
                  <p className="mt-3 max-w-[48ch] text-[14.5px] leading-relaxed text-dim">
                    Members with roles, verified sender domains, and each team's own email and AI
                    provider keys. Keys, events and logs never cross tenants.
                  </p>
                </div>
              </article>
              <article className="reveal rounded-xl border border-line bg-ink p-7 md:col-span-2">
                <h3 className="text-[19px] font-medium text-paper">Providers fail over</h3>
                <p className="mt-3 text-[14.5px] leading-relaxed text-dim">
                  When a provider is down or rate limited, the next one in line takes the request.
                </p>
              </article>
              <article className="reveal rounded-xl bg-signal p-7 text-ink md:col-span-3 md:p-9">
                <h3 className="text-[19px] font-medium">Usage you can bill from</h3>
                <p className="mt-3 max-w-[44ch] text-[14.5px] leading-relaxed text-ink/80">
                  Emails sent, tokens in and out, cost per model, tasks and workflow runs, recorded
                  per tenant with per-minute and daily limits.
                </p>
              </article>
              <article className="reveal rounded-xl border border-line bg-ink p-7 md:col-span-3 md:p-9">
                <h3 className="text-[19px] font-medium text-paper">Your network stays private</h3>
                <p className="mt-3 max-w-[44ch] text-[14.5px] leading-relaxed text-dim">
                  Tenant webhooks, workflow steps and provider URLs can only reach public
                  addresses. Provider keys are encrypted at rest.
                </p>
              </article>
            </div>
          </div>
        </section>

        <section className="px-5 py-24 text-center sm:px-8 md:py-28">
          <div className="mx-auto w-full max-w-2xl">
            <h2 className="reveal text-[28px] leading-[1.08] font-medium tracking-tight text-balance md:text-[40px]">
              Start with one tenant.
            </h2>
            <p className="reveal mx-auto mt-5 max-w-[44ch] text-[15px] leading-relaxed text-dim">
              Create an account, verify your email, add a tenant and issue its first API key.
            </p>
            <div className="reveal mt-9 flex justify-center">
              <PrimaryLink>Get started</PrimaryLink>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-5 py-8 text-[13px] text-faint sm:flex-row sm:items-center sm:justify-between sm:px-8">
          {branding.footer.label ? (
            branding.footer.url ? (
              <a
                className="pixel-type text-[11px] transition-colors hover:text-paper"
                href={branding.footer.url}
              >
                {branding.footer.label}
              </a>
            ) : (
              <span className="pixel-type text-[11px]">{branding.footer.label}</span>
            )
          ) : (
            <span />
          )}
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            <li>
              <a className="transition-colors hover:text-paper" href={dashboardHref(signInPath)}>
                Dashboard
              </a>
            </li>
            <li>
              <a className="transition-colors hover:text-paper" href={docsPath}>
                Docs
              </a>
            </li>
            <li>
              <a className="transition-colors hover:text-paper" href={API_DOCS_URL}>
                API reference
              </a>
            </li>
            {branding.footer.sourceUrl ? (
              <li>
                <a className="transition-colors hover:text-paper" href={branding.footer.sourceUrl}>
                  Source
                </a>
              </li>
            ) : null}
          </ul>
        </div>
      </footer>
    </div>
  );
}
